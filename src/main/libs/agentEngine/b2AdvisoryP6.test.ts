import { describe, expect, test, vi } from 'vitest';

import { type B2AdvisoryDeps,runB2Advisory } from './b2AdvisoryRunner';
import { B2HighValueSkipReason, evaluateB2HighValueGate, looksLikeMultiSkillTask } from './b2HighValueGate';
import { buildB2PreflightMessages } from './b2PreflightPrompt';
import { describeB2TestInjection, readB2TestInjection } from './b2TestInjection';
import { appendB2AdvisoryTraceLine, resolveB2TraceFile } from './b2TraceSink';

const acceptPptx = '{"decision":"ACCEPT_LAYA","selected_skill_id":"pptx","reason_code":"NATIVE_MISSED_VALID_CANDIDATE"}';

const baseDeps = (overrides: Partial<B2AdvisoryDeps> = {}): B2AdvisoryDeps => ({
  isEnabled: () => true,
  callLaya: async () => ({ status: 'ok', skill: 'pptx', latencyMs: 40 }),
  callPreflight: async () => ({ raw: acceptPptx, latencyMs: 500, inputTokens: 300, outputTokens: 30 }),
  preflightTimeoutMs: () => 2500,
  ...overrides,
});

const baseInput = () => ({
  task: '把这两轮对话整理成 PPTX',
  candidates: [{ id: 'pptx', description: '生成 PPTX' }],
  nativeSkillPromise: Promise.resolve<string | null>(null),
});

describe('evaluateB2HighValueGate — P6 v1 只开放 Native 空终选补救', () => {
  test('Native=null + 合法候选 → 放行', () => {
    expect(evaluateB2HighValueGate({ nativeSkill: null, layaSkill: 'pptx', candidates: ['pptx'] })).toEqual({ adopt: true });
  });

  test('Native 非空（含 playwright→none）→ 跳过', () => {
    expect(evaluateB2HighValueGate({ nativeSkill: 'playwright', layaSkill: null, candidates: ['playwright'] }))
      .toMatchObject({ adopt: false, reason: B2HighValueSkipReason.NativeNotEmpty });
    expect(evaluateB2HighValueGate({ nativeSkill: 'frontend-design', layaSkill: 'diagram-maker', candidates: ['frontend-design', 'diagram-maker'] }))
      .toMatchObject({ adopt: false, reason: B2HighValueSkipReason.NativeNotEmpty });
  });

  test('显式 Skill / Plan / Prewarm / Scheduled → 跳过', () => {
    const base = { nativeSkill: null, layaSkill: 'pptx', candidates: ['pptx'] };
    expect(evaluateB2HighValueGate({ ...base, explicitSkillIds: ['docx'] })).toMatchObject({ adopt: false, reason: B2HighValueSkipReason.ExplicitSkill });
    expect(evaluateB2HighValueGate({ ...base, planMode: true })).toMatchObject({ adopt: false, reason: B2HighValueSkipReason.ModeGated });
    expect(evaluateB2HighValueGate({ ...base, prewarm: true })).toMatchObject({ adopt: false, reason: B2HighValueSkipReason.ModeGated });
    expect(evaluateB2HighValueGate({ ...base, scheduled: true })).toMatchObject({ adopt: false, reason: B2HighValueSkipReason.ModeGated });
  });

  test('多格式任务 → 跳过', () => {
    expect(evaluateB2HighValueGate({ nativeSkill: null, layaSkill: 'docx', candidates: ['docx', 'pdf'], multiSkillRequired: true }))
      .toMatchObject({ adopt: false, reason: B2HighValueSkipReason.MultiSkillRequired });
  });

  test('无候选 / Laya 非法 → 跳过', () => {
    expect(evaluateB2HighValueGate({ nativeSkill: null, layaSkill: null, candidates: [] }))
      .toMatchObject({ adopt: false, reason: B2HighValueSkipReason.NoCandidates });
    expect(evaluateB2HighValueGate({ nativeSkill: null, layaSkill: 'nope', candidates: ['pptx'] }))
      .toMatchObject({ adopt: false, reason: B2HighValueSkipReason.LayaInvalid });
  });
});

