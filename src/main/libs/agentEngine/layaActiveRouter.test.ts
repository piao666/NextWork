import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test, vi } from 'vitest';

import {
  buildLayaActivePayload,
  callLayaActiveDecision,
  isLayaActiveArm,
  parseLayaActiveDecision,
  readLayaActiveCallConfig,
  selectActiveSkillAfterShortlist,
} from './layaActiveRouter';
import { setNativeTraceDir } from './layaNativeTrace';

const CANDIDATES = [
  { id: 'office-docx', description: 'Word 文档处理' },
  { id: 'office-xlsx', description: 'Excel 工作簿处理' },
];

const ENV_ACTIVE = {
  NEXTWORK_LAYA_ACTIVE_ENABLED: '1',
  NEXTWORK_LAYA_ACTIVE_MODE: 'active',
  NEXTWORK_LAYA_ACTIVE_CONTROL_PERCENT: '0',
  NEXTWORK_LAYA_ACTIVE_ENDPOINT: 'https://laya.test/v1/systemone',
  NEXTWORK_LAYA_ACTIVE_MODEL: 'xjyh-jev-1.1',
  NEXTWORK_LAYA_ACTIVE_API_KEY: 'sk-test-key',
} as const;

/** 会话 key 选一个 armBucket=0 的，落在 active 臂（controlPercent=0 时必不进对照）。 */
const SESSION_INPUT = {
  sessionId: 'active-arm-session',
  candidateIds: CANDIDATES.map((c) => c.id),
  taskText: '把 Q3.xlsx 的销售数据汇总成一次要的 Word 报告',
};

const fetchOkWith = (body: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })) as unknown as typeof fetch;

const realResponse = (choice: string) => ({
  model: 'xjyh-jev-1.1',
  answers: {
    skill_choice: {
      type: 'choice',
      choice,
      confidence: 0.55,
      none_probability: 0.08,
      probabilities: { 'office-docx': 0.6, 'office-xlsx': 0.2, none: 0.2 },
    },
  },
  usage: { input_tokens: 290, output_tokens: 0 },
  latency_ms: 20.1,
});

describe('buildLayaActivePayload', () => {
  test('criteria contains every candidate plus none', () => {
    const payload = buildLayaActivePayload({
      model: 'xjyh-jev-1.1',
      taskText: 'task',
      candidates: CANDIDATES,
    });
    expect(payload.state).toBe('task');
    expect(payload.questions).toEqual({
      skill_choice: {
        type: 'choice',
        instructions: '仅从以下候选 Skill 中选择最适合本任务的；均不适用选 none。',
        criteria: {
          'office-docx': 'Word 文档处理',
          'office-xlsx': 'Excel 工作簿处理',
          none: '没有匹配技能',
        },
      },
    });
  });
});

describe('parseLayaActiveDecision (strict parser, 2026-11-09 systemone contract)', () => {
  test('valid skill within candidates passes through observation fields', () => {
    const parsed = parseLayaActiveDecision(realResponse('office-docx'), CANDIDATES.map((c) => c.id));
    expect(parsed.status).toBe('valid_skill');
    expect(parsed.skillId).toBe('office-docx');
    expect(parsed.confidence).toBe(0.55);
    expect(parsed.noneProbability).toBe(0.08);
    expect(parsed.inputTokens).toBe(290);
    expect(parsed.modelLatencyMs).toBe(20.1);
  });

  test('explicit none maps to valid_none with null skill', () => {
    const parsed = parseLayaActiveDecision(realResponse('none'), CANDIDATES.map((c) => c.id));
    expect(parsed.status).toBe('valid_none');
    expect(parsed.skillId).toBeNull();
  });

  test('an out-of-criteria choice is invalid (must fall back, never auto-pass)', () => {
    const parsed = parseLayaActiveDecision(realResponse('office-pptx'), CANDIDATES.map((c) => c.id));
    expect(parsed.status).toBe('invalid');
    expect(parsed.skillId).toBeNull();
  });

  test('missing / typed / blank answers are all invalid', () => {
    const ids = CANDIDATES.map((c) => c.id);
    expect(parseLayaActiveDecision(null, ids).status).toBe('invalid');
    expect(parseLayaActiveDecision({}, ids).status).toBe('invalid');
    expect(parseLayaActiveDecision({ answers: {} }, ids).status).toBe('invalid');
    expect(parseLayaActiveDecision({ answers: { skill_choice: { choice: 42 } } }, ids).status).toBe('invalid');
    expect(parseLayaActiveDecision({ answers: { skill_choice: { choice: '  ' } } }, ids).status).toBe('invalid');
    expect(parseLayaActiveDecision({ answers: { skill_choice: {} } }, ids).status).toBe('invalid');
  });
});

