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
import { ensureSkillUsageSessionsSchema } from "../../state/openclaw-state-db-schema-additive.js";
import { tableExists } from "../../state/openclaw-state-db-schema-helpers.js";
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
type CuratorDatabase = Pick<
  OpenClawStateDatabase,
  "skill_usage" | "skill_usage_sessions" | "skill_workshop_proposals"
>;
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
 * **2026-10-30：`sinceMs` 给了就改数「窗口内会话数」。** 需求方口径是「用户选了几天，
 * 这些天里被 ≥3 个会话调用过的技能」，而准入侧（`readSkillUsageSessionWindow`）已经
 * 按窗口筛了 —— 提示词侧若还报累计数，两边会当场打架：清单写着 `read in 12 sessions`
 * 的技能，实际只进来 2 个会话，审阅官据此提的提案全是无据的。明细表有数据时用它算
 * 窗口内会话数；明细还空（升级后第一行都没攒到）则退回累计口径，与准入侧的降级一致。
 *
 * **故意带上目录名**：历史转写里只出现 `read …/SKILLs/<目录>/SKILL.md`，
 * 而 frontmatter 里的 key 并不总等于目录名（`remotion-best-practices` 住在 `remotion/`），
 * 审阅官要靠这个对齐「这段话用的是哪个技能」。目录名始终按整表给全，不随窗口收窄 ——
 * 多给别名只是帮它认人，不会让它误判门槛。
 */
export function readSkillUsageByKey(
  options: OpenClawStateDatabaseOptions = {},
  params: { sinceMs?: number } = {},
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
  const sinceMs = params.sinceMs;
  if (sinceMs === undefined) {
    return usageByKey;
  }
  let window: SkillUsageSessionWindow;
  try {
    window = readSkillUsageSessionWindow({ minSessionCount: 1, sinceMs }, options);
  } catch (error) {
    // 读明细失败不该把整条进化链路锁死，退回累计口径（与 `readHistoryScanSkillUsage` 同思路）。
    log.warn(`skill usage session window unavailable, keeping cumulative counts: ${String(error)}`);
    return usageByKey;
  }
  if (!window.hasDetail) {
    // 升级后还没明细：累计口径是唯一事实来源，不能当成「窗口内零调用」。
    return usageByKey;
  }
  // 有明细 ⇒ 窗口内会话数才是权威；窗口内没碰过的技能归零（下限 0，不会是负数）。
  for (const [skillKey, entry] of usageByKey) {
    entry.sessionCount = window.sessionCountsByKey.get(skillKey) ?? 0;
  }
  return usageByKey;
}

/** 历史扫描的「技能 → 会话」反查结果。 */
export type SkillUsageSessionWindow = {
  /** 窗口内调用过达标技能的会话标识；既可能是会话实例 id，也可能是 sessionKey。 */
  sessionIds: ReadonlySet<string>;
  /** 窗口内达标的技能 key（已按 `readSkillUsageByKey` 同口径规范化）。 */
  eligibleSkillKeys: ReadonlySet<string>;
  /**
   * 窗口内**每个**技能各自的会话数，不设门槛（未达标的也在里面）。
   * 提示词侧要按同一窗口报数，否则会和准入侧对不上。
   */
  sessionCountsByKey: ReadonlyMap<string, number>;
  /**
   * 明细表里是否存在任何一行。false = 升级后还没回填（10-30 之前的数据没有明细），
   * 调用方必须退回原来的全量枚举，否则扫描会静默变成「零候选」。
   * 注意与「窗口内零行」区分：有明细但窗口内没有调用，是正常的新口径零候选。
   */
  hasDetail: boolean;
};

/**
 * 2026-10-30 需求方口径：历史扫描只分析「选定的天数窗口内、被 ≥`minSessionCount` 个
 * 会话调用过的技能」所对应的那些会话本身，而不是全量会话 —— 这是把扫描从
 * 「读几百条转写」压到「读几条」的关键。
 *
 * 三个必须留在注释里的坑：
 *
 * 1. **技能是 `skill_key` 不是 `skill_file`**。同一个技能会横跨多行（开发态/生产态/
 *    workspace/vendor 副本），而会话数门槛说的是技能。所以先在 SQL 里按 file 取行，
 *    再在 JS 里按规范化 key 聚合去重 —— 归一化只在 JS 有，SQL 做不到。
 * 2. **会话标识可能是 sessionKey**。`recordSkillUsage` 拿不到 `sessionId` 时会退而存
 *    `sessionKey`，所以反查命中要同时比对候选的 `instanceId` 和 `sessionKey`。
 * 3. **缺表不是错误**。明细表是 lazy additive，老库上可能还不存在；缺表等价于
 *    `hasDetail: false`，由调用方降级，别在这里抛。
 */
