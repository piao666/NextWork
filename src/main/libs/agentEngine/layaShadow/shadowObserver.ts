/**
 * Shadow observer: the single entry point the adapter calls. Bounded queue,
 * fire-and-forget, setImmediate processing — never blocks the caller, never
 * throws, never writes back to the routing state.
 *
 * B1 minimal closed loop (P2, 2026-11-02):
 *   - strict choice validation (choice must be one of the round's criteria or none);
 *   - independent necessity verdict (`task_skill_worthy`, works with empty shortlist);
 *   - runtime counters (enqueue/dropped/skipped/ledger-write errors/M1 calls);
 *   - when Native trace is enabled, emits a `native.turn.laya` line joined by run_id.
 */
import { createHash } from 'crypto';
import { appendFileSync, existsSync, mkdirSync } from 'fs';
import path from 'path';

import { appendNativeTraceLine, getNativeTraceBatch, isNativeTraceEnabled } from '../layaNativeTrace';
import { sha256Short } from '../skillRouteDiagnostics';
import { callSystemOneSilent } from './shadowClient';
import { getShadowLedgerDir, isShadowEnabled } from './shadowConfig';
import { buildShadowStateAndQuestions } from './shadowInputBuilder';
import type {
  ShadowChoiceStatus,
  ShadowInputs,
  ShadowLedgerRecord,
  ShadowM1CallResult,
  ShadowNecessityVerdict,
  ShadowRoutingSnapshot,
  ShadowStats,
} from './types';

const MAX_QUEUE = 200;
const LEDGER_FILE = 'shadow-ledger.jsonl';

interface QueueItem {
  snapshot: ShadowRoutingSnapshot;
  enqueuedAtMs: number;
}

let queue: QueueItem[] = [];
let processing = false;

const stats: ShadowStats = {
  enqueueCount: 0,
  droppedCount: 0,
  skippedCount: 0,
  ledgerWriteErrorCount: 0,
  m1CallCount: 0,
  traceWriteErrorCount: 0,
};

/** M1 aggregation threshold (0.5 = ≥50% score → recommended). */
const M1_THRESHOLD = 0.5;

export function getShadowStats(): ShadowStats {
  return { ...stats };
}

export function resetShadowStatsForTest(): void {
  stats.enqueueCount = 0;
  stats.droppedCount = 0;
  stats.skippedCount = 0;
  stats.ledgerWriteErrorCount = 0;
  stats.m1CallCount = 0;
  stats.traceWriteErrorCount = 0;
}

function extractAnswers(
  result: ShadowM1CallResult,
  pluginKeyMap: Record<string, string>,
  shortlistIds: readonly string[] | undefined,
): {
  pluginAnswers: Record<string, number> | null;
  recommendedSet: string[] | null;
  skillChoice: string | null;
  skillValid: boolean | null;
  choiceStatus: ShadowChoiceStatus;
  skillNeeded: ShadowNecessityVerdict;
  skillNeededScore: number | null;
} {
  if (result.status !== 'ok' || !result.answers) {
    return {
      pluginAnswers: null,
      recommendedSet: null,
      skillChoice: null,
      skillValid: null,
      choiceStatus: 'not_asked',
      skillNeeded: 'unknown',
      skillNeededScore: null,
    };
  }

  const pluginAnswers: Record<string, number> = {};
  const recommended: string[] = [];
  for (const [key, pluginId] of Object.entries(pluginKeyMap)) {
    const answer = result.answers[key];
    if (!answer) continue;
    const score = answer.noul ?? answer.score;
    const numerical = typeof score === 'number' && Number.isFinite(score) ? score : null;
    if (numerical !== null) {
      pluginAnswers[pluginId] = numerical;
      if (numerical >= M1_THRESHOLD) recommended.push(pluginId);
    }
  }

  // 必要性：noul 分值，阈值 0.5；缺失记 unknown（不猜）。
  const needAnswer = result.answers.task_skill_worthy;
  const needScoreRaw = needAnswer ? (needAnswer.noul ?? needAnswer.score) : undefined;
  const skillNeededScore = typeof needScoreRaw === 'number' && Number.isFinite(needScoreRaw)
    ? needScoreRaw
    : null;
  const skillNeeded: ShadowNecessityVerdict = skillNeededScore === null
    ? 'unknown'
    : (skillNeededScore >= M1_THRESHOLD ? 'yes' : 'no');

  // 强校验：只有本轮 criterion（含 none）里的 choice 才算合法。
  const asked = Boolean(shortlistIds && shortlistIds.length > 0);
  const criteria = new Set<string>([...(shortlistIds ?? []), 'none']);
  const skillAnswer = result.answers.skill_choice;
  let skillChoice: string | null = null;
  let skillValid: boolean | null = null;
  let choiceStatus: ShadowChoiceStatus = asked ? 'invalid' : 'not_asked';

  if (asked && skillAnswer) {
    if (typeof skillAnswer.choice === 'string') {
      skillChoice = skillAnswer.choice;
      if (criteria.has(skillAnswer.choice)) {
        skillValid = true;
        choiceStatus = skillAnswer.choice === 'none' ? 'none' : 'valid_skill';
      } else {
        skillValid = false;
        choiceStatus = 'invalid';
      }
    } else if (skillAnswer.choice === null) {
      skillChoice = null;
      skillValid = true;
      choiceStatus = 'none';
    } else if (typeof skillAnswer.score === 'number') {
      // score 形态无法证明 ID 属于 criteria → 按非法处理（不再"弱校验放过"）。
      skillValid = false;
      choiceStatus = 'invalid';
    } else {
      skillValid = false;
      choiceStatus = 'invalid';
    }
  }

  return {
    pluginAnswers,
    recommendedSet: recommended.sort(),
    skillChoice,
    skillValid,
    choiceStatus,
    skillNeeded,
    skillNeededScore,
  };
}

