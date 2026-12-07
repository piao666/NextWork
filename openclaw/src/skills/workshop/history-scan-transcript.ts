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
  // 2026-11-30 线上事故：这里原来是「遇到进行中的会话直接 break」。候选按时间倒序，
  // 最新（往往正在跑）的排第一 ⇒ 一个在跑的会话把排在它后面所有**已结束、本可审阅**
  // 的会话全部挡住，整批取到 0 个（Intel Mac 测试机实测：xlsx 已 confirmed 3 族过杆，
  // 拨开关时其中一个会话在跑 ⇒ 142ms 空转；算法口径「≥3 个 confirmed 会话即触发」
  // 被这一道实现细节架空）。
  //
  // 改为「跳过进行中的，继续往后取」。两条原设计的保证一条不动：
  // ① 被跳过的会话**不进 `considered`** ⇒ 游标不越过它，下一轮仍在候选范围内；
  // ② `blockedByActive` 照旧如实上报 ⇒ `resolveSkillHistoryScanWindowExhausted`
  //    判「窗口没扫完」，窗口起点粘住不清空（见 history-scan-candidates.ts）。
  // 代价只是这个会话晚一轮被审（等它结束），不再连累后面已结束的会话。
  for (const candidate of params.candidates.slice(0, HISTORY_SCAN_MAX_CANDIDATES)) {
    if (params.isSessionActive?.(candidate)) {
      blockedByActive = true;
      continue;
    }
    const session = await params.readSession(candidate);
    // An active run can claim the session while its transcript is being read.
    // Stop before advancing the cursor so a later scan sees a stable snapshot.
    if (params.isSessionActive?.(candidate)) {
      blockedByActive = true;
      continue;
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
