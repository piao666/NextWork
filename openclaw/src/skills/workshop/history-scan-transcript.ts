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
 * 2026-11-24 用户拍板：删除「会话深度门槛」（原 `HISTORY_SCAN_MIN_MODEL_ITERATIONS = 5`，
 * 整段会话累计 assistant 消息 <5 条即丢弃）。短对话现在照常进审阅池——判定
 * confirmed（真应用）与候选池匹配（过杆技能）已经筛掉了绝大多数无证据会话，
 * 深度门槛是第三道冗余闸，用户感知为「对话开了审阅却不涨」的困惑源
 * （1124 远程实测：3 族 confirmed 齐但因对话太短被拦，「已审阅」不动）。
 *
 * 随门槛一起删除的配套机制（原注释链：10-26 引入=6 → 10-30 对齐实时审阅=10
 * → 10-31 降回 5）：`history-scan.ts` 里基于 `admissionGate` 的「门槛变更丢游标
 * 全量重扫」补偿逻辑。门槛已不存在，无值可对，机制整段移除；老状态里残留的
 * `admissionGate` 字段成为死数据，读侧剥离时继续静默丢弃（见
 * history-scan-state.ts 的公开投影解构），不触发任何重扫。
 */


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
  // 2026-11-24 用户拍板：删除深度门槛（原 modelIterations < 5 即丢弃）。
  // 此前还有一条「只要会话里读过 SKILL.md 就无条件放行」的豁免（10-30 撤）；
  // 现在门槛本身删除，短会话照常进审阅，交给审阅官自己判断有没有可学的。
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
