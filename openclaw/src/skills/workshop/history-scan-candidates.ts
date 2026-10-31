import { resolveSessionStorePathCore } from "../../config/sessions/paths.js";
import {
  listSessionTranscriptInstances,
  type SessionTranscriptInstance,
} from "../../config/sessions/session-accessor.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import { resolveSkillWorkshopConfig } from "./config.js";
import {
  compareSkillHistoryScanCandidates,
  isSkillHistoryScanSessionEligible,
} from "./history-scan-candidate-rules.js";
import type {
  SkillHistoryScanCursor,
  SkillHistoryScanDirection,
  SkillHistoryScanScope,
} from "./history-scan-state.js";

const MS_PER_DAY = 24 * 60 * 60_000;

/**
 * 窗口起点回退的重叠余量。
 *
 * 候选集在扫描**开始**时枚举，而 `lastScanAt` 记的是枚举之后那一刻。枚举到落盘之间
 * 新发生的技能调用，既不在本批候选里、又落在下次窗口起点之前 —— 不回退就会永久漏掉。
 * 回退 1 小时的代价只是少量会话被重复评一遍（有游标与提案去重兜底，不会重复出提案）。
 */
const HISTORY_SCAN_WINDOW_OVERLAP_MS = 60 * 60_000;

/**
 * 计算本次扫描的窗口起点（历史上用于 `skill_usage_sessions.last_used_at_ms >= 起点` 的收窄）。
 *
 * ⚠️ **2026-10-31 现状：算出来但已不再收窄任何东西。** 需求方定案「只把按技能反查会话
 * 这一步（`resolveScopedSessionIds`）删掉，周期 + 时间窗口都保留」，所以这条起点的
 * 计算链、`windowStartAt` 的粘住机制、状态字段全部原样保留，但**没有任何会话过滤再读它**。
 * 「上次扫描 → 本次扫描」这个语义实际由上游的游标（`newestCursor` + `direction: "newer"`）
 * 承担：只取比上次评过的最新会话更新的那些。起点今天只写进状态、供日后要接回时用，
 * 别误以为它在筛会话。
 *
 * 口径沿革（两次确认，留档）：窗口是「**上次真正扫描的那一刻 → 现在**」，与周期天数无关。
 * 周期设 3 天、实际 10 天没扫 ⇒ 这一枪要补上整整 10 天。三个「不是」：
 * - 不是 `now - 3 天`（只回看一个周期，中间 7 天永久漏扫）；
 * - 不是 `now - 7 天`（这 7 天是「10 减 3」算出来的，不是从上次扫描推的）；
 * - 不是「把全部历史会话过一遍」（没有 `lastScanAt` 时才回退有限窗口）。
 *
 * - `intervalDays <= 0`（功能未开启）⇒ 返回 `undefined`。
 *   注意是 `<= 0` 而不是 `< 1`：客户端的 3/5/10 分钟调试档位就是 0.002~0.007 天，
 *   用 `< 1` 会把分钟档一并当成「未开启」，窗口直接失效。
 * - `lastScanAt` 存在 ⇒ 以它为起点，**不按周期截断**（这是常态，也是补扫的来源）。
 * - 没有 `lastScanAt`（首次扫描 / 状态被清 / 删除重建）⇒ 兜底 `now - intervalDays 天`，
 *   沿用改造前的行为，避免升级后第一枪把全部历史会话过一遍。
 *
 * 注意窗口没扫完时不能真的把起点前移：单批只有 20 个会话的预算，`lastScanAt` 虽然
 * 每批都刷成「现在」，但没扫完的那一刻会把本批起点写进 `windowStartAt` 粘住
 * （见 `history-scan.ts` 的 `toStoredState`），下一批的起点优先取它。扫完才清空，
 * 那之后的窗口才从新的 `lastScanAt` 起算。
 */
export function resolveHistoryScanWindowStartMs(params: {
  config: OpenClawConfig;
  lastScanAt?: string;
  /**
   * 上一批没扫完时留在状态里（`windowStartAt`）的同一起点。有值就原样沿用，
   * **不再做叠加计算** —— 它已经含过重叠余量，再减一次会让起点每批往后滑一小时。
   */
  stickyWindowStartMs?: number;
}): number | undefined {
  const intervalDays = resolveSkillWorkshopConfig(params.config).autonomous.historyScanIntervalDays;
  if (intervalDays <= 0) {
    return undefined;
  }
  if (params.stickyWindowStartMs !== undefined && Number.isFinite(params.stickyWindowStartMs)) {
    return params.stickyWindowStartMs;
  }
  const parsed = params.lastScanAt ? Date.parse(params.lastScanAt) : Number.NaN;
  const baseMs = Number.isFinite(parsed)
    ? parsed
    : Date.now() - intervalDays * MS_PER_DAY;
  return baseMs - HISTORY_SCAN_WINDOW_OVERLAP_MS;
}