describe('looksLikeMultiSkillTask — O08 类多格式任务识别', () => {
  test('要求同时交付两种格式 → true', () => {
    expect(looksLikeMultiSkillTask('把这三条须知同时制作成两个文件：note.docx 和 note.pdf')).toBe(true);
    expect(looksLikeMultiSkillTask('把这两轮对话整理成 docx 和 pdf 两种文件')).toBe(true);
    expect(looksLikeMultiSkillTask('同时交付 costs.xlsx 和 costs.pptx')).toBe(true);
  });

  test('输入格式 + 输出格式 / 单格式 / 泛称 → false（P6 实测误判回归）', () => {
    expect(looksLikeMultiSkillTask('新建 3 页可编辑演示文稿 P6-H02-budget.pptx：概览、预算占比图、建议；不要重做 Excel。')).toBe(false);
    expect(looksLikeMultiSkillTask('请真正读取上一轮的 PDF，基于它制作可编辑 3 页 PPTX P6-H05-review.pptx')).toBe(false);
    expect(looksLikeMultiSkillTask('把报告转成 pptx')).toBe(false);
    expect(looksLikeMultiSkillTask('整理成文档')).toBe(false);
    expect(looksLikeMultiSkillTask('把表格里的数据做成 PDF')).toBe(false);
  });
});


describe('b2TestInjection — 受控注入只认测试开关', () => {
  test('未开启 NEXTWORK_B2_TEST_INJECTION=1 时始终关闭', () => {
    expect(readB2TestInjection({ NEXTWORK_B2_TEST_STAGE2: 'none' } as NodeJS.ProcessEnv).enabled).toBe(false);
    expect(describeB2TestInjection(readB2TestInjection({} as NodeJS.ProcessEnv))).toBeNull();
  });

  test('解析 stage2/laya/preflight 注入并生成 trace 标记', () => {
    const injection = readB2TestInjection({
      NEXTWORK_B2_TEST_INJECTION: '1',
      NEXTWORK_B2_TEST_STAGE2: 'none',
      NEXTWORK_B2_TEST_LAYA: 'pptx',
      NEXTWORK_B2_TEST_PREFLIGHT_MODE: 'timeout',
    } as NodeJS.ProcessEnv);
    expect(injection).toMatchObject({ enabled: true, stage2Skill: null, layaSkill: 'pptx', preflightMode: 'timeout' });
    expect(describeB2TestInjection(injection)).toEqual({
      controlled_injection: true, stage2: null, laya: 'pptx', laya_bad_choice: null, preflight_mode: 'timeout',
    });
  });

  test('解析 laya_bad_choice 注入原语并透出 trace 标记（2026-11-04 P0-2）', () => {
    const injection = readB2TestInjection({
      NEXTWORK_B2_TEST_INJECTION: '1',
      NEXTWORK_B2_TEST_LAYA_BAD_CHOICE: 'missing',
    } as NodeJS.ProcessEnv);
    expect(injection).toMatchObject({ enabled: true, layaBadChoiceShape: 'missing' });
    expect(describeB2TestInjection(injection)).toEqual({
      controlled_injection: true, stage2: null, laya: null, laya_bad_choice: 'missing', preflight_mode: null,
    });
  });

  test('开启但没有任何有效注入 → 视为关闭', () => {
    expect(readB2TestInjection({ NEXTWORK_B2_TEST_INJECTION: '1' } as NodeJS.ProcessEnv).enabled).toBe(false);
  });
});

describe('runB2Advisory — 延迟拆分（stage2 wait vs B2 overhead）', () => {
  test('timing_ms 拆分 stage2_wait_ms 与 overhead_ms，并标记受控注入', async () => {
    const result = await runB2Advisory(baseDeps(), {
      ...baseInput(),
      nativeSkillPromise: new Promise<string | null>((resolve) => setTimeout(() => resolve(null), 40)),
      controlledInjection: { controlled_injection: true, stage2: null, laya: 'pptx' },
    });
    const timing = result.trace?.timing_ms as Record<string, number>;
    expect(timing.stage2_wait_ms).toBeGreaterThanOrEqual(35);
    expect(timing.overhead_ms).toBeGreaterThanOrEqual(0);
    expect(timing.total).toBeGreaterThanOrEqual(timing.stage2_wait_ms);
    expect(result.trace).toMatchObject({ controlled_injection: { controlled_injection: true } });
  });
});