function writeLedger(record: ShadowLedgerRecord): void {
  try {
    const dir = getShadowLedgerDir();
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    appendFileSync(path.join(dir, LEDGER_FILE), JSON.stringify(record) + '\n', 'utf8');
  } catch (error) {
    stats.ledgerWriteErrorCount += 1;
    // Ledger write failure is never the caller's problem. One-line warn only.
    console.warn('[LayaShadow] ledger write failed:', error instanceof Error ? error.message : String(error));
  }
}

function makeLedgerRecord(
  snapshot: ShadowRoutingSnapshot,
  result: ShadowM1CallResult,
  inputs: ShadowInputs,
): ShadowLedgerRecord {
  const extracted = extractAnswers(result, inputs.pluginKeyMap, snapshot.skillRouteShortlistIds);
  const digest = createHash('sha256')
    .update(`${snapshot.runId}:${snapshot.taskText.slice(0, 100)}`)
    .digest('hex')
    .slice(0, 12);

  return {
    at: new Date().toISOString(),
    run_id: snapshot.runId,
    session_key: snapshot.sessionKey,
    agent_id: snapshot.agentId,
    snapshot_digest: digest,
    native: {
      classify_plugin_ids: [...(snapshot.classifyPluginIds ?? [])],
      turn_skill_ids: [...(snapshot.turnSkillIds ?? [])],
      skill_shortlist_ids: [...(snapshot.skillRouteShortlistIds ?? [])],
    },
    m1: {
      status: result.status,
      error_class: result.errorClass,
      http_status: result.httpStatus,
      plugin_answers: extracted.pluginAnswers,
      recommended_set: extracted.recommendedSet,
      skill_choice: extracted.skillChoice,
      skill_valid: extracted.skillValid,
      skill_choice_status: extracted.choiceStatus,
      skill_needed: extracted.skillNeeded,
      skill_needed_score: extracted.skillNeededScore,
      latency_ms: result.latencyMs,
      model: result.model,
      request_bytes: result.requestBytes ?? null,
    },
    egress: inputs.egress,
    tags: snapshot.tags,
  };
}

/** B1 trace 闭环：把本轮 Shadow 结果作为独立事件落 Native trace（按 run_id 关联）。 */
function emitLayaTrace(record: ShadowLedgerRecord): void {
  if (!isNativeTraceEnabled()) return;
  const ok = appendNativeTraceLine({
    schema: 'nextwork-laya-skill-trace-v1',
    event: 'native.turn.laya',
    at: record.at,
    test_batch_id: getNativeTraceBatch(),
    native_run_id: record.run_id,
    session_key_hash: sha256Short(record.session_key),
    agent_id: record.agent_id,
    native: record.native,
    m1: {
      status: record.m1.status,
      error_class: record.m1.error_class,
      http_status: record.m1.http_status,
      skill_choice: record.m1.skill_choice,
      skill_valid: record.m1.skill_valid,
      skill_choice_status: record.m1.skill_choice_status,
      skill_needed: record.m1.skill_needed,
      skill_needed_score: record.m1.skill_needed_score,
      latency_ms: record.m1.latency_ms,
      model: record.m1.model,
    },
    egress: record.egress,
    shadow_stats: { ...stats },
    trace_completeness: { gateway_ack: 'not_observed', mode: 'app', shadow: 'joined-by-run_id' },
  });
  if (!ok) stats.traceWriteErrorCount += 1;
}

async function processQueue(): Promise<void> {
  if (processing) return;
  processing = true;

  while (queue.length > 0) {
    const item = queue.shift()!;
    try {
      const inputs = buildShadowStateAndQuestions(item.snapshot);
      stats.m1CallCount += 1;
      const result = await callSystemOneSilent({
        state: inputs.state,
        questions: inputs.questions,
      });
      const record = makeLedgerRecord(item.snapshot, result, inputs);
      writeLedger(record);
      emitLayaTrace(record);
    } catch (error) {
      // Processing errors are never the caller's problem. One-line warn.
      console.warn('[LayaShadow] processing error:', error instanceof Error ? error.message : String(error));
    }
  }

  processing = false;
}

/**
 * The ONLY function the adapter imports and calls. Non-await, synchronous,
 * <10 operations on the caller's thread. All processing (M1 HTTP + ledger)
 * happens via setImmediate.
 */
export function enqueueShadowSnapshot(snapshot: ShadowRoutingSnapshot): void {
  if (!isShadowEnabled()) return;
  if (snapshot.tags.isPrewarmTurn) { stats.skippedCount += 1; return; }
  if (snapshot.tags.sessionIsScheduledTask) { stats.skippedCount += 1; return; }
  // First phase: only agent 'main' (normal cowork Auto), per Shadow Design §5.5.
  if (snapshot.agentId !== 'main') { stats.skippedCount += 1; return; }

  if (queue.length >= MAX_QUEUE) {
    queue.shift();
    stats.droppedCount += 1;
  }
  queue.push({ snapshot, enqueuedAtMs: Date.now() });
  stats.enqueueCount += 1;

  // setImmediate: the caller loop is never blocked, the microtask queue is
  // not starved, and the first processing round happens after the current
  // event loop tick — well after chat.send has been dispatched.
  setImmediate(() => {
    void processQueue();
  });
}

/** Test-use only: drains the queue and returns ledger-ready items. */
export function resetShadowQueueForTest(): void {
  queue = [];
  processing = false;
}

/** Test-use only: exposes queue depth for assertions. */
export function getShadowQueueDepthForTest(): number {
  return queue.length;
}
