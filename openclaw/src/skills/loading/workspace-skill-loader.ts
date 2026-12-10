// Workspace skill loading turns validated discovery candidates into source-aware skill entries.
import fs from "node:fs";
import path from "node:path";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { normalizeTrimmedStringList } from "@openclaw/normalization-core/string-normalization";
import { tryResolveAmbientOwnerAgentId } from "../../agents/agent-scope-config.js";
import { canonicalizePath } from "../../agents/utils/paths.js";
import { isDefaultStateDir } from "../../config/paths.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import { pruneMapToMaxSize } from "../../infra/map-size.js";
import { isPathInside } from "../../infra/path-guards.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { shouldRejectHardlinkedPluginFiles } from "../../plugins/hardlink-policy.js";
import type { PluginMetadataSnapshot } from "../../plugins/plugin-metadata-snapshot.types.js";
import { normalizeAgentId } from "../../routing/session-key.js";
import { resolvePathProbeSignature } from "../../shared/config-eval.js";
import { CONFIG_DIR, resolveUserPath } from "../../utils.js";
import {
  isSessionSkillEnabled,
  resolveEffectiveAgentSkillFilter,
} from "../discovery/agent-filter.js";
import { normalizeSkillFilter } from "../discovery/filter.js";
import {
  getSkillsChangeGeneration,
  getSkillsSnapshotVersion,
} from "../runtime/refresh-state.js";
import { mergeRemoteNodeSkillEntries } from "../runtime/remote-skills.js";
import { fingerprintSkillSnapshotConfig } from "../runtime/snapshot-config-fingerprint.js";
import type {
  OpenClawSkillMetadata,
  ParsedSkillFrontmatter,
  SkillEligibilityContext,
  SkillEntry,
} from "../types.js";
import { resolveBundledSkillsDir } from "./bundled-dir.js";
import {
  explainSkillExclusion,
  resolveBundledAllowlist,
  shouldIncludeSkill,
} from "./config.js";
import {
  resolveSkillManifestMetadata,
  resolveSkillManifestMetadataObject,
  resolveSkillInvocationPolicy,
  resolveSkillKey,
} from "./frontmatter.js";
import {
  loadSkillsFromDirSafe,
  readSkillFrontmatterSafe,
  type LocalSkillLoadDiagnostic,
} from "./local-loader.js";
import {
  resolvePluginSkillRoots,
  resolvePluginSkillRootsFromMetadata,
  type PluginSkillRoot,
} from "./plugin-skills.js";
import { describeSkillFilterCaller } from "./skill-filter-caller.js";
import type { Skill } from "./skill-contract.js";
import { compactSkillPath, resolveSkillsUserHomeDir } from "./skill-paths.js";
import {
  canonicalSkillDirForSource,
  discoverPluginSkills,
  discoverSkillCandidates,
  resolveSkillDiscoveryLimits,
  type CandidateSkillDir,
  type ResolvedSkillDiscoveryLimits,
} from "./skill-root-discovery.js";
import { resolveSkillTelemetrySourceValue } from "./source.js";
import { resolveAllowedSkillSymlinkTargetRealPaths, tryRealpath } from "./symlink-targets.js";

const skillsLogger = createSubsystemLogger("skills");
const CUSTODIAN_SKILLS_DIR_NAME = "custodian-skills";
const SKILL_SOURCE_ORIGIN_RELATIVE_PATH = path.join(".openclaw", "source-origin.json");
const MAX_SKILL_SOURCE_ORIGIN_BYTES = 16 * 1024;
const SKILL_RUNTIME_METADATA_FILE = "openclaw.skill.json";
const MAX_SKILL_RUNTIME_METADATA_BYTES = 64 * 1024;
// 64 covered single-agent deployments; agent fleets (2026-11-10: ~250 distilled
// twins) each resolve a distinct workspace and FIFO-pruned at 64, so every fleet
// iteration re-scanned every workspace from disk. 256 keeps the fleet resident
// while twin workspaces hold few entries each.
const MAX_SKILL_ENTRY_CACHE_SIZE = 256;
const skillEntryCache = new Map<string, SkillEntry[]>();
const reportedSkillCollisions = new Map<string, true>();
// Shared-source record cache. loadSkillEntries re-reads every shared skill
// source (bundled/managed/extra dirs — hundreds of file reads) for each
// distinct workspace, because its cache key is workspace-scoped. Records for a
// given (dir, source, limits, symlink targets) are identical across workspaces
// until skills change, so they are keyed by the skills-change generation here
// and reused fleet-wide. Bounded at 1024 keys (dirs per generation, not skills).
const MAX_SKILL_SOURCE_RECORD_CACHE_SIZE = 1024;
const skillSourceRecordCache = new Map<string, LoadedSkillRecord[]>();
// 1201（诗词技能不进快照定位）：每个工作区**最近一次** `loadSkillEntries` 的加载方式
// 与各来源命中数。纯诊断用 —— 不参与任何缓存键、不改变任何返回值；下游
// 「具名请求过滤成空」那行日志读它，才能看出空结果是「命中了旧缓存」「扫描目录
// 不对」还是「某个来源扫出 0 个」。只在真实加载（缓存未命中）时写入。
type SkillLoadTrace = {
  /** 真实加载的时刻 */
  at: number;
  /** 实际扫描的工作区技能目录 */
  skillsDir: string;
  workspaceOnly: boolean;
  /** 工作区来源（openclaw-workspace）扫出的技能数 */
  workspaceCount: number;
  /** 合并去重后的总条目数 */
  mergedCount: number;
  snapshotVersion: number;
  changeGeneration: number;
};
const skillLoadTraces = new Map<string, SkillLoadTrace>();
// Per-record entry resolution memo (invocation policy + manifest metadata).
// resolveSkillEntryMetadata stats and reads the openclaw.skill.json sidecar for
// every skill on every entries-cache miss; with shared records the resolution
// is identical, so memo it by record identity.
type SkillEntryResolution = {
  invocation: ReturnType<typeof resolveSkillInvocationPolicy>;
  metadata: OpenClawSkillMetadata | undefined;
};
const skillEntryResolutionCache = new WeakMap<LoadedSkillRecord, SkillEntryResolution>();

