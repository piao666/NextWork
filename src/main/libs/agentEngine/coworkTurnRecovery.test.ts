import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import {
  buildTurnRecoveryPrompt,
  isTurnRecoveryEligibleError,
  isTurnRecoveryEnabled,
  resolveTurnRecoveryDelayMs,
  resolveTurnRecoveryMaxSteps,
} from './coworkTurnRecovery';

/**
 * Turn-level error recovery rules (0918 外层兜底方案改动 B): a terminal
 * "LLM request failed." / stopReason=error turn re-drives on the same model,
 * with a per-session step cap as the loop guard. Locks the env switches and
 * the eligible/ineligible classification (mooncake case shape in, account
 * problems and user aborts out).
 */
describe('isTurnRecoveryEnabled / resolveTurnRecoveryMaxSteps 开关与步数', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
  });
  afterEach(() => {
    process.env = originalEnv;
  });

  test('默认开；COWORK_TURN_RECOVERY=0 一键回退', () => {
    delete process.env.COWORK_TURN_RECOVERY;
    expect(isTurnRecoveryEnabled()).toBe(true);
    process.env.COWORK_TURN_RECOVERY = '0';
    expect(isTurnRecoveryEnabled()).toBe(false);
  });

  test('步数默认 2；env 数值覆盖；非数值回默认', () => {
    delete process.env.COWORK_TURN_RECOVERY_MAX_STEPS;
    expect(resolveTurnRecoveryMaxSteps()).toBe(2);
    process.env.COWORK_TURN_RECOVERY_MAX_STEPS = '5';
    expect(resolveTurnRecoveryMaxSteps()).toBe(5);
    process.env.COWORK_TURN_RECOVERY_MAX_STEPS = 'abc';
    expect(resolveTurnRecoveryMaxSteps()).toBe(2);
    process.env.COWORK_TURN_RECOVERY_MAX_STEPS = '-1';
    expect(resolveTurnRecoveryMaxSteps()).toBe(2);
    process.env.COWORK_TURN_RECOVERY_MAX_STEPS = '0';
    expect(resolveTurnRecoveryMaxSteps()).toBe(0);
  });
});

/**
 * 2026-10-09 反馈包 01a9b4bb：模型跑完 9 次工具调用、只差收尾时撞上 TPM 限流，
 * 而本模块原先**零延迟**地立刻同模型重驱 —— 分钟窗口还没过去，必然撞回同一堵墙。
 * 限流轮改成等窗口再重驱（auto 会话优先走 coworkAutoFailover 换模型，换不了才轮到
 * 这里）；其余形态一律 0，保持既有的「立刻重驱」语义不变。
 */
describe('resolveTurnRecoveryDelayMs 限流延迟重驱', () => {
  const originalEnv = process.env;
  const TPM = '⚠️ ⚠️ ⚠️ TPM (Tokens Per Minute) limit is exceeded for model: deepseek-v4.1-flash';

  beforeEach(() => {
    process.env = { ...originalEnv };
  });
  afterEach(() => {
    process.env = originalEnv;
  });

  test('限流 → 等窗口：默认 60s 起、随步数递增、封顶 5 分钟', () => {
    delete process.env.COWORK_TURN_RECOVERY_RATE_LIMIT_DELAY_MS;
    expect(resolveTurnRecoveryDelayMs({ errorMessage: TPM }, 1)).toBe(60_000);
    expect(resolveTurnRecoveryDelayMs({ errorMessage: TPM }, 2)).toBe(120_000);
    expect(resolveTurnRecoveryDelayMs({ errorMessage: TPM }, 99)).toBe(300_000);
  });

  test('非限流 → 0（立刻重驱的既有语义一个字都没改）', () => {
    delete process.env.COWORK_TURN_RECOVERY_RATE_LIMIT_DELAY_MS;
    expect(resolveTurnRecoveryDelayMs({ errorMessage: 'LLM request failed.' })).toBe(0);
    expect(resolveTurnRecoveryDelayMs({ stopReason: 'error' })).toBe(0);
    // 欠费不是限流：等多久都没用，不能拿它当限流去等。
    expect(resolveTurnRecoveryDelayMs({ errorMessage: '余额不足' })).toBe(0);
  });

  test('用户主动停止 → 0（防御，调用方本来就被 userAborted 挡住）', () => {
    expect(resolveTurnRecoveryDelayMs({ errorMessage: TPM, userAborted: true })).toBe(0);
  });

  test('env 覆盖基数；非数值 / 非正数回落默认', () => {
    process.env.COWORK_TURN_RECOVERY_RATE_LIMIT_DELAY_MS = '5000';
    expect(resolveTurnRecoveryDelayMs({ errorMessage: TPM }, 1)).toBe(5000);
    expect(resolveTurnRecoveryDelayMs({ errorMessage: TPM }, 3)).toBe(15_000);
    process.env.COWORK_TURN_RECOVERY_RATE_LIMIT_DELAY_MS = 'abc';
    expect(resolveTurnRecoveryDelayMs({ errorMessage: TPM }, 1)).toBe(60_000);
    process.env.COWORK_TURN_RECOVERY_RATE_LIMIT_DELAY_MS = '0';
    expect(resolveTurnRecoveryDelayMs({ errorMessage: TPM }, 1)).toBe(60_000);
  });
});