export function readSkillUsageSessionWindow(
  params: { minSessionCount: number; sinceMs?: number },
  options: OpenClawStateDatabaseOptions = {},
): SkillUsageSessionWindow {
  const { database, kysely } = curatorDb(options);
  if (!tableExists(database.db, "skill_usage_sessions")) {
    return {
      sessionIds: new Set(),
      eligibleSkillKeys: new Set(),
      sessionCountsByKey: new Map(),
      hasDetail: false,
    };
  }
  // 「有没有明细」和「窗口内有没有行」是两回事：升级后表刚建好但窗口内还没调用时，
  // 前者为真、后者为空 —— 这时必须按新口径返回零候选，不能降级成全量。
  const hasDetail =
    executeSqliteQuerySync(
      database.db,
      kysely.selectFrom("skill_usage_sessions").select("session_id").limit(1),
    ).rows.length > 0;
  let query = kysely
    .selectFrom("skill_usage_sessions as usage_session")
    .innerJoin("skill_usage as usage", "usage.skill_file", "usage_session.skill_file")
    .select(["usage_session.session_id", "usage.skill_key", "usage_session.last_used_at_ms"]);
  if (params.sinceMs !== undefined) {
    query = query.where("usage_session.last_used_at_ms", ">=", params.sinceMs);
  }
  const rows = executeSqliteQuerySync(database.db, query).rows;
  const sessionsByKey = new Map<string, Set<string>>();
  const skillKeysBySession = new Map<string, Set<string>>();
  for (const row of rows) {
    // 纯中文等无法规范化的 key 会得到空串，退回原值，别把它们并成一条。
    const skillKey = normalizeSkillIndexName(row.skill_key) || row.skill_key.trim();
    const sessionId = row.session_id?.trim();
    if (!skillKey || !sessionId) {
      continue;
    }
    const sessions = sessionsByKey.get(skillKey) ?? new Set<string>();
    sessions.add(sessionId);
    sessionsByKey.set(skillKey, sessions);
    const skillKeys = skillKeysBySession.get(sessionId) ?? new Set<string>();
    skillKeys.add(skillKey);
    skillKeysBySession.set(sessionId, skillKeys);
  }
  const eligibleSkillKeys = new Set(
    [...sessionsByKey]
      .filter(([, sessions]) => sessions.size >= params.minSessionCount)
      .map(([skillKey]) => skillKey),
  );
  const sessionIds = new Set<string>();
  for (const [sessionId, skillKeys] of skillKeysBySession) {
    if ([...skillKeys].some((skillKey) => eligibleSkillKeys.has(skillKey))) {
      sessionIds.add(sessionId);
    }
  }
  const sessionCountsByKey = new Map(
    [...sessionsByKey].map(([skillKey, sessions]) => [skillKey, sessions.size] as const),
  );
  return { sessionIds, eligibleSkillKeys, sessionCountsByKey, hasDetail };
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
    // 明细表是 lazy additive：老库上第一次写入才建，读侧缺表要能降级。
    ensureSkillUsageSessionsSchema(db);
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
    // 明细：每次 skill.used 记一行 (skill_file, session_id)。
    // 历史扫描要按「时间窗内调用过的技能 → 会话」反查候选，而 skill_usage 的
    // session_count 只是个累计数字，反查不出是哪些会话。同一会话重复读只推
    // last_used_at_ms —— 第一行不会被覆盖，时间窗按「最后一次调用」判新鲜度。
    if (sessionId) {
      executeSqliteQuerySync(
        db,
        kysely
          .insertInto("skill_usage_sessions")
          .values({
            skill_file: skillFile,
            session_id: sessionId,
            first_used_at_ms: event.ts,
            last_used_at_ms: event.ts,
            agent_id: event.agentId ?? null,
          })
          .onConflict((conflict) =>
            conflict.columns(["skill_file", "session_id"]).doUpdateSet((eb) => ({
              first_used_at_ms: eb.fn<number>("min", [
                eb.ref("first_used_at_ms"),
                eb.val(event.ts),
              ]),
              last_used_at_ms: eb.fn<number>("max", [
                eb.ref("last_used_at_ms"),
                eb.val(event.ts),
              ]),
              agent_id: eb
                .case()
                .when("last_used_at_ms", "<=", event.ts)
                .then(event.agentId ?? null)
                .else(eb.ref("agent_id"))
                .end(),
            })),
          ),
      );
    }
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
  const canonicalFiles = skillFiles.map((skillFile) => canonicalizePath(skillFile));
  runOpenClawStateWriteTransaction(({ db }) => {
    const kysely = getNodeSqliteKysely<CuratorDatabase>(db);
    executeSqliteQuerySync(
      db,
      kysely.deleteFrom("skill_usage").where("skill_file", "in", canonicalFiles),
    );
    // 明细表是 lazy additive，老库上可能还不存在；缺表时无事可清。
    if (!tableExists(db, "skill_usage_sessions")) {
      return;
    }
    // 不跟着删会留下孤儿明细：`hasDetail` 会被它们一直撑成 true，而反查 join 不到
    // `skill_usage`，表现为「窗口内永远零达标技能」—— 扫描会静默空转。
    executeSqliteQuerySync(
      db,
      kysely
        .deleteFrom("skill_usage_sessions")
        .where("skill_file", "in", canonicalFiles),
    );
  }, options);
}