// Bounded skill-name summary for per-call filter debug lines: the full join
// produced multi-KB lines on every fleet iteration (~9k lines/day in the
// 2026-11-10 diagnostics bundle).
function summarizeSkillNames(names: readonly string[]): string {
  const total = names.length;
  if (total === 0) {
    return "(none)";
  }
  const head = names.slice(0, 8).join(", ");
  return total > 8 ? `${head} … +${total - 8} more (total ${total})` : `${head} (total ${total})`;
}

type LoadedSkillRecord = {
  skill: Skill;
  frontmatter?: ParsedSkillFrontmatter;
  rejectHardlinks: boolean;
  syncSourceDir?: string;
  syncDirName?: string;
};

type WorkspaceSkillRoots = {
  agentWorkspaceDir: string;
  executionSkillsDir?: string;
};

type WorkspaceSkillLoadOptions = {
  config?: OpenClawConfig;
  managedSkillsDir?: string;
  bundledSkillsDir?: string;
  pluginSkillsDir?: string;
  skillFilter?: string[];
  skillOverrides?: Record<string, boolean>;
  agentId?: string;
  /**
   * "ignore" keeps agentId scoping source discovery (custodian skills) without
   * activating the agent allowlist filter — status/inventory views need the
   * full entry list so excluded skills stay present-but-marked.
   */
  agentSkillFilter?: "apply" | "ignore";
  eligibility?: SkillEligibilityContext;
  workspaceOnly?: boolean;
  pluginMetadataSnapshot?: PluginMetadataSnapshot;
};

export function normalizeWorkspaceSkillRoots(roots: WorkspaceSkillRoots): WorkspaceSkillRoots {
  const agentWorkspaceDir = path.resolve(roots.agentWorkspaceDir);
  const executionSkillsDir = roots.executionSkillsDir
    ? path.resolve(roots.executionSkillsDir)
    : undefined;
  return executionSkillsDir && executionSkillsDir !== path.join(agentWorkspaceDir, "skills")
    ? { agentWorkspaceDir, executionSkillsDir }
    : { agentWorkspaceDir };
}

// A permanently-broken SKILL.md is re-scanned on every turn, and this path had no
// dedupe at all: the same diagnostic re-printed on each pass and flooded the
// gateway log (2026-09-23: three invalid skills, every scan). Keyed by path +
// message so editing the file (or a different failure) reports again.
const reportedInvalidSkills = new Map<string, true>();

function warnInvalidSkill(source: string, diagnostic: LocalSkillLoadDiagnostic): void {
  const dedupeKey = `${diagnostic.path}\u0000${diagnostic.message}`;
  if (reportedInvalidSkills.has(dedupeKey)) {
    return;
  }
  reportedInvalidSkills.set(dedupeKey, true);
  pruneMapToMaxSize(reportedInvalidSkills, MAX_SKILL_ENTRY_CACHE_SIZE * 4);
  skillsLogger.warn("Skipping invalid skill.", {
    source,
    filePath: diagnostic.path,
    error: diagnostic.message,
    consoleMessage:
      `Skipping invalid skill: file=${compactSkillPath(diagnostic.path)} ` +
      `error=${diagnostic.message}`,
  });
}

// Shared by both merge paths so a dropped skill is never silent: the by-name merge in
// loadSkillEntries and the execution-directory filter in loadMergedWorkspaceSkills.
function warnSkillPrecedenceCollision(winner: Skill, loser: Skill, workspaceDir: string): void {
  // getSkillsSnapshotVersion(workspaceDir) must NOT be part of this key: the
  // snapshot version advances on every skill re-scan, so an unchanged collision
  // minted a brand-new key each turn and this dedupe never fired — the log
  // showed the identical winner/loser pair on every scan. The participants
  // (name + source + path on both sides) are what actually identify a
  // collision; workspaceDir still scopes it per workspace.
  const collisionKey = JSON.stringify([
    workspaceDir,
    winner.name,
    winner.source,
    winner.filePath,
    loser.source,
    loser.filePath,
  ]);
  if (reportedSkillCollisions.has(collisionKey)) {
    return;
  }
  // One file reachable through two roots is not a collision. normalizeWorkspaceSkillRoots only
  // rejects the literal <agentWorkspaceDir>/skills path, so a symlinked execution dir still
  // arrives here with both sides naming the same skill.
  if (canonicalizePath(winner.filePath) === canonicalizePath(loser.filePath)) {
    return;
  }
  reportedSkillCollisions.set(collisionKey, true);
  pruneMapToMaxSize(reportedSkillCollisions, MAX_SKILL_ENTRY_CACHE_SIZE * 4);
  const collisionName = winner.name.slice(0, 128);
  skillsLogger.warn("Skill precedence collision resolved.", {
    skill: collisionName,
    winnerSource: winner.source,
    loserSource: loser.source,
    winnerPath: winner.filePath,
    loserPath: loser.filePath,
    consoleMessage:
      `Skill precedence collision: skill="${collisionName}" ` +
      `winner=${winner.source}:${compactSkillPath(winner.filePath)} ` +
      `loser=${loser.source}:${compactSkillPath(loser.filePath)}`,
  });
}

