import { resolveSessionStorePathCore } from "../../config/sessions/paths.js";
import {
  listSessionTranscriptInstances,
  type SessionTranscriptInstance,
} from "../../config/sessions/session-accessor.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { resolveSkillWorkshopConfig } from "./config.js";
import { readSkillUsageSessionWindow, type SkillUsageSessionWindow } from "./curator.js";
import {
  compareSkillHistoryScanCandidates,
  isSkillHistoryScanSessionEligible,
} from "./history-scan-candidate-rules.js";
import { HISTORY_SCAN_MIN_SKILL_USE_COUNT } from "./history-scan-prompt.js";
import type {
  SkillHistoryScanCursor,
  SkillHistoryScanDirection,
  SkillHistoryScanScope,
} from "./history-scan-state.js";

const log = createSubsystemLogger("skills/workshop/history-scan-candidates");

const MS_PER_DAY = 24 * 60 * 60_000;

export type SkillHistoryScanCandidate = {
  entry: SessionTranscriptInstance["entry"];
  instanceId: string;
  sessionKey: string;
  updatedAtMs: number;
};

/**
 * 2026-10-30 需求方口径：先按「选定的天数窗口内、被 ≥3 个会话调用过的技能」反查出
 * 那些会话，只扫它们。
 *
 * 返回 `undefined` 表示**无法反查**，调用方退回全量枚举：
 * - 明细表还不存在/还是空的（10-30 之前的调用没有明细，升级后第一枪是常态）
 * - 天数为 0（功能未开启，历史行为保持不变）
 *
 * 注意空集与 `undefined` 的区别：有明细但窗口内没有达标技能时返回**空集**，
 * 这是新口径下的正常零候选，不该退回全量。
 */
function resolveScopedSessionIds(params: SkillHistoryScanScope): ReadonlySet<string> | undefined {
  const intervalDays = resolveSkillWorkshopConfig(params.config).autonomous.historyScanIntervalDays;
  if (intervalDays < 1) {
    return undefined;
  }
  let window: SkillUsageSessionWindow;
  try {
    window = readSkillUsageSessionWindow(
      {
        minSessionCount: HISTORY_SCAN_MIN_SKILL_USE_COUNT,
        sinceMs: Date.now() - intervalDays * MS_PER_DAY,
      },
      params.env ? { env: params.env } : {},
    );
  } catch (error) {
    log.warn(`skill usage session window unavailable, falling back to full scan: ${String(error)}`);
    return undefined;
  }
  if (!window.hasDetail) {
    log.info(
      "skill usage session detail is empty; falling back to the full session scan until usage accrues.",
    );
    return undefined;
  }
  log.info(
    `history scan scoped to ${window.sessionIds.size} session(s) over ${intervalDays} day(s); ` +
      `${window.eligibleSkillKeys.size} skill(s) cleared the ${HISTORY_SCAN_MIN_SKILL_USE_COUNT}-session bar.`,
  );
  return window.sessionIds;
}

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

export function listHistoryScanCandidates(
  params: SkillHistoryScanScope,
): SkillHistoryScanCandidate[] {
  const storePath = resolveSessionStorePathCore(params.config.session?.store, {
    agentId: params.agentId,
    ...(params.env ? { env: params.env } : {}),
  });
  const scopedSessionIds = resolveScopedSessionIds(params);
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
    // 明细里存的可能是会话实例 id，也可能是 sessionKey —— 见 `recordSkillUsage` 的兜底。
    // 两者任一命中都算「这个会话调用过达标技能」。
    .filter(
      (candidate) =>
        scopedSessionIds === undefined ||
        scopedSessionIds.has(candidate.instanceId) ||
        scopedSessionIds.has(candidate.sessionKey),
    )
    .toSorted(compareSkillHistoryScanCandidates);
}