describe('readLayaActiveCallConfig', () => {
  test('any missing required field means not_ready (no default endpoint)', () => {
    expect(readLayaActiveCallConfig({}).endpoint).toBeNull();
    const withEndpoint = readLayaActiveCallConfig({ NEXTWORK_LAYA_ACTIVE_ENDPOINT: 'https://x/v1/systemone' });
    expect(withEndpoint.model).toBeNull();
    expect(withEndpoint.apiKey).toBeNull();
  });
});

describe('callLayaActiveDecision', () => {
  test('not_ready short-circuits without any network call', async () => {
    const fetchImpl = vi.fn();
    const decision = await callLayaActiveDecision({
      taskText: 'task',
      candidates: CANDIDATES,
      config: readLayaActiveCallConfig({}),
      timeoutMs: 900,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(decision.status).toBe('not_ready');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test('http error status mapped to http_error', async () => {
    const fetchImpl = vi.fn(async () => new Response('{"detail":"boom"}', { status: 503 })) as unknown as typeof fetch;
    const decision = await callLayaActiveDecision({
      taskText: 'task',
      candidates: CANDIDATES,
      config: readLayaActiveCallConfig(ENV_ACTIVE),
      timeoutMs: 900,
      fetchImpl,
    });
    expect(decision.status).toBe('http_error');
    expect(decision.errorDetail).toBe('http 503');
  });

  test('timeouts map to timeout status', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new DOMException('Aborted', 'TimeoutError');
    }) as unknown as typeof fetch;
    const decision = await callLayaActiveDecision({
      taskText: 'task',
      candidates: CANDIDATES,
      config: readLayaActiveCallConfig(ENV_ACTIVE),
      timeoutMs: 10,
      fetchImpl,
    });
    expect(decision.status).toBe('timeout');
  });
});

describe('selectActiveSkillAfterShortlist', () => {
  test('F01: active arm valid skill adopts Laya; native stage2 never starts', async () => {
    const runNativeStage2 = vi.fn(async () => 'native-pick');
    const outcome = await selectActiveSkillAfterShortlist({
      resolveRunId: () => 'r1',
      ...SESSION_INPUT,
      candidates: CANDIDATES,
      env: ENV_ACTIVE,
      fetchImpl: fetchOkWith(realResponse('office-docx')),
      runNativeStage2,
    });
    expect(outcome.handled).toBe(true);
    expect(outcome.selectedSkillId).toBe('office-docx');
    expect(runNativeStage2).not.toHaveBeenCalled();
    expect(outcome.trace?.arm).toBe('active');
    expect(outcome.trace?.laya.status).toBe('valid_skill');
    expect(outcome.trace?.native_stage2.called).toBe(false);
    expect(outcome.trace?.final_filter).toEqual(['office-docx']);
  });

  test('F02: explicit valid none adopts an empty filter without fallback', async () => {
    const runNativeStage2 = vi.fn(async () => 'native-pick');
    const outcome = await selectActiveSkillAfterShortlist({
      resolveRunId: () => 'r2',
      ...SESSION_INPUT,
      candidates: CANDIDATES,
      env: ENV_ACTIVE,
      fetchImpl: fetchOkWith(realResponse('none')),
      runNativeStage2,
    });
    expect(outcome.selectedSkillId).toBeNull();
    expect(runNativeStage2).not.toHaveBeenCalled();
    expect(outcome.trace?.laya.status).toBe('valid_none');
    expect(outcome.trace?.final_filter).toEqual([]);
  });

  test('F03: invalid laya decision falls back to the REAL native result', async () => {
    const runNativeStage2 = vi.fn(async () => 'native-real-result');
    const outcome = await selectActiveSkillAfterShortlist({
      resolveRunId: () => 'r3',
      ...SESSION_INPUT,
      candidates: CANDIDATES,
      env: ENV_ACTIVE,
      fetchImpl: fetchOkWith(realResponse('office-pptx')),
      runNativeStage2,
    });
    expect(outcome.selectedSkillId).toBe('native-real-result');
    expect(runNativeStage2).toHaveBeenCalledTimes(1);
    expect(outcome.trace?.laya.fallback_reason).toBe('invalid');
    expect(outcome.trace?.final_filter).toEqual(['native-real-result']);
  });

  test('fallback respects a real native null (never fabricates a skill)', async () => {
    const runNativeStage2 = vi.fn(async () => null);
    const outcome = await selectActiveSkillAfterShortlist({
      resolveRunId: () => 'r4',
      ...SESSION_INPUT,
      candidates: CANDIDATES,
      env: ENV_ACTIVE,
      fetchImpl: fetchOkWith(realResponse('office-pptx')),
      runNativeStage2,
    });
    expect(outcome.selectedSkillId).toBeNull();
    expect(outcome.trace?.final_filter).toEqual([]);
    expect(outcome.trace?.laya.fallback_reason).toBe('invalid');
  });

  test('native_control arm runs native stage2 and records a control trace', async () => {
    const runNativeStage2 = vi.fn(async () => 'office-xlsx');
    const outcome = await selectActiveSkillAfterShortlist({
      resolveRunId: () => 'r5',
      ...SESSION_INPUT,
      candidates: CANDIDATES,
      env: { ...ENV_ACTIVE, NEXTWORK_LAYA_ACTIVE_CONTROL_PERCENT: '100' },
      fetchImpl: fetchOkWith(realResponse('office-docx')),
      runNativeStage2,
    });
    expect(outcome.selectedSkillId).toBe('office-xlsx');
    expect(outcome.trace?.arm).toBe('native_control');
    expect(outcome.trace?.laya.called).toBe(false);
    expect(outcome.trace?.native_stage2.reason).toBe('control_arm');
  });

  test('missing endpoint config still serves the turn via real native stage2', async () => {
    const runNativeStage2 = vi.fn(async () => 'native-pick');
    const outcome = await selectActiveSkillAfterShortlist({
      resolveRunId: () => 'r6',
      ...SESSION_INPUT,
      candidates: CANDIDATES,
      env: {
        NEXTWORK_LAYA_ACTIVE_ENABLED: '1',
        NEXTWORK_LAYA_ACTIVE_MODE: 'active',
        NEXTWORK_LAYA_ACTIVE_CONTROL_PERCENT: '0',
      },
      runNativeStage2,
    });
    expect(outcome.selectedSkillId).toBe('native-pick');
    expect(outcome.trace?.laya.fallback_reason).toBe('not_ready');
  });

  test('gate off keeps the original native path untouched (handled=false)', async () => {
    const runNativeStage2 = vi.fn(async () => 'native-pick');
    const outcome = await selectActiveSkillAfterShortlist({
      resolveRunId: () => 'r7',
      ...SESSION_INPUT,
      candidates: CANDIDATES,
      env: { ...ENV_ACTIVE, NEXTWORK_LAYA_ACTIVE_ENABLED: '0' },
      fetchImpl: fetchOkWith(realResponse('office-docx')),
      runNativeStage2,
    });
    expect(outcome.handled).toBe(false);
    expect(runNativeStage2).not.toHaveBeenCalled();
    expect(
      isLayaActiveArm(SESSION_INPUT, { ...ENV_ACTIVE, NEXTWORK_LAYA_ACTIVE_ENABLED: '0' }),
    ).toBe(false);
  });

  test('kill switch bypasses any adoption', async () => {
    const runNativeStage2 = vi.fn(async () => 'native-pick');
    const outcome = await selectActiveSkillAfterShortlist({
      resolveRunId: () => 'r8',
      ...SESSION_INPUT,
      candidates: CANDIDATES,
      env: { ...ENV_ACTIVE, NEXTWORK_LAYA_ACTIVE_KILL_SWITCH: '1' },
      fetchImpl: fetchOkWith(realResponse('office-docx')),
      runNativeStage2,
    });
    expect(outcome.handled).toBe(false);
  });
});

describe('trace side effect', () => {
  test('appendSkillRoutingTraceLine writes one JSONL line when trace dir is set', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'laya-trace-'));
    setNativeTraceDir(dir);
    try {
      await selectActiveSkillAfterShortlist({
        resolveRunId: () => 'r-trace',
        ...SESSION_INPUT,
        candidates: CANDIDATES,
        env: ENV_ACTIVE,
        fetchImpl: fetchOkWith(realResponse('office-docx')),
        runNativeStage2: vi.fn(async () => null),
      });
      const { readFileSync } = await import('node:fs');
      const file = join(dir, 'skill-routing-trace.jsonl');
      const lines = readFileSync(file, 'utf8').trim().split('\n');
      expect(lines).toHaveLength(1);
      const trace = JSON.parse(lines[0]) as { run_id: string; arm: string; final_filter: string[] };
      expect(trace.run_id).toBe('r-trace');
      expect(trace.arm).toBe('active');
      expect(trace.final_filter).toEqual(['office-docx']);
    } finally {
      setNativeTraceDir(undefined);
    }
  });
});
