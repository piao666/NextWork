/**
 * Shadow observer: the single entry point the adapter calls. Bounded queue,
 * fire-and-forget, setImmediate processing — never blocks the caller, never
 * throws, never writes back to the routing state.
 *
 * Non-blocking guarantee: enqueueShadow is a synchronous <10 operation
 * (array push, length check, possible drop). All M1 HTTP / ledger work
 * happens in a setImmediate callback the caller never awaits.
 */
import { createHash } from 'crypto';
import { appendFileSync, existsSync, mkdirSync } from 'fs';
import path from 'path';

import { callSystemOneSilent } from './shadowClient';
import { isShadowEnabled, getShadowLedgerDir } from './shadowConfig';
import { buildShadowStateAndQuestions } from './shadowInputBuilder';
import type { ShadowLedgerRecord, ShadowM1CallResult, ShadowRoutingSnapshot } from './types';

const MAX_QUEUE = 200;
const LEDGER_FILE = 'shadow-ledger.jsonl';

interface QueueItem {
  snapshot: ShadowRoutingSnapshot;
  enqueuedAtMs: number;
}

let queue: QueueItem[] = [];
let processing = false;

/** M1 aggregation threshold (0.5 = ≥50% score → recommended). */
const M1_THRESHOLD = 0.5;

function extractAnswers(
  result: ShadowM1CallResult,
  pluginKeyMap: Record<string, string>,
): {
  pluginAnswers: Record<string, number> | null;
  recommendedSet: string[] | null;
  skillChoice: string | null;
  skillValid: boolean | null;
} {
  if (result.status !== 'ok' || !result.answers) {
    return { pluginAnswers: null, recommendedSet: null, skillChoice: null, skillValid: null };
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

  let skillChoice: string | null = null;
  let skillValid: boolean | null = null;

  const skillAnswer = result.answers.skill_choice;
  if (skillAnswer) {
    if (skillAnswer.choice !== undefined) {
      skillChoice = typeof skillAnswer.choice === 'string' ? skillAnswer.choice : null;
      skillValid = skillAnswer.choice !== null && typeof skillAnswer.choice === 'string';
    } else if (typeof skillAnswer.score === 'number') {
      skillChoice = skillAnswer.choice ?? null;
      skillValid = skillAnswer.score > 0;
    }
  }

  return { pluginAnswers, recommendedSet: recommended.sort(), skillChoice, skillValid };
}

function writeLedger(record: ShadowLedgerRecord): void {
  try {
    const dir = getShadowLedgerDir();
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    appendFileSync(path.join(dir, LEDGER_FILE), JSON.stringify(record) + '\n', 'utf8');
  } catch (error) {
    // Ledger write failure is never the caller's problem. One-line warn only.
    console.warn('[LayaShadow] ledger write failed:', error instanceof Error ? error.message : String(error));
  }
}

function makeLedgerRecord(snapshot: ShadowRoutingSnapshot, result: ShadowM1CallResult, pluginKeyMap: Record<string, string>): ShadowLedgerRecord {
  const { pluginAnswers, recommendedSet, skillChoice, skillValid } = extractAnswers(result, pluginKeyMap);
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
      plugin_answers: pluginAnswers,
      recommended_set: recommendedSet,
      skill_choice: skillChoice,
      skill_valid: skillValid,
      latency_ms: result.latencyMs,
      model: result.model,
    },
    tags: snapshot.tags,
  };
}

async function processQueue(): Promise<void> {
  if (processing) return;
  processing = true;

  while (queue.length > 0) {
    const item = queue.shift()!;
    try {
      const inputs = buildShadowStateAndQuestions(item.snapshot);
      const result = await callSystemOneSilent({
        state: inputs.state,
        questions: inputs.questions,
      });
      const record = makeLedgerRecord(item.snapshot, result, inputs.pluginKeyMap);
      writeLedger(record);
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
  if (snapshot.tags.isPrewarmTurn) return;
  if (snapshot.tags.sessionIsScheduledTask) return;
  // First phase: only agent 'main' (normal cowork Auto), per Shadow Design §5.5.
  if (snapshot.agentId !== 'main') return;

  if (queue.length >= MAX_QUEUE) {
    queue.shift();
  }
  queue.push({ snapshot, enqueuedAtMs: Date.now() });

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