describe('b2TraceSink — trace 文件落盘（stdout 交错截断的修复）', () => {
  test('NEXTWORK_B2_TRACE_FILE 覆盖路径，append 一行合法 JSONL', async () => {
    const { mkdtempSync, readFileSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'b2trace-'));
    const file = join(dir, 'nested', 'trace.jsonl');
    try {
      const env = { NEXTWORK_B2_TRACE_FILE: file } as NodeJS.ProcessEnv;
      expect(resolveB2TraceFile(env)).toBe(file);
      expect(appendB2AdvisoryTraceLine({ run_id: 'r1', outcome: 'keep_native' }, env)).toBe(true);
      expect(appendB2AdvisoryTraceLine({ run_id: 'r2' }, env)).toBe(true);
      const lines = readFileSync(file, 'utf8').trim().split('\n');
      expect(lines).toHaveLength(2);
      expect(JSON.parse(lines[0])).toMatchObject({ run_id: 'r1', outcome: 'keep_native' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('无目录配置时返回 null，写入是 no-op', () => {
    const env = {} as NodeJS.ProcessEnv;
    expect(resolveB2TraceFile(env)).toBeNull();
    expect(appendB2AdvisoryTraceLine({ run_id: 'r' }, env)).toBe(false);
  });
});

describe('buildB2PreflightMessages — P6 提示补 Skill 描述与工具可用性', () => {
  test('包含任务、候选描述、工具可用性，且不含 Gold 字段', () => {
    const messages = buildB2PreflightMessages({
      task: '把报告转成 PPTX',
      candidates: [{ id: 'pptx', description: '生成 .pptx 演示文稿' }],
      nativeSkill: null,
      layaSkill: 'pptx',
      browserToolAvailable: true,
    });
    expect(messages.system).toContain('KEEP_NATIVE / ABSTAIN 时 selected_skill_id 必须为 null');
    expect(messages.system).toContain('Browser Tool');
    const user = JSON.parse(messages.user);
    expect(user.task).toContain('PPTX');
    expect(user.candidates[0]).toEqual({ id: 'pptx', description: '生成 .pptx 演示文稿' });
    expect(user.tools).toEqual({ browser: true });
    expect(messages.user).not.toContain('accept_skills');
    expect(messages.user).not.toContain('gold');
  });
});

describe('runB2Advisory — 时序、门控与 fail-open', () => {
  test('未启用 → 不调用 Laya / 不调模型', async () => {
    const callLaya = vi.fn();
    const callPreflight = vi.fn();
    const result = await runB2Advisory(baseDeps({ isEnabled: () => false, callLaya: callLaya as never, callPreflight: callPreflight as never }), baseInput());
    expect(result).toMatchObject({ enabled: false, finalSkill: undefined });
    expect(callLaya).not.toHaveBeenCalled();
    expect(callPreflight).not.toHaveBeenCalled();
  });

  test('Laya 与 Stage2 并行：Laya 在 Native 结果返回前就已发起', async () => {
    let layaStarted = false;
    let nativeResolved = false;
    const result = await runB2Advisory(baseDeps({
      callLaya: async () => {
        layaStarted = true;
        return { status: 'ok', skill: 'pptx', latencyMs: 30 };
      },
    }), {
      ...baseInput(),
      nativeSkillPromise: new Promise<string | null>((resolve) => setTimeout(() => {
        nativeResolved = true;
        resolve(null);
      }, 30)),
    });
    expect(layaStarted).toBe(true);
    expect(nativeResolved).toBe(true);
    expect(result).toMatchObject({ enabled: true, finalSkill: 'pptx', trace: { outcome: 'adopt_laya' } });
  });

  test('采纳成功：finalSkill=pptx，trace 记录 latency 与 tokens', async () => {
    const result = await runB2Advisory(baseDeps(), baseInput());
    expect(result.finalSkill).toBe('pptx');
    expect(result.trace).toMatchObject({
      outcome: 'adopt_laya',
      advisory: { decision: 'ACCEPT_LAYA', accepted: true, reason_code: 'NATIVE_MISSED_VALID_CANDIDATE' },
    });
  });

  test('高价值门控不通过（playwright→none）→ 不调用 Preflight', async () => {
    const callPreflight = vi.fn();
    const result = await runB2Advisory(baseDeps({
      callPreflight: callPreflight as never,
      callLaya: async () => ({ status: 'ok', skill: null, latencyMs: 30 }),
    }), {
      task: '打开网页看看标题',
      candidates: [{ id: 'playwright', description: '浏览器自动化' }],
      nativeSkillPromise: Promise.resolve('playwright'),
    });
    expect(result.finalSkill).toBeUndefined();
    expect(result.trace).toMatchObject({ outcome: 'keep_native', skip_reason: B2HighValueSkipReason.NativeNotEmpty });
    expect(callPreflight).not.toHaveBeenCalled();
  });

  test('Laya 超时/异常 → 保留 Native', async () => {
    const result = await runB2Advisory(baseDeps({ callLaya: async () => ({ status: 'timeout', skill: null, latencyMs: 800 }) }), baseInput());
    expect(result.finalSkill).toBeUndefined();
    expect(result.trace).toMatchObject({ outcome: 'keep_native', skip_reason: 'laya_not_ok' });
  });

  test('Preflight 超时 → 保留 Native（fail-open）', async () => {
    const result = await runB2Advisory(baseDeps({
      preflightTimeoutMs: () => 20,
      callPreflight: () => new Promise(() => { /* never resolves */ }),
    }), baseInput());
    expect(result.finalSkill).toBeUndefined();
    expect(result.trace).toMatchObject({ outcome: 'keep_native', preflight_error: 'preflight_timeout' });
  });

  test('finish_reason 透传到 trace；length 截断标记 truncated 但仍 fail-open', async () => {
    const ok = await runB2Advisory(baseDeps({
      callPreflight: async () => ({ raw: acceptPptx, latencyMs: 900, finishReason: 'stop' }),
    }), baseInput());
    expect(ok.finalSkill).toBe('pptx');
    expect(ok.trace).toMatchObject({ advisory: { finish_reason: 'stop' } });

    const truncated = await runB2Advisory(baseDeps({
      callPreflight: async () => ({ raw: '{"decision":"ACCEPT_LAYA","selected_skill_id":"ppt', latencyMs: 900, finishReason: 'length' }),
    }), baseInput());
    expect(truncated.finalSkill).toBeUndefined();
    expect(truncated.trace).toMatchObject({ outcome: 'keep_native', parse_reject: 'malformed_response' });
  });

  test('响应畸形 → 保留 Native', async () => {
    const result = await runB2Advisory(baseDeps({ callPreflight: async () => ({ raw: '{"decision":"ACCEPT_LAYA",', latencyMs: 300 }) }), baseInput());
    expect(result.finalSkill).toBeUndefined();
    expect(result.trace).toMatchObject({ outcome: 'keep_native', parse_reject: 'malformed_response' });
  });

  test('Runtime 拒绝（编造第三个 Skill）→ 保留 Native', async () => {
    const result = await runB2Advisory(baseDeps({
      callPreflight: async () => ({
        raw: '{"decision":"ACCEPT_LAYA","selected_skill_id":"docx","reason_code":"NATIVE_MISSED_VALID_CANDIDATE"}',
        latencyMs: 300,
      }),
    }), baseInput());
    expect(result.finalSkill).toBeUndefined();
    expect(result.trace).toMatchObject({ outcome: 'keep_native', runtime_reject: 'selection_not_laya_recommendation' });
  });
});