type SkillFilterSource =
  | "workspace-skills"
  | "merged-workspace-skills"
  | "visible-skills"
  | "filter-workspace-skills"
  | "prompt-entries";

function filterSkillEntries(
  entries: SkillEntry[],
  config?: OpenClawConfig,
  skillFilter?: string[],
  skillOverrides?: Readonly<Record<string, boolean>>,
  eligibility?: SkillEligibilityContext,
  context?: string,
  // 1201：仅供「具名请求过滤成空」那行日志按工作区精确取加载方式；不参与任何判定。
  traceWorkspaceDir?: string,
  // 2026-12-07（E0）：这批条目是经哪个入口过滤的。只进日志，不参与任何判定。
  // 排查「一次刷新让每个分身工作目录都重新加载技能」时，日志里每个工作目录各一行，
  // 却看不出是谁触发的；带上入口名后可以直接按来源归类，不必再靠时间先后去推断。
  source?: SkillFilterSource,
): SkillEntry[] {
  const bundledAllowlist = resolveBundledAllowlist(config);
  // One PATH stat per filter pass: without the shared signature every skill's
  // binary probe re-scans PATH, and a 250-workspace fleet froze the event loop
  // (2026-11-10 cron tick 19:00 → 19:03).
  const pathProbeSignature = resolvePathProbeSignature();
  let filtered = entries.filter((entry) =>
    shouldIncludeSkill({ entry, config, bundledAllowlist, eligibility, pathProbeSignature }),
  );
  if (skillFilter !== undefined || skillOverrides !== undefined) {
    const normalized = normalizeSkillFilter(skillFilter) ?? [];
    const label = normalized.length > 0 ? normalized.join(", ") : "(none)";
    skillsLogger.debug(
      `Applying skill filter: ${label}${context ? ` (${context})` : ""}`
        + ` [source=${source ?? "unknown"} caller=${describeSkillFilterCaller()}]`,
    );
    const resolvedFilter = skillFilter === undefined ? undefined : normalized;
    filtered = filtered.filter((entry) =>
      isSessionSkillEnabled(
        entry.skill.name,
        resolvedFilter,
        skillOverrides,
        resolveSkillKey(entry.skill, entry),
      ),
    );
    skillsLogger.debug(
      `After skill filter: ${summarizeSkillNames(filtered.map((entry) => entry.skill.name))}`,
    );
    // 1201（诗词技能不进快照定位）：具名请求过滤成空时，把「加载器交进来多少 /
    // 启用与依赖判定拦了多少 / 请求的技能在不在加载结果里 / 这次是不是吃了
    // 旧缓存」显影。只记名字、计数与原因，不记路径与正文；正常轮次不打。
    // 自带兜底：留痕出任何问题都只是少一行日志，绝不影响过滤结果。
    if (filtered.length === 0 && normalized.length > 0) {
      logEmptySkillFilterTrace({
        requested: normalized,
        entries,
        survivedInclusion: filtered.length,
        config,
        bundledAllowlist,
        eligibility,
        pathProbeSignature,
        traceWorkspaceDir,
      });
    }
  }
  return filtered;
}

/** `filterSkillEntries` 的空结果留痕；全程容错（见调用处注释）。 */
function logEmptySkillFilterTrace(params: {
  requested: readonly string[];
  entries: readonly SkillEntry[];
  survivedInclusion: number;
  config?: OpenClawConfig;
  bundledAllowlist: ReadonlySet<string> | undefined;
  eligibility?: SkillEligibilityContext;
  pathProbeSignature?: string;
  traceWorkspaceDir?: string;
}): void {
  try {
    const { requested, entries } = params;
    const matchesRequested = (entry: SkillEntry, name: string) =>
      entry.skill.name === name || resolveSkillKey(entry.skill, entry) === name;
    const requestedMissing = requested.filter(
      (name) => !entries.some((entry) => matchesRequested(entry, name)),
    );
    const requestedExcluded = entries
      .filter((entry) => requested.some((name) => matchesRequested(entry, name)))
      .map(
        (entry) =>
          `${resolveSkillKey(entry.skill, entry)}:${explainSkillExclusion({
            entry,
            config: params.config,
            bundledAllowlist: params.bundledAllowlist,
            eligibility: params.eligibility,
            pathProbeSignature: params.pathProbeSignature,
          })}`,
      );
    // 加载方式按 **workspaceDir 精确**取（由调用方传入，不取「全表最新」——
    // 一台机器上多个分身各有工作区，最新那条很可能是别的分身的，会指错现场）。
    const loadTrace = params.traceWorkspaceDir
      ? skillLoadTraces.get(params.traceWorkspaceDir)
      : undefined;
    // 真实加载发生在很久以前 ⇒ 这次过滤吃的是条目缓存，不是刚扫的盘。
    const ageSec = loadTrace ? Math.round((Date.now() - loadTrace.at) / 1000) : 0;
    skillsLogger.info(
      `[skill-filter-empty] requested=[${requested.join(",")}] loaded=${entries.length}` +
        ` afterInclusion=${params.survivedInclusion}` +
        ` requestedMissingFromLoad=[${requestedMissing.join(",")}]` +
        ` requestedExcluded=[${requestedExcluded.join(",")}]` +
        ` loadedSample=[${entries
          .slice(0, 12)
          .map((entry) => resolveSkillKey(entry.skill, entry))
          .join(",")}]` +
        (loadTrace
          ? ` lastLoad{ageSec=${ageSec}` +
            ` workspaceCount=${loadTrace.workspaceCount}` +
            ` merged=${loadTrace.mergedCount}` +
            ` workspaceOnly=${loadTrace.workspaceOnly}` +
            ` snapshotVersion=${loadTrace.snapshotVersion}` +
            ` changeGeneration=${loadTrace.changeGeneration}` +
            ` skillsDir=${compactSkillPath(loadTrace.skillsDir)}}`
          : " lastLoad{none-in-this-process}"),
    );
  } catch (error) {
    skillsLogger.debug(`[skill-filter-empty] trace failed: ${String(error)}`);
  }
}

