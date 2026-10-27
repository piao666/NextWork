import fs from "node:fs";
import path from "node:path";
import { canonicalizePath } from "../../agents/utils/paths.js";
import {
  onTrustedInternalDiagnosticEvent,
  type DiagnosticSkillUsedEvent,
} from "../../infra/diagnostic-events.js";
import { executeSqliteQuerySync, getNodeSqliteKysely } from "../../infra/kysely-sync.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { readConfigMachineState } from "../../state/config-machine-state.js";
import type { DB as OpenClawStateDatabase } from "../../state/openclaw-state-db.generated.js";
import {
  openOpenClawStateDatabase,
  runOpenClawStateWriteTransaction,
  type OpenClawStateDatabaseOptions,
} from "../../state/openclaw-state-db.js";
import { normalizeSkillIndexName } from "../discovery/skill-index.js";
import {
  readSkillReviewOutcomes,
  type SkillCollectionReviewStatus,
  type SkillExperienceReviewStatus,
} from "./collection-review-state.js";
import { parseSkillProposalRow } from "./store-sqlite-record.js";

const log = createSubsystemLogger("skills/curator");

export const SKILL_LIFECYCLE_CURATION_RETIRED_MESSAGE =
  "Skill lifecycle curation is retired. The weekly collection review manages the skill collection; pin, unpin, and restore no longer exist.";

type SkillLifecycleState = "active" | "archived" | "stale";
type CuratorDatabase = Pick<OpenClawStateDatabase, "skill_usage" | "skill_workshop_proposals">;
type SkillOverlapCandidate = { left: string; right: string; score: number };

export type SkillCuratorStatus = {
  lastAttemptAtMs: number | null;
  lastSuccessAtMs: number | null;
  lastError: string | null;
  collectionReview: Record<string, SkillCollectionReviewStatus>;
  experienceReview: Record<string, SkillExperienceReviewStatus>;
  counts: Record<SkillLifecycleState, number>;
  skills: Array<{
    skillFile: string;
    skillKey: string;
    skillName: string;
    state: SkillLifecycleState;
    pinned: boolean;
    createdAtMs: number;
    stateChangedAtMs: number;
    lastUsedAtMs: number | null;
    useCount: number;
    archivedReason: string | null;
  }>;
  overlaps: SkillOverlapCandidate[];
};

function curatorDb(options: OpenClawStateDatabaseOptions = {}) {
  const database = openOpenClawStateDatabase(options);
  return { database, kysely: getNodeSqliteKysely<CuratorDatabase>(database.db) };
}

function canonicalSkillKey(name: string): string {
  const key = normalizeSkillIndexName(name);
  if (!key) {
    throw new Error(`Invalid skill name: ${name}`);
  }
  return key;
}

export type SkillUsageFacts = { lastUsedAtMs: number; useCount: number };

/** Single reader for recorded usage; callers pass canonical skill files. */
export function readSkillUsageByFile(
  skillFiles: readonly string[],
  options: OpenClawStateDatabaseOptions = {},
): Map<string, SkillUsageFacts> {
  if (skillFiles.length === 0) {
    return new Map();
  }
  const { database, kysely } = curatorDb(options);
  const rows = executeSqliteQuerySync(
    database.db,
    kysely
      .selectFrom("skill_usage")
      .select(["skill_file", "last_used_at_ms", "use_count"])
      .where("skill_file", "in", [...skillFiles]),
  ).rows;
  return new Map(
    rows.map((row) => [
      row.skill_file,
      { lastUsedAtMs: row.last_used_at_ms, useCount: row.use_count },
    ]),
  );
}

export type SkillUsageByKey = { skillDirectories: string[]; sessionCount: number };

/**
 * 累计**会话数**，按规范化后的 `skill_key` 聚合（2026-10-26 需求方定案，10-27 改口径）。
 *
 * `skill_usage` 是按 `skill_file` 整条路径聚合的，所以同一个技能会横跨多行 ——
 * 开发态与生产态的 skills 根、workspace 副本、vendor runtime 副本各占一行
 * （实测 `pdf` 就有 3 行：1 + 10 + 11）。工坊的频率门槛说的是**技能**不是文件，
 * 所以这里求和。
 *
 * **数的是会话不是次数**（2026-10-27 需求方）：「只要这个技能被真实读取过 ≥1 次，
 * 并且是新建对话，就算一次触发；总次数 ≥3 就能被扫到」。同一个会话里读十遍仍然算 1。
 * 老行没有会话维度（`session_count` 是 NULL），用累计读次数 `use_count` 兜底，
 * 免得改口径当场把已经在门槛上的技能全部打回原形。
 *
 * **故意带上目录名**：历史转写里只出现 `read …/SKILLs/<目录>/SKILL.md`，
 * 而 frontmatter 里的 key 并不总等于目录名（`remotion-best-practices` 住在 `remotion/`），
 * 审阅官要靠这个对齐「这段话用的是哪个技能」。
 */