describe('isTurnRecoveryEligibleError 可恢复错误判定', () => {
  test('月饼案例形态："LLM request failed." → 可恢复', () => {
    expect(isTurnRecoveryEligibleError({ errorMessage: 'LLM request failed.' })).toBe(true);
    // 带前后缀的翻译变体也算
    expect(isTurnRecoveryEligibleError({
      errorMessage: 'Provider error: LLM request failed. (turn 3)',
    })).toBe(true);
  });

  test('stopReason=error → 可恢复（无错误文本时的兜底形态）', () => {
    expect(isTurnRecoveryEligibleError({ stopReason: 'error' })).toBe(true);
    expect(isTurnRecoveryEligibleError({ errorMessage: '', stopReason: 'error' })).toBe(true);
  });

  test('用户主动停止 → 不可恢复', () => {
    expect(isTurnRecoveryEligibleError({
      errorMessage: 'LLM request failed.',
      userAborted: true,
    })).toBe(false);
    expect(isTurnRecoveryEligibleError({ stopReason: 'error', userAborted: true })).toBe(false);
  });

  test('配额/登录/鉴权类 → 不可恢复（重试无意义，走各自文案体系）', () => {
    expect(isTurnRecoveryEligibleError({ errorMessage: 'Quota exceeded for this account' })).toBe(false);
    expect(isTurnRecoveryEligibleError({ errorMessage: 'billing: insufficient balance' })).toBe(false);
    expect(isTurnRecoveryEligibleError({ errorMessage: '401 Unauthorized' })).toBe(false);
    expect(isTurnRecoveryEligibleError({ errorMessage: '账号配额不足' })).toBe(false);
    expect(isTurnRecoveryEligibleError({ errorMessage: '请先登录' })).toBe(false);
  });

  test('其他非 error 停止形态 → 不可恢复', () => {
    expect(isTurnRecoveryEligibleError({ stopReason: 'length' })).toBe(false);
    expect(isTurnRecoveryEligibleError({ stopReason: 'aborted' })).toBe(false);
    expect(isTurnRecoveryEligibleError({})).toBe(false);
    expect(isTurnRecoveryEligibleError({ errorMessage: 'some random failure' })).toBe(false);
  });

  // 引擎对「这个账号拿不到这个模型」的判定（模型被上游下架时出现）。重试必然
  // 同样失败，重驱只会让用户以为任务还在跑；用户要求模型报错就当场停下
  // （2026-09-22）。
  test('模型不可用（model not allowed）→ 不可恢复，任务立即停', () => {
    expect(isTurnRecoveryEligibleError({
      errorMessage: 'model not allowed: 企业AI工作台/qwen3.6-flash',
      stopReason: 'error',
    })).toBe(false);
    expect(isTurnRecoveryEligibleError({
      errorMessage: 'Model not allowed: lobsterai-server/deepseek-v4-pro',
      stopReason: 'error',
    })).toBe(false);
  });
});

describe('buildTurnRecoveryPrompt 恢复提示', () => {
  test('带"从中断处继续"语义与原始任务要求', () => {
    const prompt = buildTurnRecoveryPrompt('统计今年销量比较好的月饼品牌，以pdf的形式给我');
    expect(prompt).toContain('从中断处继续');
    expect(prompt).toContain('不要重复');
    expect(prompt).toContain('统计今年销量比较好的月饼品牌');
  });

  test('空原始 prompt 也能生成有效恢复提示', () => {
    const prompt = buildTurnRecoveryPrompt('');
    expect(prompt).toContain('从中断处继续');
    expect(prompt).not.toContain('原始任务要求');
  });
});