function loadContainedSkillRecords(params: {
  skillDir: string;
  source: string;
  maxSkillFileBytes: number;
  canonicalSkillDir?: string;
  rejectHardlinks: boolean;
}): LoadedSkillRecord[] {
  const expectedBaseDir = path.resolve(params.skillDir);
  const loaded = loadSkillsFromDirSafe({
    dir: params.skillDir,
    source: params.source,
    maxBytes: params.maxSkillFileBytes,
    rejectHardlinks: params.rejectHardlinks,
    onDiagnostic: (diagnostic) => warnInvalidSkill(params.source, diagnostic),
  });
  const records = loaded.skills
    .map((skill) => ({
      skill,
      frontmatter: loaded.frontmatterByFilePath.get(skill.filePath),
      rejectHardlinks: params.rejectHardlinks,
    }))
    .filter((record) => path.resolve(record.skill.baseDir) === expectedBaseDir);
  const canonicalSkillDir = params.canonicalSkillDir;
  return canonicalSkillDir
    ? records.map((record) => canonicalizeLoadedSkillRecord(record, canonicalSkillDir))
    : records;
}

function readSourceInstallSkillKey(skillDir: string): string | undefined {
  try {
    const sourceOriginPath = path.join(skillDir, SKILL_SOURCE_ORIGIN_RELATIVE_PATH);
    const stat = fs.lstatSync(sourceOriginPath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_SKILL_SOURCE_ORIGIN_BYTES) {
      return undefined;
    }
    const skillDirRealPath = tryRealpath(skillDir);
    const sourceOriginRealPath = tryRealpath(sourceOriginPath);
    if (
      !skillDirRealPath ||
      !sourceOriginRealPath ||
      !isPathInside(skillDirRealPath, sourceOriginRealPath)
    ) {
      return undefined;
    }
    const raw = fs.readFileSync(sourceOriginPath, "utf8");
    const parsed = JSON.parse(raw) as { slug?: unknown };
    return normalizeOptionalString(parsed.slug);
  } catch {
    return undefined;
  }
}

function resolveSkillEntryMetadata(params: {
  frontmatter: ParsedSkillFrontmatter;
  skillDir: string;
}): OpenClawSkillMetadata | undefined {
  let metadata = resolveSkillManifestMetadata(params.frontmatter);
  try {
    const manifestPath = path.join(params.skillDir, SKILL_RUNTIME_METADATA_FILE);
    const stat = fs.lstatSync(manifestPath);
    if (stat.isFile() && !stat.isSymbolicLink() && stat.size <= MAX_SKILL_RUNTIME_METADATA_BYTES) {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        metadata = resolveSkillManifestMetadataObject(parsed);
      }
    }
  } catch {
    // Missing or malformed sidecar: retain legacy frontmatter metadata when present.
  }
  const stableSkillKey =
    metadata?.skillKey ??
    readSourceInstallSkillKey(params.skillDir) ??
    normalizeOptionalString(path.basename(params.skillDir));
  return stableSkillKey ? { ...metadata, skillKey: stableSkillKey } : metadata;
}

function canonicalizeLoadedSkillRecord(
  record: LoadedSkillRecord,
  canonicalSkillDir: string,
): LoadedSkillRecord {
  const originalBaseDir = path.resolve(record.skill.baseDir);
  const canonicalBaseDir = path.resolve(canonicalSkillDir);
  if (originalBaseDir === canonicalBaseDir) {
    return record;
  }
  const filePath = path.join(
    canonicalBaseDir,
    path.relative(originalBaseDir, record.skill.filePath),
  );
  return {
    ...record,
    syncSourceDir: canonicalBaseDir,
    syncDirName: path.basename(originalBaseDir),
    skill: {
      ...record.skill,
      filePath,
      baseDir: canonicalBaseDir,
      sourceInfo: record.skill.sourceInfo
        ? { ...record.skill.sourceInfo, path: filePath, baseDir: canonicalBaseDir }
        : record.skill.sourceInfo,
    },
  };
}

