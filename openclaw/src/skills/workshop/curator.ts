import fs from "node:fs";
import path from "node:path";
import { canonicalizePath } from "../../agents/utils/paths.js";
import {
  onTrustedInternalDiagnosticEvent,
  type DiagnosticSkillUsedEvent,
} from "../../infra/diagnostic-events.js";
import {
  executeSqliteQuerySync,
  executeSqliteQueryTakeFirstSync,
  getNodeSqliteKysely,
} from "../../infra/kysely-sync.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { resolveSkillWorkshopConfig } from "./config.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import { isEncryptedSkillFileSync } from "../loading/skill-crypto.js";
import { readConfigMachineState } from "../../state/config-machine-state.js";
import { ensureSkillUsageSessionsSchema } from "../../state/openclaw-state-db-schema-additive.js";
import {
  ensureColumn,
  tableExists,
  tableHasColumn,
} from "../../state/openclaw-state-db-schema-helpers.js";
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
 * **2026-10-30：`sinceMs` 给了就改数「窗口内会话数」。** 语义是「在给定时间窗口里
 * 被几个会话调用过」。明细表有数据时用它算窗口内会话数；明细还空（升级后第一行都没攒到）
 * 则退回累计口径。
 *
 * **2026-10-31 起本函数没有生产调用方**（提示词侧门槛已撤、准入侧按技能反查会话也已删），
 * 只剩单测在用。保留原因与 `readSkillUsageSessionWindow` 相同：它把「同一技能横跨多行
 * 的 `skill_file` 求和成会话数」这件事做对了，删掉就没有可参照的实现。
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
    window = readSkillUsageSessionWindow({ minCallsPerSession: 1, sinceMs }, options);
  } catch (error) {
    // 读明细失败不该把整条调用锁死，退回累计口径。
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
  /** 窗口内**单会话调用次数达标**的那些会话；既可能是会话实例 id，也可能是 sessionKey。 */
  sessionIds: ReadonlySet<string>;
  /** 窗口内至少有一个会话把调用次数攒到门槛的技能 key（已按 `readSkillUsageByKey` 同口径规范化）。 */
  eligibleSkillKeys: ReadonlySet<string>;
  /**
   * 窗口内**每个**技能各自被多少个不同会话调用过（不设门槛，未达标的也在里面）。
   * 与 `minCallsPerSession` 无关：这是「会话数」不是「单会话调用次数」。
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
 * 2026-10-30/31 需求方口径的演变，看这段能省掉一次误解：
 *
 * - 10-30 第一版：历史扫描只分析「窗口内被 **≥3 个会话**调用过的技能」所对应的那些会话。
 * - 10-31 上午：原话「不用跨对话，是**一个对话**，调用累计到 10 次的时候就触发扫描」，
 *   门槛改成「同一个技能在同一个会话里被调用了几次」。
 * - **10-31 定案（现行）：两层技能门槛全部撤销**。原话「只把按技能反查会话这一步
 *   （`resolveScopedSessionIds`）删掉」—— 准入侧不再按技能调用次数挑会话，
 *   候选范围只由会话准入规则决定。本函数因此**没有生产调用方**（只剩
 *   `readSkillUsageByKey` 的 `sinceMs` 分支与单测在用），刻意保留：
 *   它是按 `skill_key` 聚合会话窗口的唯一实现，删掉后两张表就彻底没人读，
 *   「这张表为什么存在」会失传。
 *
 * 三个必须留在注释里的坑：
 *
 * 1. **技能是 `skill_key` 不是 `skill_file`**。同一个技能会横跨多行（开发态/生产态/
 *    workspace/vendor 副本），次数门槛说的是技能。所以先在 SQL 里按 file 取行，
 *    再在 JS 里按规范化 key 聚合 —— 归一化只在 JS 有，SQL 做不到。
 *    同一 (skill_key, session) 命中多行时**次数相加**。
 * 2. **会话标识可能是 sessionKey**。`recordSkillUsage` 拿不到 `sessionId` 时会退而存
 *    `sessionKey`，所以反查命中要同时比对候选的 `instanceId` 和 `sessionKey`。
 * 3. **缺表不是错误**。明细表是 lazy additive，老库上可能还不存在；缺表等价于
 *    `hasDetail: false`，由调用方降级，别在这里抛。
 *
 * `use_count` 是 10-31 才加的列，老行补列后是 NULL。这里用 `?? 1` 兜底（有行即至少
 * 调过 1 次）——**不往上凑**：单会话次数没法从累计读数里反推，凑出来的数会让门槛失真。
 */
export function readSkillUsageSessionWindow(
  params: { minCallsPerSession: number; sinceMs?: number },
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
  // `use_count` 是 10-31 才加的列，老库上可能还没补上（见 `ensureSkillUsageSessionsSchema`
  // 里的补列）。缺列时**绝不能**把它写进 select —— 整条 SQL 会抛 `no such column`，
  // 候选枚举被降级成全量扫描，10 次门槛当场失效。缺列就按 NULL 处理（下游 `?? 1` 兜底）。
  //
  // 光降级不够：扫描是**只读**路径，如果它先于下一次 `skill.used` 写入跑（很常见 ——
  // 刚升级完就进工坊），写侧那轮补列还没发生，这一枪就只能拿到全 NULL 的次数。
  // 所以这里也补一次。只读库会抛错，吞掉即可，下面的 `hasUseCountColumn` 已兜住降级。
  let hasUseCountColumn = tableHasColumn(database.db, "skill_usage_sessions", "use_count");
  if (!hasUseCountColumn) {
    try {
      hasUseCountColumn = ensureColumn(database.db, "skill_usage_sessions", "use_count INTEGER");
    } catch {
      hasUseCountColumn = false;
    }
  }
  const baseQuery = () => {
    const query = kysely
      .selectFrom("skill_usage_sessions as usage_session")
      .innerJoin("skill_usage as usage", "usage.skill_file", "usage_session.skill_file");
    return params.sinceMs !== undefined
      ? query.where("usage_session.last_used_at_ms", ">=", params.sinceMs)
      : query;
  };
  const rows: Array<{
    session_id: string;
    skill_key: string;
    last_used_at_ms: number;
    use_count: number | null;
  }> = hasUseCountColumn
    ? executeSqliteQuerySync(
        database.db,
        baseQuery().select([
          "usage_session.session_id",
          "usage_session.use_count",
          "usage.skill_key",
          "usage_session.last_used_at_ms",
        ]),
      ).rows
    : executeSqliteQuerySync(
        database.db,
        baseQuery().select([
          "usage_session.session_id",
          "usage.skill_key",
          "usage_session.last_used_at_ms",
        ]),
      ).rows.map((row) => ({ ...row, use_count: null }));
  // skillKey → sessionId → 调用次数（跨 skill_file 相加）。
  const callsByKey = new Map<string, Map<string, number>>();
  for (const row of rows) {
    // 纯中文等无法规范化的 key 会得到空串，退回原值，别把它们并成一条。
    const skillKey = normalizeSkillIndexName(row.skill_key) || row.skill_key.trim();
    const sessionId = row.session_id?.trim();
    if (!skillKey || !sessionId) {
      continue;
    }
    const bySession = callsByKey.get(skillKey) ?? new Map<string, number>();
    bySession.set(sessionId, (bySession.get(sessionId) ?? 0) + (row.use_count ?? 1));
    callsByKey.set(skillKey, bySession);
  }
  const eligibleSkillKeys = new Set<string>();
  const sessionIds = new Set<string>();
  const sessionCountsByKey = new Map<string, number>();
  for (const [skillKey, bySession] of callsByKey) {
    // 会话数照旧报出来（与门槛无关），`readSkillUsageByKey` 的窗口口径要用。
    sessionCountsByKey.set(skillKey, bySession.size);
    for (const [sessionId, calls] of bySession) {
      if (calls >= params.minCallsPerSession) {
        eligibleSkillKeys.add(skillKey);
        sessionIds.add(sessionId);
      }
    }
  }
  return { sessionIds, eligibleSkillKeys, sessionCountsByKey, hasDetail };
}

/**
 * 某技能最近一次 **applied** 的时刻（毫秒）；没有 applied 提案时 `undefined`。
 *
 * ⚠️ 2026-11-17 落地纪律（用户拍板「字段和现有不兼容就按现有代码来」）：
 * 算法 B1 写的是 `WHERE target_skill_file = ?`，但 `skill_workshop_proposals` 表
 * **没有这一列** —— 技能文件路径在 `record_json` 的 `target.skillFile` 里
 * （`openclaw-state-db.generated.d.ts` 的 `SkillWorkshopProposals` 字段清单可证）。
 * 现有代码（`getSkillCuratorStatus`）的做法是整表读出来在 JS 里解析，这里照办：
 * 提案受 `maxPending`（默认 50）约束，量级可控。
 *
 * reject 的行 `applied_at IS NULL`，本查询天然不返回它们 —— 与「reject 不清计数」
 * （2026-11-17 用户拍板）一致。
 */
function readLastAppliedAtMs(
  database: { db: Parameters<typeof executeSqliteQuerySync>[0] },
  kysely: ReturnType<typeof curatorDb>["kysely"],
  skillFile: string,
): number | undefined {
  // 整行取：`parseSkillProposalRow` 会拿 record_json 与各列做一致性校验
  // （id/kind/status/created_at/draft_hash…），只给 record_json 会校验不过。
  // 1118（算法口径答复）：**reject 也推进窗口**——窗口取 applied 与 rejected 两类
  // 终态的最近时刻（applied_at / rejectedAt 各自的时间列）。语义：「这批证据
  // 已经看过并给出了结论（采纳或拒绝）」，之后的进化从该时刻起重新计数。
  // 连续 reject 是否要暂停自进化（冷却期）算法侧后续再议，当前不实现。
  const rows = executeSqliteQuerySync(
    database.db,
    kysely
      .selectFrom("skill_workshop_proposals")
      .selectAll()
      .where("status", "in", ["applied", "rejected"]),
  ).rows;
  let latest: number | undefined;
  for (const row of rows) {
    const record = parseSkillProposalRow(row);
    if (!record) {
      continue;
    }
    if (canonicalizePath(record.target.skillFile) !== skillFile) {
      continue;
    }
    // applied 取 applied_at 列；rejected 取 record 里的 rejectedAt（行级无该列，
    // status=rejected 的行 rejected_at 列为 NULL，时间戳在 record_json 里）。
    const terminalAtMs = row.status === "rejected"
      ? Date.parse(record.rejectedAt ?? "")
      : row.applied_at
        ? Date.parse(row.applied_at)
        : Number.NaN;
    if (!Number.isFinite(terminalAtMs)) {
      continue;
    }
    if (latest === undefined || terminalAtMs > latest) {
      latest = terminalAtMs;
    }
  }
  return latest;
}

/**
 * 2026-11-17 技能自进化 S2（算法 §4.1 计数 SQL）：某个技能在窗口内的 **confirmed 会话数**。
 *
 * 口径：
 * - `COUNT(DISTINCT COALESCE(root_session_id, session_id)) WHERE confirmed` ——
 *   **族**去重（1118 算法口径答复）：同一逻辑对话（主 agent + 其子 agent）只算
 *   1 次；root 缺失的行回退自身 session_id（主会话/老行/cron 孤儿各自成族）；
 * - 窗口 = `last_applied_at` 之后（算法 §4.1 原文 `last_used_at_ms > COALESCE(last_applied_at, 0)`）；
 * - `last_applied_at` 取该技能最近一次 applied 提案的 `applied_at`（算法 B1）。
 *
 * **reject 不清计数**（2026-11-17 用户拍板「按现有逻辑」）：rejected 行 `applied_at`
 * 为 NULL，本来就不在结果集里，无需额外处理。
 *
 * 缺表（老库懒建还没发生）⇒ 返回 0，调用方按「未达标」处理。
 */
/**
 * 【2026-12-09 算法口径】按对话查出「模型真正使用了哪些技能」。
 *
 * 口径：提案归属以**模型实际使用的技能**为准，不再由扫描模型按对话内容去猜。
 * 「真正使用」= 读取过该技能的 SKILL.md，**并且**通过了 applied 判定
 * （`applied_status = 'confirmed'`）。读取后放弃的（read-only / 未判定）不算。
 * 一段对话真正使用了多个技能时，每个技能都返回，各自参与计数与进化。
 *
 * 键是对话的 `session_key`（形如 `agent:main:lobsterai:<id>`），与历史扫描列候选
 * 会话时用的 sessionKey 同一种形态。同一段对话同一技能可能有多行（每轮一行），
 * 这里按技能去重，每段对话每个技能只出现一次。
 *
 * 缺表（老库懒建还没发生）⇒ 返回空 Map。
 */
export function readConfirmedSkillsBySessionKey(
  params: { sessionKeys: readonly string[] },
  options: OpenClawStateDatabaseOptions = {},
): Map<string, string[]> {
  const result = new Map<string, string[]>();
  if (params.sessionKeys.length === 0) {
    return result;
  }
  const { database, kysely } = curatorDb(options);
  if (!tableExists(database.db, "skill_usage_sessions")) {
    return result;
  }
  const wanted = new Set(params.sessionKeys);
  const rows = executeSqliteQuerySync(
    database.db,
    kysely
      .selectFrom("skill_usage_sessions")
      .select(["session_key", "skill_file"])
      .where("applied_status", "=", "confirmed"),
  ).rows;
  // skill_file 是落库用的真实路径；技能名取它所在目录的目录名，与技能 key 一致。
  const bySession = new Map<string, Set<string>>();
  for (const row of rows) {
    const sessionKey = typeof row.session_key === "string" ? row.session_key.trim() : "";
    if (!sessionKey || !wanted.has(sessionKey)) {
      continue;
    }
    const skillFile = typeof row.skill_file === "string" ? row.skill_file : "";
    const skillName = skillFile.split(/[\\/]/).filter(Boolean).at(-2) ?? "";
    if (!skillName) {
      continue;
    }
    const skills = bySession.get(sessionKey) ?? new Set<string>();
    skills.add(skillName);
    bySession.set(sessionKey, skills);
  }
  for (const [sessionKey, skills] of bySession) {
    result.set(sessionKey, [...skills].sort());
  }
  return result;
}

export function readSkillConfirmedSessionCount(
  params: { skillFile: string },
  options: OpenClawStateDatabaseOptions = {},
): number {
  const skillFile = canonicalizePath(path.resolve(params.skillFile));
  const { database, kysely } = curatorDb(options);
  if (!tableExists(database.db, "skill_usage_sessions")) {
    return 0;
  }
  const lastAppliedAtMs = readLastAppliedAtMs(database, kysely, skillFile);
  // 1118（算法口径答复）：按**族**去重——同一逻辑对话（主 agent + 它 spawn 的
  // 子 agent）只计 1 次。族键 = root_session_id（S1 判定时沿 spawnedBy 上溯写入；
  // 拿不到 lineage 的行该列为 NULL）回退 session_id（自己就是根或老行）。
  // COALESCE 在 SQLite 里对 NULL 取后者，NULL 行自然落回自身 id ——
  // 「主会话（无 lineage → root 列 NULL）+ 子会话（root = 主）」折叠成 1 个键。
  // cron 孤儿 run：每轮一个新 runKey、无 lineage → 各自成族（不同对话），
  // 仍各计 1 次 —— 与「按对话去重」语义一致（每轮就是独立一次对话）。
  const windowed = kysely
    .selectFrom("skill_usage_sessions")
    .select((eb) =>
      eb.fn<number>("count", [
        eb.fn("distinct", [
          eb.fn("coalesce", ["root_session_id", "session_id"]),
        ]),
      ]).as("session_count"),
    )
    .where("skill_file", "=", skillFile)
    .where("applied_status", "=", "confirmed");
  const scoped =
    lastAppliedAtMs === undefined
      ? windowed
      : windowed.where("last_used_at_ms", ">", lastAppliedAtMs);
  const row = executeSqliteQueryTakeFirstSync(database.db, scoped);
  return Number(row?.session_count ?? 0);
}

/**
 * 列出本机追踪过的所有技能文件（去重）。
 *
 * 用途：定向回溯 cron tick 要枚举「哪些技能可能已达标」。
 *
 * **两表并集**（不是只看明细表）：
 * - `skill_usage_sessions` —— 有会话明细的技能，才有 confirmed 行；
 * - `skill_usage` —— 老数据可能只有聚合行、没有明细（明细表 10-30 才加），
 *   只看明细表会让这类技能永远进不了候选。
 *
 * 2026-11-25 注释修订（对齐《自进化对接方案》§1.2）：本函数历史注释曾以
 * 「冷启动兜底（算法 B2）」解释两表并集的动机——冷启动已于 1120 拍板撤除
 * （单一链路，confirmed 唯一口径，见 isSkillEvolutionTriggered 头注释），原
 * 依据失效。并集本身保留：理由是老数据兼容（聚合行先于明细表存在），与
 * 冷启动无关。
 */
export function listTrackedSkillFiles(options: OpenClawStateDatabaseOptions = {}): string[] {
  const { database, kysely } = curatorDb(options);
  const files = new Set<string>();
  if (tableExists(database.db, "skill_usage_sessions")) {
    for (const row of executeSqliteQuerySync(
      database.db,
      kysely.selectFrom("skill_usage_sessions").select("skill_file").distinct(),
    ).rows) {
      files.add(row.skill_file);
    }
  }
  if (tableExists(database.db, "skill_usage")) {
    for (const row of executeSqliteQuerySync(
      database.db,
      kysely.selectFrom("skill_usage").select("skill_file").distinct(),
    ).rows) {
      files.add(row.skill_file);
    }
  }
  // 1119（加密分支合并对齐）：加密技能不进自进化候选——它的磁盘是 OCENC1
  // 密文，定向回溯读不到可分析正文（read wrapper 的虚拟供给只在主对话 read
  // 路径）。与工坊三道闸（加密分支 98de72b23）同一口径：usage 落库本身照常
  // （不算错误），只是进化链路枚举候选时跳过。
  return [...files].filter((skillFile) => !isEncryptedSkillFileSync(skillFile));
}

/**
 * 2026-11-20（单一链路）：历史扫描候选的 confirmed 门槛（算法口径「把上月的
 * 暴力计数换成新判定条件」）。反查哪些技能的 confirmed 会话数（族去重）达标，
 * 返回这些**过杆技能的 confirmed 会话标识集**（sessionId ∪ session_key 两种形态，
 * 候选侧两种键都比对）——只有过杆技能的证据会话才进审阅池。
 * 返回 null = 明细表缺失（老库），调用方按「无候选」处理。
 */
export function listConfirmedSessionIdsForScope(
  params: { config?: OpenClawConfig; agentId: string; env?: NodeJS.ProcessEnv },
): ReadonlySet<string> | null {
  const options = params.env ? { env: params.env } : {};
  const { database, kysely } = curatorDb(options);
  if (!tableExists(database.db, "skill_usage_sessions")) {
    return null;
  }
  // 1120：客户端隐藏技能（hiddenSkillKeys 下发）不进候选门槛——双保险之一
  // （writable 清单层已滤，这里 usage 反查侧再拦一次，防止 skill_file 直查绕过）。
  const hiddenSkillKeys = new Set(
    resolveSkillWorkshopConfig(params.config).hiddenSkillKeys,
  );
  // 第一步：找过杆技能（confirmed 会话数按族去重 ≥ 阈值）。
  const triggered = new Set<string>();
  const tracked = listTrackedSkillFiles(options);
  for (const skillFile of tracked) {
    if (hiddenSkillKeys.has(path.basename(path.dirname(skillFile)))) {
      continue;
    }
    const verdict = isSkillEvolutionTriggered({ skillFile }, options);
    if (verdict.triggered && verdict.basis === "confirmed") {
      triggered.add(canonicalizePath(path.resolve(skillFile)));
    }
  }
  if (triggered.size === 0) {
    return new Set();
  }
  // 第二步：过杆技能的 confirmed 会话 → 两种键形态的集合。
  const rows = executeSqliteQuerySync(
    database.db,
    kysely
      .selectFrom("skill_usage_sessions")
      .select(["skill_file", "session_id", "session_key"])
      .where("applied_status", "=", "confirmed"),
  ).rows;
  const sessionIds = new Set<string>();
  for (const row of rows) {
    if (!triggered.has(canonicalizePath(path.resolve(row.skill_file)))) {
      continue;
    }
    const sessionId = row.session_id?.trim();
    if (sessionId) sessionIds.add(sessionId);
    const sessionKey = row.session_key?.trim();
    if (sessionKey) sessionIds.add(sessionKey);
  }
  return sessionIds;
}

/** 定向回溯的触发门槛（算法 §4.1）：>= 3 个不同 confirmed 会话。 */
export const SKILL_CONFIRMED_SESSION_THRESHOLD = 3;

/**
 * 2026-11-17 技能自进化 S3（算法 §4.2 / C4）：按技能反查 confirmed 会话明细。
 *
 * ⚠️ 这是**独立反查**，刻意不走 `isSkillHistoryScanSessionEligible`：
 * - 历史扫描的 depth-1 放行是**池预算控制**（单批 60 席，子会话量大且新会挤占主会话）；
 * - 定向回溯的样本已按 skill 收窄（只可能几十条），**放行全部层级** —— 嵌套子会话
 *   的应用同样是真实应用证据（算法 §2「层级口径差异，有意为之」）。
 *
 * 返回按 `last_used_at_ms` **倒序**（最近的样本优先），最多 `limit` 条。
 * 主/子判定用 `session_key`（算法 C2）；老行该列为 NULL ⇒ 回退到 `session_id`。
 */
export type SkillConfirmedSession = {
  sessionId: string;
  /** 带层级结构的会话 key；老行为 NULL，调用方应回退用 sessionId。 */
  sessionKey: string | null;
  lastUsedAtMs: number;
  useCount: number | null;
  rootSessionId: string | null;
  evidence: string | null;
};

export function listSkillConfirmedSessions(
  params: { skillFile: string; limit?: number; sinceMs?: number },
  options: OpenClawStateDatabaseOptions = {},
): SkillConfirmedSession[] {
  const skillFile = canonicalizePath(path.resolve(params.skillFile));
  const { database, kysely } = curatorDb(options);
  if (!tableExists(database.db, "skill_usage_sessions")) {
    return [];
  }
  const limit = Math.max(1, Math.min(params.limit ?? 15, 50));
  const query = kysely
    .selectFrom("skill_usage_sessions")
    .select([
      "session_id",
      "session_key",
      "last_used_at_ms",
      "use_count",
      "root_session_id",
      "evidence",
    ])
    .where("skill_file", "=", skillFile)
    .where("applied_status", "=", "confirmed");
  const scoped =
    params.sinceMs === undefined ? query : query.where("last_used_at_ms", ">=", params.sinceMs);
  const rows = executeSqliteQuerySync(
    database.db,
    scoped.orderBy("last_used_at_ms", "desc").limit(limit),
  ).rows;
  return rows.map((row) => ({
    sessionId: row.session_id,
    sessionKey: row.session_key ?? null,
    lastUsedAtMs: row.last_used_at_ms,
    useCount: row.use_count ?? null,
    rootSessionId: row.root_session_id ?? null,
    evidence: row.evidence ?? null,
  }));
}


/**
 * 该技能是否达到自进化触发条件（1120 单一链路：唯一口径 = confirmed 会话数）。
 *
 * 冷启动兜底（算法文档 §4.1/B2 的 use_count 回退）已删——1120 算法拍板单一
 * 链路时未确认保留，且 read 口径与「真正应用」判定互相打架（读过≠应用，兜底
 * 会让从未被真正应用的技能触发）。触发只有一条路：≥3 个不同 confirmed 会话。
 * basis 字段为调用方兼容保留，恒为 "confirmed"。
 */
export function isSkillEvolutionTriggered(
  params: { skillFile: string },
  options: OpenClawStateDatabaseOptions = {},
): { triggered: boolean; basis: "confirmed"; value: number } {
  const skillFile = canonicalizePath(path.resolve(params.skillFile));
  const sessionCount = readSkillConfirmedSessionCount({ skillFile }, options);
  return {
    triggered: sessionCount >= SKILL_CONFIRMED_SESSION_THRESHOLD,
    basis: "confirmed",
    value: sessionCount,
  };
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
  //
  // 2026-11-17 技能自进化 S1：`session_id` 的兜底**保持原样**（已存在的字段复用，
  // 不改语义 —— 改它会丢掉只有 sessionId 的路径，现有 usage 追踪直接退化）。
  // 主子会话判定需要**带层级结构的 sessionKey**（`agent:main:subagent:...`），
  // 所以另存一列 `session_key`（算法 C2），只在有 sessionKey 时写入；老行为 NULL，
  // 读侧回退用 `session_id`。
  const sessionId = event.sessionId?.trim() || event.sessionKey?.trim() || undefined;
  const sessionKey = event.sessionKey?.trim() || null;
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
    // 明细：每次 skill.used 记一行 (skill_file, session_id)，同一会话重复读累加 use_count。
    // 历史扫描要按「时间窗内调用过的技能 → 会话」反查候选，而 skill_usage 的
    // session_count 只是个累计数字，反查不出是哪些会话。
    //
    // use_count（2026-10-31）：需求方新口径是「一个对话里把同一个技能调用累计到 10 次
    // 才触发扫描」，所以这一行必须自己记次数 —— 只推 last_used_at_ms 数不出次数。
    // 老行补列后是 NULL（见 LAZY_ADDITIVE_STATE_COLUMN_DEFINITIONS），NULL + 1 在 SQLite
    // 里还是 NULL，所以 upsert 分支用 CASE 把 NULL 兜成 1 再加。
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
            use_count: 1,
            // 2026-11-17 S1：主子会话判定用的层级 key（算法 C2）。老行为 NULL。
            session_key: sessionKey,
          })
          .onConflict((conflict) =>
            conflict.columns(["skill_file", "session_id"]).doUpdateSet((eb) => ({
              first_used_at_ms: eb.fn<number>("min", [
                eb.ref("first_used_at_ms"),
                eb.val(event.ts),
              ]),
              last_used_at_ms: eb.fn<number>("max", [eb.ref("last_used_at_ms"), eb.val(event.ts)]),
              use_count: eb
                .case()
                .when("use_count", "is", null)
                .then(1)
                .else(eb("use_count", "+", 1))
                .end(),
              agent_id: eb
                .case()
                .when("last_used_at_ms", "<=", event.ts)
                .then(event.agentId ?? null)
                .else(eb.ref("agent_id"))
                .end(),
              // 首次写入时可能拿不到 sessionKey（NULL），后续拿到就补上；已有值不覆盖。
              session_key: eb
                .case()
                .when("session_key", "is", null)
                .then(sessionKey)
                .else(eb.ref("session_key"))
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

/**
 * 2026-11-17 技能自进化 S1（算法 §3.2 回写 SQL）：applied 判定结论落库。
 *
 * 语义：
 * - `applied_status IS NULL` 守卫 = **单向翻转**，幂等 —— 同一条 (skill, session) 只
 *   能从未判定翻到 confirmed / read-only 一次，重复判定不会覆盖。
 * - 判定失败（模型超时 / 输出不可解析）时**不调用本函数**，行保持 pending，下次
 *   run 再判 —— 不做「猜一个 read-only」的乐观假设。
 *
 * 失败只 warn，不抛 —— 判定是观测性副作用，绝不能改变一个已经完成的 run 的结果。
 */
export function writeSkillUsageAppliedVerdicts(
  params: {
    verdicts: ReadonlyArray<{
      skillFile: string;
      sessionId: string;
      status: "confirmed" | "read-only";
      evidence: string;
      rootSessionId?: string | null;
    }>;
  },
  options: OpenClawStateDatabaseOptions = {},
): number {
  if (params.verdicts.length === 0) {
    return 0;
  }
  let written = 0;
  try {
    runOpenClawStateWriteTransaction(({ db }) => {
      // 老库上表可能还没建（懒建）；缺表就没有可回写的行。
      if (!tableExists(db, "skill_usage_sessions")) {
        return;
      }
      const kysely = getNodeSqliteKysely<CuratorDatabase>(db);
      for (const verdict of params.verdicts) {
        const skillFile = canonicalizePath(path.resolve(verdict.skillFile));
        const sessionId = verdict.sessionId.trim();
        if (!sessionId) {
          continue;
        }
        const result = executeSqliteQuerySync(
          db,
          kysely
            .updateTable("skill_usage_sessions")
            .set({
              applied_status: verdict.status,
              evidence: verdict.evidence,
              root_session_id: verdict.rootSessionId ?? null,
            })
            .where("skill_file", "=", skillFile)
            .where("session_id", "=", sessionId)
            // 单向翻转：只允许从「未判定」写一次。
            .where("applied_status", "is", null),
        );
        written += Number(result.numAffectedRows ?? 0);
      }
    }, options);
  } catch (error) {
    log.warn(`failed to write applied verdicts: ${String(error)}`);
    return 0;
  }
  return written;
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
      kysely.deleteFrom("skill_usage_sessions").where("skill_file", "in", canonicalFiles),
    );
  }, options);
}
