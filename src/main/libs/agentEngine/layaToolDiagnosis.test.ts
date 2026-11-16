import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ALTERNATIVE_CAPABILITIES,
  ALTERNATIVE_CAPABILITY_CRITERIA,
  ALTERNATIVE_CAPABILITY_INSTRUCTIONS,
  appendToolDiagnosisTraceLine,
  buildLayaToolDiagnosisPayload,
  buildLayaToolDiagnosisStatePrefix,
  buildLayaToolFailureFeedback,
  callLayaToolDiagnosis,
  DEFAULT_TOOL_DIAGNOSIS_TIMEOUT_MS,
  DIGEST_ONLY_PLACEHOLDER,
  FAILURE_CLASS_PLAYBOOK,
  isLayaToolDiagnosisEnabled,
  type LayaToolDiagnosis,
  MAX_DIAGNOSIS_EGRESS_BYTES,
  normalizeAlternativeToolName,
  parseLayaToolDiagnosis,
  prepareDiagnosisEgress,
  readLayaToolDiagnosisConfig,
  readLayaToolDiagnosisTimeoutMs,
  resolveLayaToolDiagnosisEgressMode,
  resolveToolDiagnosisTraceFile,
  TOOL_DIAGNOSIS_TRACE_FILE_ENV,
  TOOL_DIAGNOSIS_TRACE_FILE_NAME,
  TOOL_FAILURE_CLASS_CRITERIA,
  TOOL_FAILURE_CLASS_INSTRUCTIONS,
  TOOL_FAILURE_CLASSES,
  toValidDiagnosis,
  truncateUtf8Bytes,
  type ValidLayaToolDiagnosis,
} from './layaToolDiagnosis';

const FULL_ENV = {
  COWORK_TOOL_DIAGNOSIS_ENDPOINT: 'https://laya.test/v1/systemone',
  COWORK_TOOL_DIAGNOSIS_MODEL: 'xjyh-jev-1.1',
  COWORK_TOOL_DIAGNOSIS_API_KEY: 'ak-test',
} as const;

const STAGE2_ENV = {
  NEXTWORK_LAYA_ACTIVE_ENDPOINT: 'https://stage2.test/v1/systemone',
  NEXTWORK_LAYA_ACTIVE_MODEL: 'xjyh-jev-stage2',
  NEXTWORK_LAYA_ACTIVE_API_KEY: 'ak-stage2',
} as const;

const config = { endpoint: 'https://laya.test/v1/systemone', model: 'm', apiKey: 'k' };

const answerBody = (failureClass: unknown, capability: unknown) => ({
  model: 'xjyh-jev-1.1',
  answers: {
    failure_class: { type: 'choice', choice: failureClass, confidence: 0.72 },
    alternative_capability: { type: 'choice', choice: capability },
  },
  usage: { input_tokens: 128, output_tokens: 0 },
  latency_ms: 31.5,
});

const fetchJson = (body: unknown, status = 200) =>
  vi.fn(async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    })) as unknown as typeof fetch;

const callWith = (
  overrides: Partial<Parameters<typeof callLayaToolDiagnosis>[0]> = {},
) =>
  callLayaToolDiagnosis({
    toolName: 'read',
    repeats: 5,
    failureSummary: 'ENOENT: no such file or directory',
    config,
    timeoutMs: 1500,
    ...overrides,
  });

// ─────────────────────────────────────────────────────────────────────────
// 封闭集合：两张 criteria 表必须是常量，且与类型一一对应
// ─────────────────────────────────────────────────────────────────────────

describe('封闭集合 · 失败类别（B1）', () => {
  it('六类 + unknown 兜底，顺序稳定', () => {
    expect(TOOL_FAILURE_CLASSES).toEqual([
      'invalid_arguments',
      'missing_prerequisite',
      'permission_denied',
      'service_unavailable',
      'tool_not_found',
      'transient',
      'unknown',
    ]);
  });

  it('每个类别都有非空描述（criteria 不能有空洞）', () => {
    for (const key of TOOL_FAILURE_CLASSES) {
      expect(TOOL_FAILURE_CLASS_CRITERIA[key]?.trim().length).toBeGreaterThan(0);
    }
    // 反向：描述表不能多出未声明的键。
    expect(Object.keys(TOOL_FAILURE_CLASS_CRITERIA).sort()).toEqual(
      [...TOOL_FAILURE_CLASSES].sort(),
    );
  });

  it('instructions 要求「只选一类」且信息不足时选 unknown', () => {
    expect(TOOL_FAILURE_CLASS_INSTRUCTIONS).toContain('只能选择一类');
    expect(TOOL_FAILURE_CLASS_INSTRUCTIONS).toContain('unknown');
  });
});

describe('封闭集合 · 替代能力（B2）', () => {
  it('五项能力 + none', () => {
    expect(ALTERNATIVE_CAPABILITIES).toEqual([
      'read_file',
      'write_file',
      'run_command',
      'search_web',
      'search_tools',
      'none',
    ]);
  });

  it('每个能力都有非空描述', () => {
    for (const key of ALTERNATIVE_CAPABILITIES) {
      expect(ALTERNATIVE_CAPABILITY_CRITERIA[key]?.trim().length).toBeGreaterThan(0);
    }
    expect(Object.keys(ALTERNATIVE_CAPABILITY_CRITERIA).sort()).toEqual(
      [...ALTERNATIVE_CAPABILITIES].sort(),
    );
  });

  it('instructions 明确「不要考虑工具是否可用」——能力层与工具面解耦', () => {
    expect(ALTERNATIVE_CAPABILITY_INSTRUCTIONS).toContain('不要考虑当前是否真的装了对应工具');
    expect(ALTERNATIVE_CAPABILITY_INSTRUCTIONS).toContain('none');
  });
});