function setSyncSourceForPluginSkill(
  record: LoadedSkillRecord,
  syncSourceDir: string,
): LoadedSkillRecord {
  return {
    ...record,
    syncSourceDir,
    syncDirName: path.basename(record.skill.baseDir),
  };
}

function loadDiscoveredSkillRecords(params: {
  dir: string;
  source: string;
  limits: ResolvedSkillDiscoveryLimits;
  allowedSymlinkTargetRealPaths: readonly string[];
  rejectHardlinks: boolean;
}): LoadedSkillRecord[] {
  const discovered = discoverSkillCandidates(params);
  const maxSkillsLoadedPerSource = Math.max(0, params.limits.maxSkillsLoadedPerSource);
  const loadCandidate = (candidate: CandidateSkillDir) =>
    loadContainedSkillRecords({
      skillDir: candidate.skillDir,
      source: params.source,
      maxSkillFileBytes: params.limits.maxSkillFileBytes,
      canonicalSkillDir: canonicalSkillDirForSource(params.source, candidate.skillDirRealPath),
      rejectHardlinks: params.rejectHardlinks,
    });
  if (discovered.configuredRootCandidate) {
    const rootRecords = loadCandidate(discovered.configuredRootCandidate);
    if (rootRecords.length > 0) {
      return rootRecords;
    }
  }

  const loadedSkills: LoadedSkillRecord[] = [];
  for (const candidate of discovered.candidates) {
    if (!discovered.rootIsSkill && loadedSkills.length >= maxSkillsLoadedPerSource) {
      break;
    }
    loadedSkills.push(...loadCandidate(candidate));
  }
  if (loadedSkills.length > maxSkillsLoadedPerSource && !discovered.rootIsSkill) {
    return loadedSkills
      .toSorted((a, b) => a.skill.name.localeCompare(b.skill.name, "en"))
      .slice(0, maxSkillsLoadedPerSource);
  }
  return loadedSkills;
}

function loadGeneratedPluginSkillRecords(params: {
  pluginSkillsDir: string;
  pluginSkillRoots: readonly PluginSkillRoot[];
  source: string;
  limits: ResolvedSkillDiscoveryLimits;
}): LoadedSkillRecord[] {
  const candidates = discoverPluginSkills({
    ...params,
    pluginSkillDirs: params.pluginSkillRoots.map((root) => root.dir),
  });
  const maxSkillsLoadedPerSource = Math.max(0, params.limits.maxSkillsLoadedPerSource);
  const loadedSkills: LoadedSkillRecord[] = [];
  for (const candidate of candidates) {
    const pluginRoot = params.pluginSkillRoots.find((root) => {
      const rootRealPath = tryRealpath(root.dir);
      return rootRealPath !== null && isPathInside(rootRealPath, candidate.skillDirRealPath);
    });
    const loadedRecords = loadContainedSkillRecords({
      skillDir: candidate.skillDir,
      source: params.source,
      maxSkillFileBytes: params.limits.maxSkillFileBytes,
      rejectHardlinks: pluginRoot?.rejectHardlinks ?? true,
    });
    loadedSkills.push(
      ...loadedRecords.map((record) =>
        setSyncSourceForPluginSkill(record, candidate.skillDirRealPath),
      ),
    );
    if (loadedSkills.length >= maxSkillsLoadedPerSource) {
      break;
    }
  }
  if (loadedSkills.length > maxSkillsLoadedPerSource) {
    return loadedSkills
      .toSorted((a, b) => a.skill.name.localeCompare(b.skill.name, "en"))
      .slice(0, maxSkillsLoadedPerSource);
  }
  return loadedSkills;
}

function resolveSkillSourceRecordsCached(params: {
  dir: string;
  source: string;
  rejectHardlinks?: boolean;
  limits: ResolvedSkillDiscoveryLimits;
  allowedSymlinkTargetRealPaths: readonly string[];
}): LoadedSkillRecord[] {
  const rejectHardlinks =
    params.rejectHardlinks ??
    shouldRejectHardlinkedPluginFiles({
      origin:
        resolveSkillTelemetrySourceValue(params.source) === "bundled" ? "bundled" : "workspace",
      rootDir: params.dir,
    });
  const cacheKey = JSON.stringify([
    "skill-source-records",
    params.dir,
    params.source,
    rejectHardlinks,
    params.limits,
    params.allowedSymlinkTargetRealPaths,
    getSkillsChangeGeneration(),
  ]);
  const cached = skillSourceRecordCache.get(cacheKey);
  if (cached) {
    return cached;
  }
  const records = loadDiscoveredSkillRecords({
    dir: params.dir,
    source: params.source,
    limits: params.limits,
    allowedSymlinkTargetRealPaths: params.allowedSymlinkTargetRealPaths,
    rejectHardlinks,
  });
  skillSourceRecordCache.set(cacheKey, records);
  pruneMapToMaxSize(skillSourceRecordCache, MAX_SKILL_SOURCE_RECORD_CACHE_SIZE);
  return records;
}

