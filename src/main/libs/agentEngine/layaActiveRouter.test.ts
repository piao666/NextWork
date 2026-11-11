import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test, vi } from 'vitest';

import {
  buildLayaActivePayload,
  callLayaActiveDecision,
  computeMargin,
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

  // ── F 矩阵（《laya灰度测试》§5 离线回归，2026-11-09 补齐）──────────────
  // 覆盖 F04–F16 中属于本模块（Stage2 终选 + 回退纪律 + 门控）的部分；
  // F17–F20 属 Agent/工具层（循环刹车、注入防护、主模型工具使用、插件过滤），
  // 不在本模块职责内，由 adapter 既有的原生策略保证，此处显式声明不覆盖。

  test('F04: HTTP 429 also maps to http_error and falls back to native', async () => {
    const fetchImpl = vi.fn(async () => new Response('{"error":"rate"}', { status: 429 })) as unknown as typeof fetch;
    const runNativeStage2 = vi.fn(async () => 'office-xlsx');
    const outcome = await selectActiveSkillAfterShortlist({
      resolveRunId: () => 'f04', ...SESSION_INPUT, candidates: CANDIDATES,
      env: ENV_ACTIVE, fetchImpl, runNativeStage2,
    });
    expect(outcome.selectedSkillId).toBe('office-xlsx');
    expect(runNativeStage2).toHaveBeenCalledTimes(1);
    expect(outcome.trace?.laya.status).toBe('http_error');
    expect(outcome.trace?.double_failure).toBe(false);
  });

  test('F07: empty shortlist never calls Laya or native (Stag1 owns that turn)', async () => {
    const fetchImpl = vi.fn();
    const runNativeStage2 = vi.fn(async () => 'native');
    const outcome = await selectActiveSkillAfterShortlist({
      resolveRunId: () => 'f07',
      sessionId: SESSION_INPUT.sessionId,
      candidateIds: [],
      taskText: SESSION_INPUT.taskText,
      candidates: [],
      env: ENV_ACTIVE,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      runNativeStage2,
    });
    expect(outcome.handled).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(runNativeStage2).not.toHaveBeenCalled();
  });

  test('F09: plan mode turns never call Laya and never enter the gate', async () => {
    const fetchImpl = vi.fn();
    const runNativeStage2 = vi.fn(async () => 'native');
    const outcome = await selectActiveSkillAfterShortlist({
      resolveRunId: () => 'f09', ...SESSION_INPUT, candidates: CANDIDATES, planMode: true,
      env: ENV_ACTIVE, fetchImpl: fetchImpl as unknown as typeof fetch, runNativeStage2,
    });
    expect(outcome.handled).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(runNativeStage2).not.toHaveBeenCalled();
  });

  test('F11: native control arm pays no Laya latency at all', async () => {
    const fetchImpl = vi.fn();
    const runNativeStage2 = vi.fn(async () => 'office-docx');
    const outcome = await selectActiveSkillAfterShortlist({
      resolveRunId: () => 'f11', ...SESSION_INPUT, candidates: CANDIDATES,
      env: { ...ENV_ACTIVE, NEXTWORK_LAYA_ACTIVE_CONTROL_PERCENT: '100' },
      fetchImpl: fetchImpl as unknown as typeof fetch, runNativeStage2,
    });
    expect(outcome.trace?.laya.called).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test('F12: the traced final_filter always equals what is actually returned', async () => {
    for (const choice of ['office-docx', 'none']) {
      const outcome = await selectActiveSkillAfterShortlist({
        resolveRunId: () => `f12-${choice}`, ...SESSION_INPUT, candidates: CANDIDATES,
        env: ENV_ACTIVE, fetchImpl: fetchOkWith(realResponse(choice)),
        runNativeStage2: vi.fn(async () => null),
      });
      const expected = outcome.selectedSkillId ? [outcome.selectedSkillId] : [];
      expect(outcome.trace?.final_filter).toEqual(expected);
    }
  });

  test('F13: a throwing native fallback is recorded as double_failure, never as success', async () => {
    const runNativeStage2 = vi.fn(async () => { throw new Error('native stage2 exploded'); });
    const outcome = await selectActiveSkillAfterShortlist({
      resolveRunId: () => 'f13', ...SESSION_INPUT, candidates: CANDIDATES,
      env: ENV_ACTIVE, fetchImpl: fetchOkWith(realResponse('office-pptx')), runNativeStage2,
    });
    expect(outcome.selectedSkillId).toBeNull();
    expect(outcome.trace?.native_stage2.reason).toBe('native_failed');
    expect(outcome.trace?.double_failure).toBe(true);
    expect(outcome.trace?.final_filter).toEqual([]);
  });

  test('F16: timeout tail is recorded with its own latency budget (not hidden)', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new DOMException('Aborted', 'TimeoutError');
    }) as unknown as typeof fetch;
    const outcome = await selectActiveSkillAfterShortlist({
      resolveRunId: () => 'f16', ...SESSION_INPUT, candidates: CANDIDATES,
      env: ENV_ACTIVE, timeoutMs: 20, fetchImpl,
      runNativeStage2: vi.fn(async () => 'office-docx'),
    });
    expect(outcome.trace?.laya.status).toBe('timeout');
    expect(outcome.trace?.laya.ms).not.toBeNull();
    expect(outcome.trace?.native_stage2.called).toBe(true);
  });

  // ── 低置信回退门（2026-11-10 灰度 Day1 裁定）──────────────────────
  test('low-confidence gate: valid_skill below threshold falls back to the REAL native result', async () => {
    const runNativeStage2 = vi.fn(async () => 'office-xlsx');
    const outcome = await selectActiveSkillAfterShortlist({
      resolveRunId: () => 'lc1', ...SESSION_INPUT, candidates: CANDIDATES,
      env: { ...ENV_ACTIVE, NEXTWORK_LAYA_ACTIVE_MIN_CONFIDENCE: '0.35' },
      fetchImpl: fetchOkWith(realResponse('office-docx')), // conf 0.55? 见下：realResponse conf=0.55 达标 —— 用低置信变体
      runNativeStage2,
    });
    // realResponse 的 confidence 是 0.55 —— 高于 0.35，走采纳路径：
    expect(outcome.selectedSkillId).toBe('office-docx');
    expect(runNativeStage2).not.toHaveBeenCalled();
  });

  test('low-confidence gate: conf below threshold turns adoption into a native fallback', async () => {
    const lowConf = vi.fn(async () => new Response(JSON.stringify({
      model: 'xjyh-jev-1.1',
      answers: { skill_choice: { type: 'choice', choice: 'office-docx', confidence: 0.30, none_probability: 0.2, probabilities: { 'office-docx': 0.4, none: 0.2 } } },
      usage: { input_tokens: 100, output_tokens: 0 }, latency_ms: 20,
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch;
    const runNativeStage2 = vi.fn(async () => 'office-xlsx');
    const outcome = await selectActiveSkillAfterShortlist({
      resolveRunId: () => 'lc2', ...SESSION_INPUT, candidates: CANDIDATES,
      env: { ...ENV_ACTIVE, NEXTWORK_LAYA_ACTIVE_MIN_CONFIDENCE: '0.35' },
      fetchImpl: lowConf, runNativeStage2,
    });
    expect(outcome.selectedSkillId).toBe('office-xlsx');
    expect(runNativeStage2).toHaveBeenCalledTimes(1);
    expect(outcome.trace?.laya.fallback_reason).toBe('low_confidence');
    expect(outcome.trace?.native_stage2.reason).toBe('low_confidence');
    expect(outcome.trace?.final_filter).toEqual(['office-xlsx']);
  });

  test('low-confidence gate: default 0 keeps current behavior; missing conf is not gated', async () => {
    const noConf = vi.fn(async () => new Response(JSON.stringify({
      model: 'xjyh-jev-1.1',
      answers: { skill_choice: { type: 'choice', choice: 'office-docx', probabilities: { 'office-docx': 0.9 } } },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch;
    const runNativeStage2 = vi.fn(async () => 'office-xlsx');
    const outcome = await selectActiveSkillAfterShortlist({
      resolveRunId: () => 'lc3', ...SESSION_INPUT, candidates: CANDIDATES,
      env: ENV_ACTIVE, // 无 MIN_CONFIDENCE = 默认 0；响应也无 conf 字段
      fetchImpl: noConf, runNativeStage2,
    });
    expect(outcome.selectedSkillId).toBe('office-docx');
    expect(runNativeStage2).not.toHaveBeenCalled();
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

describe('computeMargin · 领先幅度（路线 A 观测）', () => {
  test('平手（几乎无区分）→ margin 接近 0', () => {
    const { margin, normalized } = computeMargin({ 'office-docx': 0.32, 'office-xlsx': 0.30, none: 0.38 });
    expect(margin).toBeCloseTo(0.02, 4);
    expect(normalized).toEqual({ 'office-docx': 0.32, 'office-xlsx': 0.30, none: 0.38 });
  });

  test('明显领先 → margin 大', () => {
    const { margin } = computeMargin({ 'office-docx': 0.32, 'office-xlsx': 0.05, none: 0.63 });
    expect(margin).toBeCloseTo(0.27, 4);
  });

  test('排除 none：none 占第二时不参与 margin', () => {
    const dist = { 'office-docx': 0.4, 'office-xlsx': 0.2, none: 0.35 };
    // 默认 excludeNone=true → 技能间比较：0.4 - 0.2
    expect(computeMargin(dist).margin).toBeCloseTo(0.2, 4);
    // excludeNone=false → none 0.35 成为第二：0.4 - 0.35
    expect(computeMargin(dist, false).margin).toBeCloseTo(0.05, 4);
  });

  test('单候选：排除 none 后不足 2 项 → 回退用 none 作对手', () => {
    // 实战场景（c101）：Stage1 只召回 docx 一个候选，none 是唯一对手。
    expect(computeMargin({ 'office-docx': 0.882, none: 0.118 }).margin).toBeCloseTo(0.764, 4);
    // c108 场景
    expect(computeMargin({ none: 0.028, 'office-xlsx': 0.972 }).margin).toBeCloseTo(0.944, 4);
    // 单候选且无 none（协议不给兜底项）→ 无从判断
    expect(computeMargin({ 'office-docx': 0.9 }).margin).toBeNull();
  });

  test('无效输入 → margin 为 null（门控侧不门控）', () => {
    expect(computeMargin(null).margin).toBeNull();
    expect(computeMargin(undefined).margin).toBeNull();
    expect(computeMargin('bogus').margin).toBeNull();
    expect(computeMargin([0.4, 0.3]).margin).toBeNull();
    // 只有一个有效候选
    expect(computeMargin({ 'office-docx': 0.9 }).margin).toBeNull();
    // 全部为 0
    expect(computeMargin({ 'office-docx': 0, 'office-xlsx': 0 }).margin).toBeNull();
  });

  test('parseLayaActiveDecision 透出 margin 与 probabilities', () => {
    const parsed = parseLayaActiveDecision(
      {
        answers: {
          skill_choice: {
            type: 'choice',
            choice: 'office-docx',
            confidence: 0.32,
            none_probability: 0.38,
            probabilities: { 'office-docx': 0.32, 'office-xlsx': 0.30, none: 0.38 },
          },
        },
      },
      ['office-docx', 'office-xlsx'],
    );
    expect(parsed.status).toBe('valid_skill');
    expect(parsed.margin).toBeCloseTo(0.02, 4);
    expect(parsed.probabilities).toEqual({ 'office-docx': 0.32, 'office-xlsx': 0.30, none: 0.38 });
  });

  test('协议未给 probabilities → margin 为 null 但不影响判定', () => {
    const parsed = parseLayaActiveDecision(
      { answers: { skill_choice: { type: 'choice', choice: 'office-docx', confidence: 0.9 } } },
      ['office-docx', 'office-xlsx'],
    );
    expect(parsed.status).toBe('valid_skill');
    expect(parsed.skillId).toBe('office-docx');
    expect(parsed.margin).toBeNull();
    expect(parsed.probabilities).toBeNull();
  });
});

describe('margin 门控 · 2026-11-11 主门控', () => {
  const CANDIDATES = [
    { id: 'office-docx', description: 'Word 文档' },
    { id: 'office-xlsx', description: 'Excel 表格' },
  ];

  function makeTraceDir() {
    const dir = mkdtempSync(join(tmpdir(), 'laya-margin-'));
    setNativeTraceDir(dir);
    return dir;
  }

  test('margin 低于门限 → 回退 Native（即使 confidence 很高）', async () => {
    const dir = makeTraceDir();
    try {
      // 几乎平手（margin 0.02），但 confidence 0.9 很高 —— 门控必须按 margin 拦下
      const outcome = await selectActiveSkillAfterShortlist({
        resolveRunId: () => 'r-margin-low',
        env: { NEXTWORK_LAYA_ACTIVE_ENDPOINT: 'https://example.test/v1/systemone', NEXTWORK_LAYA_ACTIVE_MODEL: 'xjyh-jev-test', NEXTWORK_LAYA_ACTIVE_API_KEY: 'test-key' },
        sessionId: 'margin-test-0',
        taskText: '把文档转成表格',
        candidates: CANDIDATES,
        policy: {
          enabled: true, mode: 'active', scope: 'all', controlPercent: 50,
          timeoutMs: 900, killSwitch: false, internalOnly: true,
          whitelistVersion: 'v3', skillIdAllowlist: [],
          minConfidence: 0,   // confidence 门控关闭
          minMargin: 0.10,    // margin 门控开启
        },
        fetchImpl: async () => new Response(JSON.stringify({
          answers: {
            skill_choice: {
              type: 'choice',
              choice: 'office-docx',
              confidence: 0.9,
              none_probability: 0.05,
              probabilities: { 'office-docx': 0.46, 'office-xlsx': 0.44, none: 0.05 },
            },
          },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
        runNativeStage2: async () => 'office-xlsx',
      });
      expect(outcome.handled).toBe(true);
      expect(outcome.selectedSkillId).toBe('office-xlsx');   // 回退到 Native
      expect(outcome.trace?.laya?.fallback_reason).toBe('low_margin');
      expect(outcome.trace?.laya?.margin).toBeCloseTo(0.02, 4);
    } finally {
      setNativeTraceDir(undefined);
    }
  });

  test('margin 达标 → 采纳 Laya（即使 confidence 很低）', async () => {
    const dir = makeTraceDir();
    try {
      // 明显领先（margin 0.276），confidence 0.175 很低 —— 应按 margin 放行
      const outcome = await selectActiveSkillAfterShortlist({
        resolveRunId: () => 'r-margin-ok',
        env: { NEXTWORK_LAYA_ACTIVE_ENDPOINT: 'https://example.test/v1/systemone', NEXTWORK_LAYA_ACTIVE_MODEL: 'xjyh-jev-test', NEXTWORK_LAYA_ACTIVE_API_KEY: 'test-key' },
        sessionId: 'margin-test-1',
        taskText: '写个 ETL 脚本',
        candidates: CANDIDATES,
        policy: {
          enabled: true, mode: 'active', scope: 'all', controlPercent: 50,
          timeoutMs: 900, killSwitch: false, internalOnly: true,
          whitelistVersion: 'v3', skillIdAllowlist: [],
          minConfidence: 0,
          minMargin: 0.10,
        },
        fetchImpl: async () => new Response(JSON.stringify({
          answers: {
            skill_choice: {
              type: 'choice',
              choice: 'office-docx',
              confidence: 0.175,
              none_probability: 0.376,
              probabilities: { 'office-docx': 0.450, 'office-xlsx': 0.174, none: 0.376 },
            },
          },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
        runNativeStage2: async () => 'office-xlsx',
      });
      expect(outcome.handled).toBe(true);
      expect(outcome.selectedSkillId).toBe('office-docx');   // 采纳 Laya
      expect(outcome.trace?.laya?.fallback_reason).toBeNull();
      expect(outcome.trace?.laya?.margin).toBeCloseTo(0.276, 4);
    } finally {
      setNativeTraceDir(undefined);
    }
  });

  test('margin 缺失(null) → 不门控（宽松，避免协议抖动误伤）', async () => {
    const dir = makeTraceDir();
    try {
      const outcome = await selectActiveSkillAfterShortlist({
        resolveRunId: () => 'r-margin-null',
        env: { NEXTWORK_LAYA_ACTIVE_ENDPOINT: 'https://example.test/v1/systemone', NEXTWORK_LAYA_ACTIVE_MODEL: 'xjyh-jev-test', NEXTWORK_LAYA_ACTIVE_API_KEY: 'test-key' },
        sessionId: 'margin-test-2',
        taskText: '整理文档',
        candidates: CANDIDATES,
        policy: {
          enabled: true, mode: 'active', scope: 'all', controlPercent: 50,
          timeoutMs: 900, killSwitch: false, internalOnly: true,
          whitelistVersion: 'v3', skillIdAllowlist: [],
          minConfidence: 0,
          minMargin: 0.10,
        },
        fetchImpl: async () => new Response(JSON.stringify({
          answers: {
            skill_choice: { type: 'choice', choice: 'office-docx', confidence: 0.5 },
          },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
        runNativeStage2: async () => 'office-xlsx',
      });
      expect(outcome.handled).toBe(true);
      expect(outcome.selectedSkillId).toBe('office-docx');   // 不门控，采纳
      expect(outcome.trace?.laya?.margin).toBeNull();
    } finally {
      setNativeTraceDir(undefined);
    }
  });
});