// ─────────────────────────────────────────────────────────────────────────
// 配置读取
// ─────────────────────────────────────────────────────────────────────────

describe('isLayaToolDiagnosisEnabled', () => {
  it('默认关（未设 / 空 / 其他值）', () => {
    expect(isLayaToolDiagnosisEnabled({})).toBe(false);
    expect(isLayaToolDiagnosisEnabled({ COWORK_TOOL_DIAGNOSIS: '' })).toBe(false);
    expect(isLayaToolDiagnosisEnabled({ COWORK_TOOL_DIAGNOSIS: '1' })).toBe(false);
    expect(isLayaToolDiagnosisEnabled({ COWORK_TOOL_DIAGNOSIS: 'race' })).toBe(false);
  });

  it('只有 laya 才开，且大小写/空白宽容', () => {
    expect(isLayaToolDiagnosisEnabled({ COWORK_TOOL_DIAGNOSIS: 'laya' })).toBe(true);
    expect(isLayaToolDiagnosisEnabled({ COWORK_TOOL_DIAGNOSIS: '  LAya  ' })).toBe(true);
  });
});

describe('readLayaToolDiagnosisConfig · 三层读取', () => {
  it('COWORK_TOOL_DIAGNOSIS_* 优先', () => {
    expect(readLayaToolDiagnosisConfig({ ...FULL_ENV, ...STAGE2_ENV })).toEqual({
      endpoint: FULL_ENV.COWORK_TOOL_DIAGNOSIS_ENDPOINT,
      model: FULL_ENV.COWORK_TOOL_DIAGNOSIS_MODEL,
      apiKey: FULL_ENV.COWORK_TOOL_DIAGNOSIS_API_KEY,
    });
  });

  it('缺省回 Stage2 的 NEXTWORK_LAYA_ACTIVE_*（D6 同口径）', () => {
    expect(readLayaToolDiagnosisConfig(STAGE2_ENV)).toEqual({
      endpoint: STAGE2_ENV.NEXTWORK_LAYA_ACTIVE_ENDPOINT,
      model: STAGE2_ENV.NEXTWORK_LAYA_ACTIVE_MODEL,
      apiKey: STAGE2_ENV.NEXTWORK_LAYA_ACTIVE_API_KEY,
    });
  });

  it('两者都空 → 全 null（R3：无硬编码默认）', () => {
    expect(readLayaToolDiagnosisConfig({})).toEqual({
      endpoint: null,
      model: null,
      apiKey: null,
    });
  });

  it('空白字符串不当作有效值', () => {
    expect(readLayaToolDiagnosisConfig({ COWORK_TOOL_DIAGNOSIS_ENDPOINT: '   ' }).endpoint)
      .toBeNull();
  });
});