function resolveGeneratedPluginSkillRecordsCached(params: {
  pluginSkillsDir: string;
  pluginSkillRoots: readonly PluginSkillRoot[];
  source: string;
  limits: ResolvedSkillDiscoveryLimits;
}): LoadedSkillRecord[] {
  const cacheKey = JSON.stringify([
    "generated-plugin-records",
    params.pluginSkillsDir,
    params.pluginSkillRoots.map((root) => [root.dir, root.rejectHardlinks === true]),
    params.source,
    params.limits,
    getSkillsChangeGeneration(),
  ]);
  const cached = skillSourceRecordCache.get(cacheKey);
  if (cached) {
    return cached;
  }
  const records = loadGeneratedPluginSkillRecords(params);
  skillSourceRecordCache.set(cacheKey, records);
  pruneMapToMaxSize(skillSourceRecordCache, MAX_SKILL_SOURCE_RECORD_CACHE_SIZE);
  return records;
}

function loadSkillEntries(
  workspaceDir: string,
  opts?: {
    config?: OpenClawConfig;
    agentId?: string;
    managedSkillsDir?: string;
    bundledSkillsDir?: string;
    pluginSkillsDir?: string;
    workspaceSkillsDir?: string;
    workspaceOnly?: boolean;
    pluginMetadataSnapshot?: PluginMetadataSnapshot;
  },
): SkillEntry[] {
  const workspaceOnly = opts?.workspaceOnly === true;
  const workspaceSkillsDir = opts?.workspaceSkillsDir ?? path.resolve(workspaceDir, "skills");
  const configuredCustodianAgentId = opts?.config
    ? tryResolveAmbientOwnerAgentId(opts.config)
    : undefined;
  const custodianAgentId =
    !workspaceOnly &&
    opts?.agentId &&
    configuredCustodianAgentId &&
    normalizeAgentId(opts.agentId) === configuredCustodianAgentId
      ? configuredCustodianAgentId
      : undefined;
  const osHomeDir = resolveSkillsUserHomeDir();
  // Snapshot versions are the watcher-owned invalidation boundary; cache hits must do no IO.
  const cacheKey = JSON.stringify([
    workspaceDir,
    workspaceSkillsDir,
    workspaceOnly,
    custodianAgentId,
    opts?.managedSkillsDir,
    opts?.bundledSkillsDir,
    opts?.pluginSkillsDir,
    opts?.config ? fingerprintSkillSnapshotConfig(opts.config) : undefined,
    osHomeDir,
    process.env.OPENCLAW_STATE_DIR,
    getSkillsSnapshotVersion(workspaceDir),
  ]);
  const cachedEntries = skillEntryCache.get(cacheKey);
  if (cachedEntries) {
    return cachedEntries;
  }

  const limits = resolveSkillDiscoveryLimits(opts?.config);
  const allowedSymlinkTargetRealPaths = resolveAllowedSkillSymlinkTargetRealPaths(opts?.config);
  // Records for shared skill sources are cached fleet-wide (keyed by the
  // skills-change generation); only this closure is workspace-scoped.
  const loadSkills = (params: {
    dir: string;
    source: string;
    rejectHardlinks?: boolean;
  }): LoadedSkillRecord[] =>
    resolveSkillSourceRecordsCached({
      ...params,
      limits,
      allowedSymlinkTargetRealPaths,
    });
  const managedSkillsDir = opts?.managedSkillsDir ?? path.join(CONFIG_DIR, "skills");
  const bundledSkillsDir = workspaceOnly
    ? undefined
    : (opts?.bundledSkillsDir ?? resolveBundledSkillsDir());
  const pluginSkillsDir = opts?.pluginSkillsDir ?? path.join(CONFIG_DIR, "plugin-skills");
  const extraDirsRaw = workspaceOnly ? [] : (opts?.config?.skills?.load?.extraDirs ?? []);
  const extraDirs = normalizeTrimmedStringList(extraDirsRaw);
  const pluginSkillRoots = workspaceOnly
    ? []
    : opts?.pluginMetadataSnapshot
      ? resolvePluginSkillRootsFromMetadata({
          workspaceDir,
          config: opts.config,
          pluginSkillsDir,
          metadataSnapshot: opts.pluginMetadataSnapshot,
        })
      : resolvePluginSkillRoots({ workspaceDir, config: opts?.config, pluginSkillsDir });

  const bundledSkills = bundledSkillsDir
    ? loadSkills({ dir: bundledSkillsDir, source: "openclaw-bundled" })
    : [];
  const custodianSkillsDir =
    bundledSkillsDir && custodianAgentId
      ? path.join(path.dirname(bundledSkillsDir), CUSTODIAN_SKILLS_DIR_NAME)
      : undefined;
  const custodianSkills = custodianSkillsDir
    ? loadSkills({ dir: custodianSkillsDir, source: "openclaw-custodian" })
    : [];
  const extraSkills = [
    ...extraDirs.flatMap((dir) =>
      loadSkills({ dir: resolveUserPath(dir), source: "openclaw-extra" }),
    ),
    ...pluginSkillRoots.flatMap((root) =>
      loadSkills({
        dir: root.dir,
        source: "openclaw-extra",
        rejectHardlinks: root.rejectHardlinks,
      }),
    ),
    ...resolveGeneratedPluginSkillRecordsCached({
      pluginSkillsDir,
      pluginSkillRoots,
      source: "openclaw-extra",
      limits,
    }),
  ];
  const managedSkills = workspaceOnly
    ? []
    : loadSkills({ dir: managedSkillsDir, source: "openclaw-managed" });
  const personalAgentsSkillsDir = osHomeDir
    ? path.resolve(osHomeDir, ".agents", "skills")
    : path.resolve(".agents", "skills");
  const personalAgentsSkills =
    workspaceOnly || !isDefaultStateDir()
      ? []
      : loadSkills({ dir: personalAgentsSkillsDir, source: "agents-skills-personal" });
  const projectAgentsSkillsDir = path.resolve(workspaceDir, ".agents", "skills");
  const projectAgentsSkills = workspaceOnly
    ? []
    : loadSkills({ dir: projectAgentsSkillsDir, source: "agents-skills-project" });
  const workspaceSkills = loadSkills({ dir: workspaceSkillsDir, source: "openclaw-workspace" });

  const merged = new Map<string, LoadedSkillRecord>();
  const mergeRecord = (record: LoadedSkillRecord) => {
    const replaced = merged.get(record.skill.name);
    if (replaced) {
      warnSkillPrecedenceCollision(record.skill, replaced.skill, workspaceDir);
    }
    merged.set(record.skill.name, record);
  };
  for (const record of extraSkills) {
    mergeRecord(record);
  }
  // Custodian skills share bundled precedence. Sort the tier so source traversal
  // remains deterministic even if a package accidentally ships a duplicate name.
  const bundledTierSkills = [...bundledSkills, ...custodianSkills].toSorted(
    (left, right) =>
      left.skill.name.localeCompare(right.skill.name, "en") ||
      left.skill.source.localeCompare(right.skill.source, "en"),
  );
  for (const record of bundledTierSkills) {
    mergeRecord(record);
  }
  for (const record of managedSkills) {
    mergeRecord(record);
  }
  for (const record of personalAgentsSkills) {
    mergeRecord(record);
  }
  for (const record of projectAgentsSkills) {
    mergeRecord(record);
  }
  for (const record of workspaceSkills) {
    mergeRecord(record);
  }

  const entries = Array.from(merged.values())
    .toSorted((a, b) => a.skill.name.localeCompare(b.skill.name, "en"))
    .map((record) => {
      const skill = record.skill;
      const cachedFrontmatter = record.frontmatter;
      const frontmatter =
        cachedFrontmatter ??
        readSkillFrontmatterSafe({
          rootDir: skill.baseDir,
          filePath: skill.filePath,
          maxBytes: limits.maxSkillFileBytes,
          rejectHardlinks: record.rejectHardlinks,
        }) ??
        ({} as ParsedSkillFrontmatter);
      // Shared records (source cache) resolve identical invocation/metadata;
      // memo by record identity so entries-cache misses stop re-reading the
      // openclaw.skill.json sidecar for every skill on every workspace pass.
      let resolution = cachedFrontmatter
        ? skillEntryResolutionCache.get(record)
        : undefined;
      if (!resolution) {
        resolution = {
          invocation: resolveSkillInvocationPolicy(frontmatter),
          metadata: resolveSkillEntryMetadata({ frontmatter, skillDir: skill.baseDir }),
        };
        if (cachedFrontmatter) {
          skillEntryResolutionCache.set(record, resolution);
        }
      }
      const entry: SkillEntry = {
        skill,
        frontmatter,
        metadata: resolution.metadata,
        invocation: resolution.invocation,
        exposure: {
          includeInRuntimeRegistry: true,
          includeInAvailableSkillsPrompt: !resolution.invocation.disableModelInvocation,
          userInvocable: resolution.invocation.userInvocable ?? true,
        },
      };
      if (record.syncSourceDir !== undefined) {
        entry.syncSourceDir = record.syncSourceDir;
      }
      if (record.syncDirName !== undefined) {
        entry.syncDirName = record.syncDirName;
      }
      return entry;
    });
  skillEntryCache.set(cacheKey, entries);
  pruneMapToMaxSize(skillEntryCache, MAX_SKILL_ENTRY_CACHE_SIZE);
  // 1201：记下这次真实加载的方式与各来源命中数（诊断用，见 skillLoadTraces 声明处）。
  skillLoadTraces.set(workspaceDir, {
    at: Date.now(),
    skillsDir: workspaceSkillsDir,
    workspaceOnly,
    workspaceCount: workspaceSkills.length,
    mergedCount: entries.length,
    snapshotVersion: getSkillsSnapshotVersion(workspaceDir),
    changeGeneration: getSkillsChangeGeneration(),
  });
  pruneMapToMaxSize(skillLoadTraces, MAX_SKILL_ENTRY_CACHE_SIZE);
  return entries;
}

