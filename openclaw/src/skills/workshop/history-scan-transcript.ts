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
 * 2026-10-31 调整：从 10 降到 5（同一对话满 5 轮即入扫描）。此前 2026-10-30 曾
 * 从 6 提到 10 并撤掉「用过技能就无条件放宽」的豁免（上游 v2026.8.1 就是纯阈值、
 * 无豁免）；纯阈值保留，数字放宽。
 *
 * ⚠️ 这是「准入门槛」的权威值：`history-scan.ts` 会把它写进扫描状态
 * （`admissionGate`），启动时发现状态里的值与当前代码不一致就丢游标全量重扫
 * （见 runSkillHistoryScanCore 头部注释）——所以**每次改这个数字，老用户会被
 * 自动补偿一次全量重扫**。改它之前想清楚这个代价。
 */
export const HISTORY_SCAN_MIN_MODEL_ITERATIONS = 5;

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
