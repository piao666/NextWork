import { readTranscriptStatsSync } from "../../config/sessions/session-accessor.js";
import { readSessionMessagesAsync } from "../../gateway/session-transcript-readers.js";
import type { SkillHistoryScanCandidate } from "./history-scan-candidates.js";
import type { SkillHistoryScanPromptSession } from "./history-scan-prompt.js";
import {
  formatSkillHistoryScanTranscript,
  isSkillHistoryScanLocalTranscriptSizeEligible,
  prepareSkillHistoryScanReviewMessages,
} from "./history-scan-transcript-content.js";

export type SkillHistoryScanBatchSession = SkillHistoryScanPromptSession & {
  updatedAtMs: number;
};

const HISTORY_SCAN_MAX_CANDIDATES = 60;
const HISTORY_SCAN_MAX_SESSIONS = 20;
export const HISTORY_SCAN_MAX_SESSION_CHARS = 16_000;
export const HISTORY_SCAN_SESSION_OVERHEAD_CHARS = 256;
/**
 * 一个会话至少要有这么多轮模型迭代，才值得进历史扫描。
 *
 * 2026-10-30 定案：从 6 提到 10，并撤掉「用过技能就无条件放宽」的豁免
 * （上游 v2026.8.1 就是纯阈值、无豁免）。豁免会让任何一个 `read SKILL.md` 的
 * 短会话都进审阅，等于把门槛架空了；而「哪个技能值得改」本来就该由审阅官
 * 看完全部证据后自己判断，不该在这里按调用次数预先筛。
 */
const HISTORY_SCAN_MIN_MODEL_ITERATIONS = 10;

export async function readHistoryScanSession(params: {
  agentId: string;
  candidate: SkillHistoryScanCandidate;
  heartbeatPrompt: string;
  maxTranscriptChars: number;
  storePath: string;
}): Promise<SkillHistoryScanPromptSession | undefined> {
  const transcriptScope = {
    agentId: params.agentId,
    sessionId: params.candidate.entry.sessionId,
    sessionKey: params.candidate.sessionKey,
    sessionEntry: params.candidate.entry,
    storePath: params.storePath,
  };
  // Legacy rows may predate explicit hook provenance. Inspect every local turn
  // before choosing a bounded provider-facing window so old hook payloads can
  // never age out of the exclusion check.
  if (
    !isSkillHistoryScanLocalTranscriptSizeEligible(
      readTranscriptStatsSync(transcriptScope).sizeBytes,
    )
  ) {
    return undefined;
  }
  const allMessages = await readSessionMessagesAsync(transcriptScope, {
    mode: "full",
    reason: "Skill Workshop legacy hook provenance check",
  });
  const review = prepareSkillHistoryScanReviewMessages(allMessages, params.heartbeatPrompt);
  if (!review) {
    return undefined;
  }
  // 纯阈值判定。此前还有一条「只要会话里读过 SKILL.md 就无条件放行」的豁免，
  // 2026-10-30 撤掉：短会话进审阅拿不到有效证据，反而挤占每轮 20 个会话的预算。
  if (review.modelIterations < HISTORY_SCAN_MIN_MODEL_ITERATIONS) {
    return undefined;
  }
  const transcript = formatSkillHistoryScanTranscript(review.messages, params.maxTranscriptChars);
  if (!transcript.trim()) {
    return undefined;
  }
  return {
    instanceId: params.candidate.instanceId,
    sessionKey: params.candidate.sessionKey,
    updatedAt: new Date(params.candidate.updatedAtMs).toISOString(),
    modelIterations: review.modelIterations,
    transcript,
  };
}

export async function collectSkillHistoryScanBatch(params: {
  candidates: readonly SkillHistoryScanCandidate[];
  isSessionActive?: (candidate: SkillHistoryScanCandidate) => boolean;
  maxTranscriptChars: number;
  readSession: (
    candidate: SkillHistoryScanCandidate,
  ) => Promise<SkillHistoryScanPromptSession | undefined>;
}): Promise<{
  blockedByActive: boolean;
  considered: SkillHistoryScanCandidate[];
  sessions: SkillHistoryScanBatchSession[];
}> {
  const considered: SkillHistoryScanCandidate[] = [];
  const sessions: SkillHistoryScanBatchSession[] = [];
  const maxTranscriptChars = params.maxTranscriptChars;
  let blockedByActive = false;
  let transcriptChars = 0;
  for (const candidate of params.candidates.slice(0, HISTORY_SCAN_MAX_CANDIDATES)) {
    if (params.isSessionActive?.(candidate)) {
      blockedByActive = true;
      break;
    }
    const session = await params.readSession(candidate);
    // An active run can claim the session while its transcript is being read.
    // Stop before advancing the cursor so a later scan sees a stable snapshot.
    if (params.isSessionActive?.(candidate)) {
      blockedByActive = true;
      break;
    }
    if (
      session &&
      sessions.length > 0 &&
      transcriptChars + session.transcript.length + HISTORY_SCAN_SESSION_OVERHEAD_CHARS >
        maxTranscriptChars
    ) {
      break;
    }
    considered.push(candidate);
    if (!session) {
      continue;
    }
    const updatedAtMs = Date.parse(session.updatedAt);
    // Pending cursors must identify every reviewed session for exact replay.
    // Drop malformed sessions before they become canonical batch members.
    if (!Number.isFinite(updatedAtMs)) {
      continue;
    }
    sessions.push({ ...session, updatedAtMs });
    transcriptChars += session.transcript.length + HISTORY_SCAN_SESSION_OVERHEAD_CHARS;
    if (sessions.length >= HISTORY_SCAN_MAX_SESSIONS) {
      break;
    }
  }
  return { blockedByActive, considered, sessions };
}