function resolveEffectiveWorkspaceSkillFilter(opts?: {
  config?: OpenClawConfig;
  agentId?: string;
  agentSkillFilter?: "apply" | "ignore";
  skillFilter?: string[];
}): string[] | undefined {
  if (opts?.skillFilter !== undefined) {
    return normalizeSkillFilter(opts.skillFilter);
  }
  if (opts?.agentSkillFilter === "ignore" || !opts?.config || !opts.agentId) {
    return undefined;
  }
  return resolveEffectiveAgentSkillFilter(opts.config, opts.agentId);
}

function describeSkillLoadContext(
  workspaceDir: string,
  agentId?: string,
): string {
  return `workspace=${compactSkillPath(workspaceDir)}${agentId ? ` agent=${agentId}` : ""}`;
}

export function resolveWorkspaceSkillPromptEntries(
  workspaceDir: string,
  opts?: {
    config?: OpenClawConfig;
    managedSkillsDir?: string;
    bundledSkillsDir?: string;
    entries?: SkillEntry[];
    agentId?: string;
    skillFilter?: string[];
    skillOverrides?: Record<string, boolean>;
    eligibility?: SkillEligibilityContext;
    pluginMetadataSnapshot?: PluginMetadataSnapshot;
  },
): { eligible: SkillEntry[]; skillFilter: string[] | undefined } {
  const skillFilter = resolveEffectiveWorkspaceSkillFilter(opts);
  const skillEntries =
    opts?.entries ??
    mergeRemoteNodeSkillEntries(loadSkillEntries(workspaceDir, opts), {
      canExec: opts?.eligibility?.nodeSkills?.canExec,
      node: opts?.eligibility?.nodeSkills?.node,
    });
  return {
    eligible: filterSkillEntries(
      skillEntries,
      opts?.config,
      skillFilter,
      opts?.skillOverrides,
      opts?.eligibility,
      describeSkillLoadContext(workspaceDir, opts?.agentId),
      "prompt-entries",
    ),
    skillFilter,
  };
}