export function readSkillUsageByKey(
  options: OpenClawStateDatabaseOptions = {},
): Map<string, SkillUsageByKey> {
  const { database, kysely } = curatorDb(options);
  const rows = executeSqliteQuerySync(
    database.db,
    kysely
      .selectFrom("skill_usage")
      .select(["skill_file", "skill_key", "use_count", "session_count"]),
  ).rows;
  const usageByKey = new Map<string, SkillUsageByKey>();
  for (const row of rows) {
    // 纯中文等无法规范化的 key 会得到空串，退回原值，别把它们并成一条。
    const skillKey = normalizeSkillIndexName(row.skill_key) || row.skill_key.trim();
    if (!skillKey) {
      continue;
    }
    const directory = path.basename(path.dirname(row.skill_file));
    const entry = usageByKey.get(skillKey) ?? { skillDirectories: [], sessionCount: 0 };
    entry.sessionCount += row.session_count ?? row.use_count;
    if (directory && !entry.skillDirectories.includes(directory)) {
      entry.skillDirectories.push(directory);
    }
    usageByKey.set(skillKey, entry);
  }
  return usageByKey;
}

export function getSkillCuratorStatus(
  options: OpenClawStateDatabaseOptions = {},
): SkillCuratorStatus {
  const { database, kysely } = curatorDb(options);
  const state = readConfigMachineState<{
    lastAttemptAtMs: number;
    lastSuccessAtMs: number | null;
    lastError: string | null;
    lastResult: Record<string, unknown>;
  }>("skills.curatorState", options);
  const reviewOutcomes = readSkillReviewOutcomes(options);
  const proposalRows = executeSqliteQuerySync(
    database.db,
    kysely
      .selectFrom("skill_workshop_proposals")
      .selectAll()
      .where("kind", "=", "create")
      .where("status", "=", "applied")
      .orderBy("applied_at", "asc")
      .orderBy("proposal_id", "asc"),
  ).rows;
  const curatedByFile = new Map<
    string,
    { skillFile: string; skillKey: string; skillName: string; createdAtMs: number }
  >();
  for (const row of proposalRows) {
    const record = parseSkillProposalRow(row);
    if (!record || record.createdBy !== "skill-workshop" || !record.appliedAt) {
      continue;
    }
    const appliedAtMs = Date.parse(record.appliedAt);
    const skillFile = canonicalizePath(record.target.skillFile);
    if (!Number.isFinite(appliedAtMs) || !fs.existsSync(skillFile)) {
      continue;
    }
    const existing = curatedByFile.get(skillFile);
    if (existing) {
      existing.createdAtMs = Math.min(existing.createdAtMs, appliedAtMs);
      continue;
    }
    curatedByFile.set(skillFile, {
      skillFile,
      skillKey: canonicalSkillKey(record.target.skillKey || record.target.skillName),
      skillName: record.target.skillName,
      createdAtMs: appliedAtMs,
    });
  }
  const curatedSkills = [...curatedByFile.values()].toSorted((left, right) =>
    left.skillFile.localeCompare(right.skillFile),
  );
  const usageByFile = readSkillUsageByFile(
    curatedSkills.map((skill) => skill.skillFile),
    options,
  );
  const skills: SkillCuratorStatus["skills"] = curatedSkills.map((skill) => {
    const usage = usageByFile.get(skill.skillFile);
    return {
      skillFile: skill.skillFile,
      skillKey: skill.skillKey,
      skillName: skill.skillName,
      createdAtMs: skill.createdAtMs,
      state: "active",
      pinned: false,
      stateChangedAtMs: skill.createdAtMs,
      lastUsedAtMs: usage?.lastUsedAtMs ?? null,
      useCount: usage?.useCount ?? 0,
      archivedReason: null,
    };
  });
  return {
    lastAttemptAtMs: state?.lastAttemptAtMs ?? null,
    lastSuccessAtMs: state?.lastSuccessAtMs ?? null,
    lastError: state?.lastError ?? null,
    collectionReview: reviewOutcomes.collectionReviews,
    experienceReview: reviewOutcomes.experienceReviews,
    counts: { active: skills.length, stale: 0, archived: 0 },
    skills,
    overlaps: [],
  };
}