/**
 * 本批是否把窗口内的候选全部「考虑」过（进过 `considered`，不管转录本读没读成）。
 *
 * 三种会「没走完」的情形都让它为 `false`：撞到活跃会话提前 break
 * （`blockedByActive`）、候选数超过单批 60 上限、`transcriptChars` 预算用完中断 ——
 * 三者都让 `considered` 短于 `eligible`。没走完就不能推进窗口起点，否则剩下的候选
 * 掉到区间外，且起点单调前移、补不回来。
 *
 * 抽成纯函数是为了可测：`runSkillHistoryScanCore` 里的活跃会话来自
 * `isEmbeddedAgentRunActive`，集成测无法注入。
 */
export function resolveSkillHistoryScanWindowExhausted(params: {
  blockedByActive: boolean;
  consideredCount: number;
  eligibleCount: number;
}): boolean {
  return !params.blockedByActive && params.consideredCount >= params.eligibleCount;
}

/**
 * 该写进状态里的粘住窗口起点。
 *
 * 只有「本窗口还没走完」时才留：扫完的批次根本不写出这段，下次自然取新的
 * `lastScanAt` 作起点 —— `windowStartAt` 有值本身就等于「本窗口没扫完」。
 */
export function resolveHistoryScanStickyWindowStartAt(params: {
  windowStartMs?: number;
  windowExhausted: boolean;
}): { windowStartAt?: string } {
  return params.windowStartMs !== undefined && !params.windowExhausted
    ? { windowStartAt: new Date(params.windowStartMs).toISOString() }
    : {};
}

export type SkillHistoryScanCandidate = {
  entry: SessionTranscriptInstance["entry"];
  instanceId: string;
  sessionKey: string;
  updatedAtMs: number;
};

export function candidateOlderThanCursor(
  candidate: SkillHistoryScanCandidate,
  cursor: SkillHistoryScanCursor,
): boolean {
  return compareSkillHistoryScanCandidates(candidate, cursor) > 0;
}

function candidateNewerThanCursor(
  candidate: SkillHistoryScanCandidate,
  cursor: SkillHistoryScanCursor,
): boolean {
  return compareSkillHistoryScanCandidates(candidate, cursor) < 0;
}

export function selectSkillHistoryScanCandidates(params: {
  candidates: readonly SkillHistoryScanCandidate[];
  direction: SkillHistoryScanDirection;
  oldestCursor?: SkillHistoryScanCursor;
  newestCursor?: SkillHistoryScanCursor;
}): SkillHistoryScanCandidate[] {
  if (params.direction === "newer") {
    return params.newestCursor
      ? params.candidates
          .filter((candidate) => candidateNewerThanCursor(candidate, params.newestCursor!))
          .toReversed()
      : [...params.candidates].toReversed();
  }
  return params.oldestCursor
    ? params.candidates.filter((candidate) =>
        candidateOlderThanCursor(candidate, params.oldestCursor!),
      )
    : [...params.candidates];
}

/**
 * 枚举本批候选会话：全量过 `isSkillHistoryScanSessionEligible` 后按 `updatedAtMs` 降序。
 *
 * 2026-10-31 需求方口径：「只把按技能反查会话这一步删掉」，即此前的
 * `resolveScopedSessionIds`（按「同一技能在同一会话内调用 ≥N 次」反查出会话白名单、
 * 只扫白名单内那些）**整段撤销**。现在候选范围只由会话准入规则（`history-scan-candidate-rules.ts`
 * 的 `isSkillHistoryScanSessionEligible`）与调用方的游标决定，与技能调用次数无关。
 *
 * `options.sinceMs` 保留签名但**本模块不再消费**：窗口起点仍由调用方
 * （`history-scan.ts` 的 `resolveHistoryScanWindowStartMs`）算好并作为 `windowStartAt`
 * 粘在状态里，只是不再用来过滤会话。保留形参是为了让窗口口径随时可接回，
 * 也让 `history-scan.resume.test.ts` 的「恢复批沿用同一起点」断言继续成立。
 */
export function listHistoryScanCandidates(
  params: SkillHistoryScanScope,
  _options: { sinceMs?: number } = {},
): SkillHistoryScanCandidate[] {
  const storePath = resolveSessionStorePathCore(params.config.session?.store, {
    agentId: params.agentId,
    ...(params.env ? { env: params.env } : {}),
  });
  return listSessionTranscriptInstances({
    agentId: params.agentId,
    storePath,
    readConsistency: "latest",
    hydrateSkillPromptRefs: false,
    ...(params.env ? { env: params.env } : {}),
  })
    .filter(isSkillHistoryScanSessionEligible)
    .map(({ entry, sessionId, sessionKey, updatedAtMs }) => ({
      entry,
      instanceId: sessionId,
      sessionKey,
      updatedAtMs,
    }))
    .toSorted(compareSkillHistoryScanCandidates);
}