export function loadWorkspaceSkills(
  workspaceDir: string,
  opts?: WorkspaceSkillLoadOptions,
): SkillEntry[] {
  const entries = mergeRemoteNodeSkillEntries(loadSkillEntries(workspaceDir, opts), {
    canExec: opts?.eligibility?.nodeSkills?.canExec,
    node: opts?.eligibility?.nodeSkills?.node,
  });
  const effectiveSkillFilter = resolveEffectiveWorkspaceSkillFilter(opts);
  if (
    effectiveSkillFilter === undefined &&
    opts?.skillOverrides === undefined &&
    opts?.eligibility === undefined
  ) {
    return entries;
  }
  return filterSkillEntries(
    entries,
    opts?.config,
    effectiveSkillFilter,
    opts?.skillOverrides,
    opts?.eligibility,
    describeSkillLoadContext(workspaceDir, opts?.agentId),
    workspaceDir,
    "workspace-skills",
  );
}

/** Loads agent-workspace skills first, then execution-directory OpenClaw skills. */
export function loadMergedWorkspaceSkills(
  params: WorkspaceSkillRoots & WorkspaceSkillLoadOptions,
): SkillEntry[] {
  const { agentWorkspaceDir, executionSkillsDir } = normalizeWorkspaceSkillRoots(params);
  if (!executionSkillsDir) {
    return loadWorkspaceSkills(agentWorkspaceDir, params);
  }

  const agentEntries = mergeRemoteNodeSkillEntries(loadSkillEntries(agentWorkspaceDir, params), {
    canExec: params.eligibility?.nodeSkills?.canExec,
    node: params.eligibility?.nodeSkills?.node,
  });
  const agentEntriesByName = new Map(agentEntries.map((entry) => [entry.skill.name, entry]));
  const executionEntries = loadSkillEntries(agentWorkspaceDir, {
    ...params,
    workspaceOnly: true,
    workspaceSkillsDir: executionSkillsDir,
  }).filter((entry) => {
    const agentEntry = agentEntriesByName.get(entry.skill.name);
    if (!agentEntry) {
      return true;
    }
    warnSkillPrecedenceCollision(agentEntry.skill, entry.skill, agentWorkspaceDir);
    return false;
  });
  const effectiveSkillFilter = resolveEffectiveWorkspaceSkillFilter(params);
  return filterSkillEntries(
    [...agentEntries, ...executionEntries],
    params.config,
    effectiveSkillFilter,
    params.skillOverrides,
    params.eligibility,
    describeSkillLoadContext(agentWorkspaceDir, params.agentId),
    agentWorkspaceDir,
    "merged-workspace-skills",
  );
}

export function loadVisibleSkills(
  workspaceDir: string,
  opts?: {
    config?: OpenClawConfig;
    managedSkillsDir?: string;
    bundledSkillsDir?: string;
    skillFilter?: string[];
    skillOverrides?: Record<string, boolean>;
    agentId?: string;
    eligibility?: SkillEligibilityContext;
    pluginMetadataSnapshot?: PluginMetadataSnapshot;
  },
): SkillEntry[] {
  const entries = mergeRemoteNodeSkillEntries(loadSkillEntries(workspaceDir, opts), {
    canExec: opts?.eligibility?.nodeSkills?.canExec,
    node: opts?.eligibility?.nodeSkills?.node,
  });
  const effectiveSkillFilter = resolveEffectiveWorkspaceSkillFilter(opts);
  return filterSkillEntries(
    entries,
    opts?.config,
    effectiveSkillFilter,
    opts?.skillOverrides,
    opts?.eligibility,
    describeSkillLoadContext(workspaceDir, opts?.agentId),
    workspaceDir,
    "visible-skills",
  );
}

export function filterWorkspaceSkills(
  entries: SkillEntry[],
  opts?: {
    config?: OpenClawConfig;
    skillFilter?: string[];
    skillOverrides?: Record<string, boolean>;
    eligibility?: SkillEligibilityContext;
    /** 1201：仅供空结果留痕按工作区取加载方式；不参与任何判定。 */
    traceWorkspaceDir?: string;
  },
): SkillEntry[] {
  return filterSkillEntries(
    entries,
    opts?.config,
    opts?.skillFilter,
    opts?.skillOverrides,
    opts?.eligibility,
    undefined,
    opts?.traceWorkspaceDir,
    "filter-workspace-skills",
  );
}