function recordSkillUsage(
  event: Pick<
    DiagnosticSkillUsedEvent,
    "agentId" | "skillName" | "skillSource" | "ts" | "sessionId" | "sessionKey"
  > & {
    skillFile?: string;
  },
  options: OpenClawStateDatabaseOptions = {},
): void {
  const rawSkillFile = event.skillFile?.trim();
  // File identity prevents a same-named skill in another workspace from inheriting usage.
  if (!rawSkillFile || !path.isAbsolute(rawSkillFile)) {
    log.debug(`skipping skill usage without file identity: ${event.skillName}`);
    return;
  }
  const skillFile = canonicalizePath(path.resolve(rawSkillFile));
  const skillKey = canonicalSkillKey(event.skillName);
  // 2026-10-27 需求方口径：门槛数的是「多少个会话真的读过它」。优先用会话实例 id；
  // 只有 sessionKey 时退而用它 —— 至少能把同一段对话里的重复读折叠掉。
  const sessionId = event.sessionId?.trim() || event.sessionKey?.trim() || undefined;
  runOpenClawStateWriteTransaction(({ db }) => {
    const kysely = getNodeSqliteKysely<CuratorDatabase>(db);
    executeSqliteQuerySync(
      db,
      kysely
        .insertInto("skill_usage")
        .values({
          skill_file: skillFile,
          skill_key: skillKey,
          skill_name: event.skillName,
          skill_source: event.skillSource,
          first_used_at_ms: event.ts,
          last_used_at_ms: event.ts,
          use_count: 1,
          last_agent_id: event.agentId ?? null,
          session_count: 1,
          last_session_id: sessionId ?? null,
        })
        .onConflict((conflict) =>
          conflict.column("skill_file").doUpdateSet((eb) => ({
            skill_key: skillKey,
            skill_name: event.skillName,
            skill_source: event.skillSource,
            first_used_at_ms: eb.fn<number>("min", [eb.ref("first_used_at_ms"), eb.val(event.ts)]),
            last_used_at_ms: eb.fn<number>("max", [eb.ref("last_used_at_ms"), eb.val(event.ts)]),
            use_count: eb("use_count", "+", 1),
            // 会话数：老行（session_count 还是 NULL）先拿累计读次数垫底 —— 那些会话早就数过，
            // 不该在这次改口径时凭空 +1；同一会话再读不涨；换了会话才 +1。
            session_count: sessionId
              ? eb
                  .case()
                  .when("session_count", "is", null)
                  .then(eb.ref("use_count"))
                  .when("last_session_id", "=", sessionId)
                  .then(eb.ref("session_count"))
                  .else(eb("session_count", "+", 1))
                  .end()
              : eb
                  .case()
                  .when("session_count", "is", null)
                  .then(eb.ref("use_count"))
                  .else(eb.ref("session_count"))
                  .end(),
            last_session_id: sessionId ?? eb.ref("last_session_id"),
            last_agent_id: eb
              .case()
              .when("last_used_at_ms", "<=", event.ts)
              .then(event.agentId ?? null)
              .else(eb.ref("last_agent_id"))
              .end(),
          })),
        ),
    );
  }, options);
}

/** Listener failures must never propagate into the tool execution that emitted usage. */
export function registerSkillUsageTracking(options: OpenClawStateDatabaseOptions = {}): () => void {
  return onTrustedInternalDiagnosticEvent((event, metadata, privateData) => {
    if (!metadata.trusted || event.type !== "skill.used") {
      return;
    }
    try {
      recordSkillUsage({ ...event, skillFile: privateData.skillUsage?.skillFile }, options);
    } catch (error) {
      log.warn(`failed to record skill usage: ${String(error)}`);
    }
  });
}

export function clearSkillUsageForRemovedSkills(
  skillFiles: readonly string[],
  options: OpenClawStateDatabaseOptions = {},
): void {
  if (skillFiles.length === 0) {
    return;
  }
  runOpenClawStateWriteTransaction(({ db }) => {
    const kysely = getNodeSqliteKysely<CuratorDatabase>(db);
    executeSqliteQuerySync(
      db,
      kysely.deleteFrom("skill_usage").where(
        "skill_file",
        "in",
        skillFiles.map((skillFile) => canonicalizePath(skillFile)),
      ),
    );
  }, options);
}