describe('readLayaToolDiagnosisTimeoutMs', () => {
  it('默认 1500ms（比 L2 的 2000ms 更紧）', () => {
    expect(readLayaToolDiagnosisTimeoutMs({})).toBe(DEFAULT_TOOL_DIAGNOSIS_TIMEOUT_MS);
    expect(DEFAULT_TOOL_DIAGNOSIS_TIMEOUT_MS).toBe(1500);
    expect(DEFAULT_TOOL_DIAGNOSIS_TIMEOUT_MS).toBeLessThan(2000);
  });

  it('非正数 / 非数字回默认', () => {
    expect(readLayaToolDiagnosisTimeoutMs({ COWORK_TOOL_DIAGNOSIS_TIMEOUT_MS: '0' })).toBe(1500);
    expect(readLayaToolDiagnosisTimeoutMs({ COWORK_TOOL_DIAGNOSIS_TIMEOUT_MS: '-5' })).toBe(1500);
    expect(readLayaToolDiagnosisTimeoutMs({ COWORK_TOOL_DIAGNOSIS_TIMEOUT_MS: 'abc' })).toBe(1500);
  });

  it('合法值原样采用', () => {
    expect(readLayaToolDiagnosisTimeoutMs({ COWORK_TOOL_DIAGNOSIS_TIMEOUT_MS: '800' })).toBe(800);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// 外发脱敏
// ─────────────────────────────────────────────────────────────────────────

describe('prepareDiagnosisEgress · 外发前脱敏', () => {
  it('清掉易变 token（UUID / 时间戳 / 耗时 / PID）', () => {
    const out = prepareDiagnosisEgress(
      'failed at 2026-11-12T10:20:30Z after 1250ms (pid: 4821) '
      + 'id 3fa85f64-5717-4562-b3fc-2c963f66afa6',
    );
    expect(out.text).not.toContain('2026-11-12T10:20:30Z');
    expect(out.text).not.toContain('1250ms');
    expect(out.text).not.toContain('4821');
    expect(out.text).not.toContain('3fa85f64-5717-4562-b3fc-2c963f66afa6');
  });

  it('清掉密钥/邮箱/手机号（沿用 sanitizeTaskText）', () => {
    const out = prepareDiagnosisEgress(
      'auth failed sk-abcdefgh12345678 user@example.com 13800138000',
    );
    expect(out.text).not.toContain('sk-abcdefgh12345678');
    expect(out.text).not.toContain('user@example.com');
    expect(out.text).not.toContain('13800138000');
  });

  it('按字节截断到 500 上限，且不切断多字节字符（2026-11-16 审计 D3）', () => {
    const out = prepareDiagnosisEgress('x'.repeat(2000));
    expect(out.text.length).toBe(MAX_DIAGNOSIS_EGRESS_BYTES);
    expect(out.bytes).toBe(MAX_DIAGNOSIS_EGRESS_BYTES);

    // 中文：500 字节 ≈ 166 个字符，且末尾不能出现 U+FFFD 替换符。
    const zh = prepareDiagnosisEgress('文'.repeat(2000));
    expect(Buffer.byteLength(zh.text, 'utf8')).toBeLessThanOrEqual(MAX_DIAGNOSIS_EGRESS_BYTES);
    expect(zh.text).not.toContain(String.fromCharCode(0xfffd));
    expect(zh.text.length).toBe(166); // 500 / 3 向下取整
  });

  it('保留 reservedBytes 预算：state 总字节（前缀 + 摘要）不超上限', () => {
    const prefix = buildLayaToolDiagnosisStatePrefix({ toolName: 'read', repeats: 5 });
    const reservedBytes = Buffer.byteLength(prefix, 'utf8');
    const out = prepareDiagnosisEgress('文'.repeat(2000), { reservedBytes });

    expect(out.bytes).toBeLessThanOrEqual(MAX_DIAGNOSIS_EGRESS_BYTES);
    // trace 的 egress_bytes 必须等于真实 state 的字节数，否则统计判据失真。
    const state = `${prefix}${out.text}`;
    expect(Buffer.byteLength(state, 'utf8')).toBe(out.bytes);
    // 预算被用满（只剩不足一个汉字的余量）。
    expect(out.bytes).toBeGreaterThan(MAX_DIAGNOSIS_EGRESS_BYTES - 3);
  });

  it('摘要为空时按「（空）」占位计字节（与 payload 拼接一致）', () => {
    const prefix = buildLayaToolDiagnosisStatePrefix({ toolName: 'read', repeats: 5 });
    const out = prepareDiagnosisEgress('', { reservedBytes: Buffer.byteLength(prefix, 'utf8') });
    const state = buildLayaToolDiagnosisPayload({
      model: 'm', toolName: 'read', repeats: 5, failureSummary: out.text,
    }).state;
    expect(Buffer.byteLength(state, 'utf8')).toBe(out.bytes);
  });

  it('空白折叠成单行（Laya 的 state 是单行拼接）', () => {
    expect(prepareDiagnosisEgress('a\n\n  b\t c').text).toBe('a b c');
  });

  it('digest 是 16 位十六进制，且相同输入稳定', () => {
    const a = prepareDiagnosisEgress('same failure');
    const b = prepareDiagnosisEgress('same failure');
    expect(a.digest).toBe(b.digest);
    expect(a.digest).toMatch(/^[0-9a-f]{16}$/);
  });

  it('digest 随内容变化（可事后回溯同一份输入）', () => {
    expect(prepareDiagnosisEgress('failure A').digest)
      .not.toBe(prepareDiagnosisEgress('failure B').digest);
  });

  it('bytes 是 UTF-8 字节数而非字符数（中文 3 字节）', () => {
    const out = prepareDiagnosisEgress('文件不存在');
    expect(out.text.length).toBe(5);
    expect(out.bytes).toBe(15);
  });

  it('空输入不炸，返回空串与稳定 digest', () => {
    const out = prepareDiagnosisEgress('');
    expect(out.text).toBe('');
    // 无前缀时摘要为空，state 会用「（空）」占位——按占位计字节，不报 0。
    expect(out.bytes).toBe(Buffer.byteLength('（空）', 'utf8'));
    expect(out.digest).toMatch(/^[0-9a-f]{16}$/);
  });

  it('truncateUtf8Bytes：边界落在多字节字符中间时回退，不产生 U+FFFD', () => {
    expect(truncateUtf8Bytes('文', 1)).toBe('');
    expect(truncateUtf8Bytes('文', 2)).toBe('');
    expect(truncateUtf8Bytes('文', 3)).toBe('文');
    expect(truncateUtf8Bytes('a文', 2)).toBe('a');
    expect(truncateUtf8Bytes('abc', 0)).toBe('');
    expect(truncateUtf8Bytes('abc', 99)).toBe('abc');
  });
});

describe('resolveLayaToolDiagnosisEgressMode · 外发策略（D12）', () => {
  it('默认 sanitized_authorized（产品决策：允许外发脱敏文本）', () => {
    expect(resolveLayaToolDiagnosisEgressMode({})).toBe('sanitized_authorized');
    expect(resolveLayaToolDiagnosisEgressMode({ COWORK_TOOL_DIAGNOSIS_EGRESS: '' }))
      .toBe('sanitized_authorized');
  });

  it('COWORK_TOOL_DIAGNOSIS_EGRESS=digest_only → 降级', () => {
    expect(resolveLayaToolDiagnosisEgressMode({ COWORK_TOOL_DIAGNOSIS_EGRESS: 'digest_only' }))
      .toBe('digest_only');
  });

  it('继承 shadow 的 LAYA_SHADOW_EGRESS_POLICY（D12 的核心修复）', () => {
    expect(resolveLayaToolDiagnosisEgressMode({ LAYA_SHADOW_EGRESS_POLICY: 'digest_only' }))
      .toBe('digest_only');
    // synthetic_only 的语义是「只有合成输入才发原文」；工具失败文本永远不是
    // 合成输入，所以等价于 digest_only。
    expect(resolveLayaToolDiagnosisEgressMode({ LAYA_SHADOW_EGRESS_POLICY: 'synthetic_only' }))
      .toBe('digest_only');
  });

  it('shadow 显式放开时仍发脱敏摘要（不因继承而误降级）', () => {
    expect(resolveLayaToolDiagnosisEgressMode({
      LAYA_SHADOW_EGRESS_POLICY: 'sanitized_authorized',
    })).toBe('sanitized_authorized');
  });

  it('自己的开关优先于 shadow（可单独收紧）', () => {
    expect(resolveLayaToolDiagnosisEgressMode({
      COWORK_TOOL_DIAGNOSIS_EGRESS: 'digest_only',
      LAYA_SHADOW_EGRESS_POLICY: 'sanitized_authorized',
    })).toBe('digest_only');
  });
});

describe('prepareDiagnosisEgress · digest_only 模式（D12）', () => {
  it('不发原文，只发占位符；digest 仍可回溯', () => {
    const secret = 'ENOENT: 客户订单 202611160001234567 丢失';
    const out = prepareDiagnosisEgress(secret, { mode: 'digest_only' });

    expect(out.text).toBe(DIGEST_ONLY_PLACEHOLDER);
    expect(out.text).not.toContain('202611160001234567');
    expect(out.text).not.toContain('客户订单');
    // digest 是原文指纹，与默认模式对同一输入的摘要不同（摘要被截断过，但
    // 短文本下两者相同——这里只断言它是稳定十六进制）。
    expect(out.digest).toMatch(/^[0-9a-f]{16}$/);
    // 同一输入稳定。
    expect(prepareDiagnosisEgress(secret, { mode: 'digest_only' }).digest).toBe(out.digest);
  });

  it('bytes 记占位符字节数（含前缀），与真实 state 一致', () => {
    const prefix = buildLayaToolDiagnosisStatePrefix({ toolName: 'read', repeats: 5 });
    const out = prepareDiagnosisEgress('x'.repeat(2000), {
      mode: 'digest_only',
      reservedBytes: Buffer.byteLength(prefix, 'utf8'),
    });
    const state = buildLayaToolDiagnosisPayload({
      model: 'm', toolName: 'read', repeats: 5, failureSummary: out.text,
    }).state;
    expect(Buffer.byteLength(state, 'utf8')).toBe(out.bytes);
  });

  it('默认模式不受影响（回归）', () => {
    const out = prepareDiagnosisEgress('ENOENT: no such file');
    expect(out.text).toBe('ENOENT: no such file');
    expect(out.text).not.toBe(DIGEST_ONLY_PLACEHOLDER);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Payload
// ─────────────────────────────────────────────────────────────────────────

describe('buildLayaToolDiagnosisPayload', () => {
  it('一次调用同时带 B1 与 B2 两个 choice', () => {
    const payload = buildLayaToolDiagnosisPayload({
      model: 'xjyh-jev-1.1',
      toolName: 'read',
      repeats: 5,
      failureSummary: 'ENOENT',
    });
    expect(payload.model).toBe('xjyh-jev-1.1');
    expect(Object.keys(payload.questions).sort()).toEqual([
      'alternative_capability',
      'failure_class',
    ]);
    expect(payload.questions.failure_class).toEqual({
      type: 'choice',
      instructions: TOOL_FAILURE_CLASS_INSTRUCTIONS,
      criteria: TOOL_FAILURE_CLASS_CRITERIA,
    });
    expect(payload.questions.alternative_capability).toEqual({
      type: 'choice',
      instructions: ALTERNATIVE_CAPABILITY_INSTRUCTIONS,
      criteria: ALTERNATIVE_CAPABILITY_CRITERIA,
    });
  });

  it('state 带工具名 / 次数 / 摘要三要素', () => {
    const { state } = buildLayaToolDiagnosisPayload({
      model: 'm',
      toolName: 'exec',
      repeats: 3,
      failureSummary: 'command not found',
    });
    expect(state).toContain('exec');
    expect(state).toContain('3');
    expect(state).toContain('command not found');
  });

  it('摘要为空时给出显式占位（不让 state 出现空行歧义）', () => {
    const { state } = buildLayaToolDiagnosisPayload({
      model: 'm',
      toolName: 'read',
      repeats: 5,
      failureSummary: '',
    });
    expect(state).toContain('（空）');
  });
});

// ─────────────────────────────────────────────────────────────────────────
// 严格解析
// ─────────────────────────────────────────────────────────────────────────

describe('parseLayaToolDiagnosis · 严格解析', () => {
  const expectInvalid = (parsed: Omit<LayaToolDiagnosis, 'latencyMs' | 'errorDetail'>) => {
    expect(parsed.status).toBe('invalid');
    expect(parsed.failureClass).toBeNull();
    expect(parsed.alternativeCapability).toBeNull();
  };

  it('合法响应 → valid + 两个字段 + 观测字段', () => {
    const parsed = parseLayaToolDiagnosis(answerBody('missing_prerequisite', 'write_file'));
    expect(parsed.status).toBe('valid');
    expect(parsed.failureClass).toBe('missing_prerequisite');
    expect(parsed.alternativeCapability).toBe('write_file');
    expect(parsed.confidence).toBe(0.72);
    expect(parsed.modelLatencyMs).toBe(31.5);
    expect(parsed.inputTokens).toBe(128);
  });

  it('none 是合法能力（不是 invalid）', () => {
    const parsed = parseLayaToolDiagnosis(answerBody('transient', 'none'));
    expect(parsed.status).toBe('valid');
    expect(parsed.alternativeCapability).toBe('none');
  });

  it.each([null, undefined, 0, '', '   ', [], {}])(
    'raw 形态非法 → invalid（%j）',
    (raw) => {
      expectInvalid(parseLayaToolDiagnosis(raw));
    },
  );

  it('answers 缺失 / 非对象 → invalid', () => {
    expectInvalid(parseLayaToolDiagnosis({}));
    expectInvalid(parseLayaToolDiagnosis({ answers: [] }));
    expectInvalid(parseLayaToolDiagnosis({ answers: 'x' }));
  });

  it('failure_class 越界 → invalid', () => {
    expectInvalid(parseLayaToolDiagnosis(answerBody('made_up_class', 'read_file')));
  });

  it('failure_class 缺失 / 空白 / 非字符串 → invalid', () => {
    expectInvalid(parseLayaToolDiagnosis(answerBody(undefined, 'read_file')));
    expectInvalid(parseLayaToolDiagnosis(answerBody('   ', 'read_file')));
    expectInvalid(parseLayaToolDiagnosis(answerBody(42, 'read_file')));
    expectInvalid(parseLayaToolDiagnosis(answerBody(null, 'read_file')));
  });

  it('alternative_capability 越界 → invalid', () => {
    expectInvalid(parseLayaToolDiagnosis(answerBody('transient', 'fly_to_moon')));
  });

  it('alternative_capability 缺失 / 空白 → invalid', () => {
    expectInvalid(parseLayaToolDiagnosis(answerBody('transient', undefined)));
    expectInvalid(parseLayaToolDiagnosis(answerBody('transient', '  ')));
  });

  it('一个合法一个非法 → 整体 invalid（不部分采信）', () => {
    // 这是关键纪律：共享同一份 state，一个越界说明模型这次输出不可信。
    expectInvalid(parseLayaToolDiagnosis(answerBody('transient', 'not_a_capability')));
    expectInvalid(parseLayaToolDiagnosis(answerBody('not_a_class', 'read_file')));
  });

  it('choice 两侧空白被 trim', () => {
    const parsed = parseLayaToolDiagnosis(answerBody('  transient  ', '  read_file  '));
    expect(parsed.status).toBe('valid');
    expect(parsed.failureClass).toBe('transient');
    expect(parsed.alternativeCapability).toBe('read_file');
  });

  it('观测字段缺失时为 null（不臆造）', () => {
    const parsed = parseLayaToolDiagnosis({
      answers: {
        failure_class: { type: 'choice', choice: 'transient' },
        alternative_capability: { type: 'choice', choice: 'none' },
      },
    });
    expect(parsed.status).toBe('valid');
    expect(parsed.confidence).toBeNull();
    expect(parsed.modelLatencyMs).toBeNull();
    expect(parsed.inputTokens).toBeNull();
  });

  it('confidence 非数字 → null（不把字符串强转）', () => {
    const parsed = parseLayaToolDiagnosis({
      answers: {
        failure_class: { type: 'choice', choice: 'transient', confidence: '0.9' },
        alternative_capability: { type: 'choice', choice: 'none' },
      },
    });
    expect(parsed.confidence).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Transport（never throws + 四态）
// ─────────────────────────────────────────────────────────────────────────

describe('callLayaToolDiagnosis · transport', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('not_ready：配置缺失时**不发请求**', async () => {
    const fetchImpl = vi.fn();
    const result = await callWith({
      config: { endpoint: null, model: null, apiKey: null },
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result.status).toBe('not_ready');
    expect(result.failureClass).toBeNull();
    expect(result.alternativeCapability).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('not_ready：只缺 apiKey 也不发请求', async () => {
    const fetchImpl = vi.fn();
    const result = await callWith({
      config: { ...config, apiKey: null },
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result.status).toBe('not_ready');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('valid：解析成功并带 latencyMs', async () => {
    const result = await callWith({
      fetchImpl: fetchJson(answerBody('missing_prerequisite', 'write_file')),
    });
    expect(result.status).toBe('valid');
    expect(result.failureClass).toBe('missing_prerequisite');
    expect(result.alternativeCapability).toBe('write_file');
    expect(result.errorDetail).toBeNull();
    expect(typeof result.latencyMs).toBe('number');
  });

  it('http_error：非 2xx 立刻收敛，不读 body', async () => {
    const result = await callWith({ fetchImpl: fetchJson({}, 503) });
    expect(result.status).toBe('http_error');
    expect(result.errorDetail).toBe('http 503');
    expect(result.failureClass).toBeNull();
  });

  it('invalid：200 但 body 不是 JSON', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response('not json at all', { status: 200 })) as unknown as typeof fetch;
    const result = await callWith({ fetchImpl });
    expect(result.status).toBe('invalid');
    expect(result.failureClass).toBeNull();
  });

  it('invalid：200 但 choice 越界', async () => {
    const result = await callWith({
      fetchImpl: fetchJson(answerBody('bogus', 'read_file')),
    });
    expect(result.status).toBe('invalid');
  });

  it('timeout：网络抛 AbortError → timeout', async () => {
    const fetchImpl = vi.fn(async () => {
      const error = new Error('aborted');
      error.name = 'AbortError';
      throw error;
    }) as unknown as typeof fetch;
    const result = await callWith({ fetchImpl, timeoutMs: 50 });
    expect(result.status).toBe('timeout');
  });

  it('invalid：网络抛普通错误 → invalid（不是 timeout）', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;
    const result = await callWith({ fetchImpl });
    expect(result.status).toBe('invalid');
    expect(result.errorDetail).toContain('ECONNREFUSED');
  });

  it('硬 deadline：fetch 永不 resolve 时按时返回 timeout（AbortController 双保险）', async () => {
    // 模拟一个忽略 signal 的 fetch 实现——只靠 AbortController 会永远挂住。
    const fetchImpl = vi.fn(() => new Promise<Response>(() => {})) as unknown as typeof fetch;
    const started = Date.now();
    const result = await callWith({ fetchImpl, timeoutMs: 60 });
    expect(result.status).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('never throws：任何失败路径都返回对象而非抛异常', async () => {
    const cases: Array<() => unknown> = [
      () => {
        throw new Error('boom');
      },
      () => new Response('x', { status: 500 }),
    ];
    for (const impl of cases) {
      const result = await callWith({ fetchImpl: vi.fn(impl) as unknown as typeof fetch });
      expect(result).toHaveProperty('status');
      expect(result.failureClass).toBeNull();
    }
  });

  it('发送 Authorization 与 Content-Type（不带 apiKey 不发头）', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify(answerBody('transient', 'none')), { status: 200 }));

    await callWith({ fetchImpl: fetchImpl as unknown as typeof fetch });

    const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers['Content-Type']).toBe('application/json');
    expect(headers.Authorization).toBe('Bearer k');
  });

  it('请求体是 systemone 形状：{model, state, questions}', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify(answerBody('transient', 'none')), { status: 200 }));

    await callWith({ fetchImpl: fetchImpl as unknown as typeof fetch });

    const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(Object.keys(body).sort()).toEqual(['model', 'questions', 'state']);
    expect(body.model).toBe('m');
    expect(body.questions.failure_class.type).toBe('choice');
    expect(body.questions.alternative_capability.type).toBe('choice');
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Trace 落盘
// ─────────────────────────────────────────────────────────────────────────

describe('appendToolDiagnosisTraceLine', () => {
  let dir: string | undefined;

  afterEach(() => {
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
      dir = undefined;
    }
    vi.unstubAllEnvs();
  });

  const makeTrace = (overrides: Partial<Parameters<typeof appendToolDiagnosisTraceLine>[0]> = {}) => ({
    run_id: 'run-1',
    ts: '2026-11-12T00:00:00.000Z',
    session_id: 'session-1',
    tool_name: 'read',
    turn_call_index: 1,
    repeats: 5,
    status: 'valid' as const,
    skipped_reason: 'none' as const,
    failure_class: 'missing_prerequisite',
    alternative_capability: 'write_file',
    alternative_tool_resolved: 'write',
    latency_ms: 312,
    egress_bytes: 64,
    egress_preview_digest: '0123456789abcdef',
    ...overrides,
  });

  it('未配置目录 → 返回 false 且不创建文件', () => {
    expect(appendToolDiagnosisTraceLine(makeTrace(), {})).toBe(false);
  });

  it('显式 env 文件路径 → 追加一行 JSONL', () => {
    dir = mkdtempSync(join(tmpdir(), 'laya-tool-diag-'));
    const file = join(dir, 'trace.jsonl');
    const env = { [TOOL_DIAGNOSIS_TRACE_FILE_ENV]: file };

    expect(appendToolDiagnosisTraceLine(makeTrace(), env)).toBe(true);
    expect(appendToolDiagnosisTraceLine(makeTrace({ turn_call_index: 2 }), env)).toBe(true);

    const lines = readFileSync(file, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0]).turn_call_index).toBe(1);
    expect(JSON.parse(lines[1]).turn_call_index).toBe(2);
  });

  it('trace 不含明文失败文本（只有 digest 与字节数）', () => {
    dir = mkdtempSync(join(tmpdir(), 'laya-tool-diag-'));
    const file = join(dir, 'trace.jsonl');
    appendToolDiagnosisTraceLine(
      makeTrace({ egress_preview_digest: 'deadbeefdeadbeef' }),
      { [TOOL_DIAGNOSIS_TRACE_FILE_ENV]: file },
    );
    const raw = readFileSync(file, 'utf8');
    expect(raw).toContain('deadbeefdeadbeef');
    expect(raw).not.toContain('ENOENT');
  });

  it('写失败（目录不可写）→ 返回 false，不抛', () => {
    const env = { [TOOL_DIAGNOSIS_TRACE_FILE_ENV]: '\u0000invalid/path.jsonl' };
    expect(() => appendToolDiagnosisTraceLine(makeTrace(), env)).not.toThrow();
    expect(appendToolDiagnosisTraceLine(makeTrace(), env)).toBe(false);
  });

  it('默认文件名是 laya-tool-diagnosis.jsonl', () => {
    expect(TOOL_DIAGNOSIS_TRACE_FILE_NAME).toBe('laya-tool-diagnosis.jsonl');
  });

  it('resolveToolDiagnosisTraceFile：显式 env 优先于 native trace 目录', () => {
    vi.stubEnv('LAYA_NATIVE_TRACE_DIR', 'C:/native-trace');
    expect(resolveToolDiagnosisTraceFile({ [TOOL_DIAGNOSIS_TRACE_FILE_ENV]: 'C:/explicit.jsonl' }))
      .toBe('C:/explicit.jsonl');
    expect(resolveToolDiagnosisTraceFile({ LAYA_NATIVE_TRACE_DIR: 'C:/native-trace' }))
      .toBe(join('C:/native-trace', TOOL_DIAGNOSIS_TRACE_FILE_NAME));
  });
});

// ─────────────────────────────────────────────────────────────────────────
// 话术合成（步骤 4 的严格校验层）
// ─────────────────────────────────────────────────────────────────────────

const validDiagnosis = (
  overrides: Partial<ValidLayaToolDiagnosis> = {},
): ValidLayaToolDiagnosis => ({
  status: 'valid',
  failureClass: 'missing_prerequisite',
  alternativeCapability: 'write_file',
  confidence: 0.8,
  latencyMs: 300,
  modelLatencyMs: 120,
  inputTokens: 90,
  errorDetail: null,
  ...overrides,
});

describe('FAILURE_CLASS_PLAYBOOK · 穷尽映射', () => {
  it('每个失败类别都有非空建议（Record 类型保证穷尽）', () => {
    for (const key of TOOL_FAILURE_CLASSES) {
      expect(FAILURE_CLASS_PLAYBOOK[key]?.trim().length).toBeGreaterThan(0);
    }
    expect(Object.keys(FAILURE_CLASS_PLAYBOOK).sort()).toEqual([...TOOL_FAILURE_CLASSES].sort());
  });

  it('措辞是「likely/probably」而非断言（R6：判定可能不准）', () => {
    // unknown 例外：它本来就说「无法判断」。
    for (const key of TOOL_FAILURE_CLASSES.filter((k) => k !== 'unknown')) {
      expect(FAILURE_CLASS_PLAYBOOK[key]).toMatch(/likely|probably|acceptable/i);
    }
  });

  it('unknown 明确要求「自己从错误里判断」而不是给建议', () => {
    expect(FAILURE_CLASS_PLAYBOOK.unknown).toMatch(/does not identify|diagnose it from/i);
  });
});

describe('toValidDiagnosis · 第二道校验', () => {
  it('合法诊断原样返回（同一引用）', () => {
    const input = validDiagnosis();
    expect(toValidDiagnosis(input)).toBe(input);
  });

  it.each([null, undefined])('null/undefined → null（%j）', (raw) => {
    expect(toValidDiagnosis(raw as never)).toBeNull();
  });

  it.each(['invalid', 'timeout', 'http_error', 'not_ready'] as const)(
    'status=%s → null',
    (status) => {
      expect(toValidDiagnosis({ ...validDiagnosis(), status } as LayaToolDiagnosis)).toBeNull();
    },
  );

  it('status=valid 但 failureClass 为 null → null（防手造对象）', () => {
    expect(toValidDiagnosis({ ...validDiagnosis(), failureClass: null } as never)).toBeNull();
  });

  it('status=valid 但 failureClass 越界 → null', () => {
    expect(toValidDiagnosis({ ...validDiagnosis(), failureClass: 'bogus' } as never)).toBeNull();
  });

  it('status=valid 但 alternativeCapability 为 null → null', () => {
    expect(
      toValidDiagnosis({ ...validDiagnosis(), alternativeCapability: null } as never),
    ).toBeNull();
  });

  it('status=valid 但 alternativeCapability 越界 → null', () => {
    expect(
      toValidDiagnosis({ ...validDiagnosis(), alternativeCapability: 'fly' } as never),
    ).toBeNull();
  });

  it('alternativeCapability=none 是合法的（不是 null）', () => {
    const result = toValidDiagnosis(validDiagnosis({ alternativeCapability: 'none' }));
    expect(result).not.toBeNull();
    expect(result?.alternativeCapability).toBe('none');
  });
});

describe('normalizeAlternativeToolName · 替代工具名校验', () => {
  it('正常工具名原样返回', () => {
    expect(normalizeAlternativeToolName('write', 'read')).toBe('write');
  });

  it('两侧空白被 trim', () => {
    expect(normalizeAlternativeToolName('  write  ', 'read')).toBe('write');
  });

  it.each([null, undefined, 42, {}, []])('非字符串 → null（%j）', (raw) => {
    expect(normalizeAlternativeToolName(raw, 'read')).toBeNull();
  });

  it.each(['', '   ', '\t\n'])('空白 → null（%j）', (raw) => {
    expect(normalizeAlternativeToolName(raw, 'read')).toBeNull();
  });

  it('与失败工具相同（大小写不敏感）→ null', () => {
    expect(normalizeAlternativeToolName('read', 'read')).toBeNull();
    expect(normalizeAlternativeToolName('READ', 'read')).toBeNull();
    expect(normalizeAlternativeToolName('  Read  ', ' read ')).toBeNull();
  });

  it('含控制字符 → null（防止不可见字符进判词）', () => {
    expect(normalizeAlternativeToolName('write\u0000', 'read')).toBeNull();
    expect(normalizeAlternativeToolName('wri\u001fte', 'read')).toBeNull();
    expect(normalizeAlternativeToolName('write\u007f', 'read')).toBeNull();
  });

  it('含普通 Unicode / 下划线 / 连字符 → 保留', () => {
    expect(normalizeAlternativeToolName('web_search', 'read')).toBe('web_search');
    expect(normalizeAlternativeToolName('mcp-server__tool', 'read')).toBe('mcp-server__tool');
    expect(normalizeAlternativeToolName('工具', 'read')).toBe('工具');
  });
});

describe('buildLayaToolFailureFeedback · 话术合成', () => {
  const baseInput = {
    toolName: 'read',
    repeats: 5,
    identicalCallRepeats: 5,
    failureText: 'ENOENT: no such file or directory',
  };

  it('事实陈述与 buildRepeatedToolFailureFeedback 逐字一致', () => {
    // 这三句是既有模板的原文，改动它们等于改变回退路径的语义。
    const out = buildLayaToolFailureFeedback(baseInput, validDiagnosis());
    expect(out).toContain(
      '[system] The tool `read` has now returned the same failure 5 times in a row in this turn.',
    );
    expect(out).toContain(
      'The last 5 of those calls used byte-identical arguments, so repeating the call cannot help.',
    );
    expect(out).toContain(
      'Decide explicitly how to proceed: retry with different arguments, switch to another tool, or report this step as failed and say why.',
    );
    expect(out).toContain('Do not issue that same call again — it will produce this same error.');
  });

  it('增量：类别 playbook 出现在判词里', () => {
    const out = buildLayaToolFailureFeedback(baseInput, validDiagnosis());
    expect(out).toContain(FAILURE_CLASS_PLAYBOOK.missing_prerequisite);
  });

  it('增量：替代工具名出现在判词里', () => {
    const out = buildLayaToolFailureFeedback(baseInput, validDiagnosis(), 'write');
    expect(out).toContain('A likely alternative is `write`.');
  });

  it('未命中替代工具 → 该行整体消失（不留空行）', () => {
    const out = buildLayaToolFailureFeedback(baseInput, validDiagnosis(), null);
    expect(out).not.toContain('A likely alternative is');
    expect(out).not.toContain('\n\n');
  });

  it('替代工具名与失败工具相同 → 该行消失（推荐自己等于让模型重发）', () => {
    const out = buildLayaToolFailureFeedback(baseInput, validDiagnosis(), 'read');
    expect(out).not.toContain('A likely alternative is');
  });

  it('identicalCallRepeats < 2 → 用「参数不同」那句', () => {
    const out = buildLayaToolFailureFeedback(
      { ...baseInput, identicalCallRepeats: 1 },
      validDiagnosis(),
    );
    expect(out).toContain(
      'Those calls differ in their arguments, so the problem is not the exact call but something it depends on.',
    );
    expect(out).not.toContain('byte-identical arguments');
  });

  it('repeats=0 / NaN / 负数 → 归一到 1（不拼出「连续 0 次」）', () => {
    for (const repeats of [0, -3, Number.NaN, 1.5]) {
      const out = buildLayaToolFailureFeedback({ ...baseInput, repeats }, validDiagnosis());
      expect(out).toContain('the same failure 1 times in a row');
    }
  });

  it('failureText 截断到 300 字符', () => {
    const out = buildLayaToolFailureFeedback(
      { ...baseInput, failureText: 'x'.repeat(1000) },
      validDiagnosis(),
    );
    const previewLine = out.split('\n').find((line) => line.startsWith('Failure: '));
    expect(previewLine).toBe(`Failure: ${'x'.repeat(300)}`);
  });

  it('failureText 空白折叠成单行', () => {
    const out = buildLayaToolFailureFeedback(
      { ...baseInput, failureText: 'a\n\n  b\t c' },
      validDiagnosis(),
    );
    expect(out).toContain('Failure: a b c');
  });

  it('failureText 为空 → 不输出 Failure 行', () => {
    const out = buildLayaToolFailureFeedback({ ...baseInput, failureText: '' }, validDiagnosis());
    expect(out).not.toContain('Failure:');
  });

  it('每个失败类别都能合成（无 undefined 落进判词）', () => {
    for (const failureClass of TOOL_FAILURE_CLASSES) {
      const out = buildLayaToolFailureFeedback(baseInput, validDiagnosis({ failureClass }));
      expect(out).not.toContain('undefined');
      expect(out).toContain(FAILURE_CLASS_PLAYBOOK[failureClass]);
    }
  });
});
