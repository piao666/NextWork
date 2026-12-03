import { describe, expect, test } from 'vitest';

import { CoworkErrorI18nKey } from '../common/coworkErrorClassify';
import {
  DEFAULT_AGENT_TURN_TIMEOUT_SECONDS,
  isScheduledTaskTimeoutFailure,
} from './timeoutFailure';

/** 引擎 agentTurn 缺省安全上限（timeout-policy.ts 的 AGENT_TURN_SAFETY_TIMEOUT_MS）。 */
describe('isScheduledTaskTimeoutFailure', () => {
  test('LLM request timed out + duration 贴上限 → 超时（BUG-004 形态①：原文直报）', () => {
    // 现场：job cc902030，2026-10-15 08:21:44，durationMs 1005428 vs timeoutSeconds 1000。
    expect(
      isScheduledTaskTimeoutFailure({
        lastError: 'LLM request timed out.',
        durationMs: 1_005_428,
        timeoutSeconds: 1000,
      }),
    ).toBe(true);
  });

  test('Agent couldn\'t generate a response + duration 贴上限 → 超时（BUG-004 形态②：引擎洗过的文案）', () => {
    // 现场：job d115b4f6，chat 出口把超时洗成这句 → 归类 ModelNoVisibleReply。
    expect(
      isScheduledTaskTimeoutFailure({
        lastError:
          '⚠️ Agent couldn\'t generate a response. Note: some tool actions may have '
          + 'already been executed — please verify before retrying.',
        durationMs: 1_005_484,
        timeoutSeconds: 1000,
      }),
    ).toBe(true);
  });

  test('duration 明显短于上限 → 不是超时（真空响应 / 快速失败归各自出口）', () => {
    // 现场对照：bug004-diag 同会话 08:06:01 起的正常轮，2~5 秒完成。
    expect(
      isScheduledTaskTimeoutFailure({
        lastError: '⚠️ Agent couldn\'t generate a response.',
        durationMs: 4_563,
        timeoutSeconds: 1000,
      }),
    ).toBe(false);
  });

  test('duration 贴上限但错误带明确成因 → 不是超时（各归各的钩子）', () => {
    // 欠费 / 模型不存在 / 上下文溢出 / 限流 / 断网各有出口，误判会烧 3 次无效重跑。
    expect(
      isScheduledTaskTimeoutFailure({
        lastError: 'Context overflow: prompt too large for the model.',
        durationMs: 1_000_000,
        timeoutSeconds: 1000,
      }),
    ).toBe(false);
    // 网络原文（引擎侧真实形态，classify=NetworkError）——注意「友好文案形态」的网络
    // 错误 classify 为 null，会按「说不出原因+触顶」判超时重跑：重跑对瞬时网络问题
    // 本来也是合理处置，不是误伤。
    expect(
      isScheduledTaskTimeoutFailure({
        lastError: 'fetch failed',
        durationMs: 1_000_000,
        timeoutSeconds: 1000,
      }),
    ).toBe(false);
    expect(
      isScheduledTaskTimeoutFailure({
        lastError: '403 用户额度不足, 剩余额度: ¥0.000000',
        durationMs: 1_000_000,
        timeoutSeconds: 1000,
      }),
    ).toBe(false);
  });

  test('没有 duration 证据 → 不判（文本被引擎洗过，宁缺勿错）', () => {
    expect(
      isScheduledTaskTimeoutFailure({
        lastError: 'LLM request timed out.',
        durationMs: null,
        timeoutSeconds: 1000,
      }),
    ).toBe(false);
    expect(
      isScheduledTaskTimeoutFailure({
        lastError: 'LLM request timed out.',
        durationMs: Number.NaN,
        timeoutSeconds: 1000,
      }),
    ).toBe(false);
  });

  test('timeoutSeconds 缺省走引擎 agentTurn 安全上限 60 分钟', () => {
    expect(
      isScheduledTaskTimeoutFailure({
        lastError: 'LLM request timed out.',
        durationMs: 3_601_000,
        timeoutSeconds: null,
      }),
    ).toBe(true);
    expect(
      isScheduledTaskTimeoutFailure({
        lastError: 'LLM request timed out.',
        durationMs: 3_400_000,
        timeoutSeconds: null,
      }),
    ).toBe(false);
    expect(DEFAULT_AGENT_TURN_TIMEOUT_SECONDS).toBe(3600);
  });

  test('容差吸收 finalize 时序差：duration 略低于上限也判超时', () => {
    // 容差 30s：引擎 endedAt - startedAt 在 abort 前后可有数秒级出入。
    expect(
      isScheduledTaskTimeoutFailure({
        lastError: `LLM request timed out.`,
        durationMs: 999_000_000 / 1000, // 999s，比 1000s 上限低 1s
        timeoutSeconds: 1000,
      }),
    ).toBe(true);
    expect(
      isScheduledTaskTimeoutFailure({
        lastError: 'LLM request timed out.',
        durationMs: 960_000, // 比上限低 40s，超出容差
        timeoutSeconds: 1000,
      }),
    ).toBe(false);
  });

  test('错误为空 → 不判', () => {
    expect(
      isScheduledTaskTimeoutFailure({
        lastError: '',
        durationMs: 1_005_000,
        timeoutSeconds: 1000,
      }),
    ).toBe(false);
    expect(
      isScheduledTaskTimeoutFailure({
        lastError: null,
        durationMs: 1_005_000,
        timeoutSeconds: 1000,
      }),
    ).toBe(false);
  });

  test('通用模板 LLM request failed + duration 触顶 → 判超时（引擎 failover 层的兜底模板）', () => {
    expect(
      isScheduledTaskTimeoutFailure({
        lastError: 'LLM request failed.',
        durationMs: 1_002_000,
        timeoutSeconds: 1000,
      }),
    ).toBe(true);
    expect(
      isScheduledTaskTimeoutFailure({
        lastError: 'LLM request failed.',
        durationMs: 300_000,
        timeoutSeconds: 1000,
      }),
    ).toBe(false);
  });

  test('timeoutSeconds ≤ 0（引擎语义=无上限）按缺省 60 分钟处理', () => {
    expect(
      isScheduledTaskTimeoutFailure({
        lastError: 'LLM request timed out.',
        durationMs: 3_601_000,
        timeoutSeconds: 0,
      }),
    ).toBe(true);
  });

  test('归类键与白名单一致（防止枚举值改动后静默漂移）', () => {
    // 白名单三键 + null。这里锁枚举值拼写。
    expect(CoworkErrorI18nKey.ModelResponseTimeout).toBe('coworkErrorModelResponseTimeout');
    expect(CoworkErrorI18nKey.ModelNoVisibleReply).toBe('coworkErrorModelNoVisibleReply');
    expect(CoworkErrorI18nKey.ModelRequestFailed).toBe('coworkErrorModelRequestFailed');
  });

  // proxy 证据（2026-11-05，端点关闭那一族）：本函数与三条同类钩子在
  // CronJobService.logAutoRetryDecision 里**并列**调用，靠这条排除把自己的领地
  // 让出来。判据不同源就会出现「日志 timedOut=true、钩子却按 modelUnavailable 动手」
  // —— 拿同一个跑不通的模型再跑一轮。
  test('proxy 给出「endpoint 关闭」/「预扣费不足」证据时让位给换模型闸', () => {
    const scrubbed = 'LLM request failed: provider rejected the request schema or tool payload.';
    // 不传证据：schema 模板归 RequestParameterInvalid，不在超时白名单里 → 本就不是超时。
    expect(
      isScheduledTaskTimeoutFailure({
        lastError: scrubbed,
        durationMs: 1_000_000,
        timeoutSeconds: 1000,
      }),
    ).toBe(false);
    // 传了证据也一样 —— 这里断言的是「不抢判」，不是「证据能翻成超时」。
    expect(
      isScheduledTaskTimeoutFailure({
        lastError: scrubbed,
        durationMs: 1_000_000,
        timeoutSeconds: 1000,
        evidence: { endpointClosed: true },
      }),
    ).toBe(false);
    // 真正会抢判的是引擎那句零区分度的兜底模板：不传证据时按「说不出原因+触顶」
    // 判超时；传了证据就必须让位。
    expect(
      isScheduledTaskTimeoutFailure({
        lastError: 'LLM request failed.',
        durationMs: 1_000_000,
        timeoutSeconds: 1000,
      }),
    ).toBe(true);
    expect(
      isScheduledTaskTimeoutFailure({
        lastError: 'LLM request failed.',
        durationMs: 1_000_000,
        timeoutSeconds: 1000,
        evidence: { endpointClosed: true },
      }),
    ).toBe(false);
    expect(
      isScheduledTaskTimeoutFailure({
        lastError: 'LLM request failed.',
        durationMs: 1_000_000,
        timeoutSeconds: 1000,
        evidence: { preDeductionShortOfBalance: true },
      }),
    ).toBe(false);
  });

  // 2026-12-01（诊断包 钉钉私聊 e9832650）：引擎启动看门狗掐掉一轮的原文归到
  // CronSetupTimeout 之后，本判据对它必须**逐字不变** —— 加规则前它 classify 为 null、
  // 靠 `key === null` 放行；加规则后靠白名单放行。两头的结论要一样，否则
  // logAutoRetryDecision 会从 `timedOut=false` 漂成别的值。
  test('引擎准备超时（CronSetupTimeout）：判据与它 classify 为 null 时逐字一致', () => {
    const setupTimeout = 'cron: isolated agent setup timed out before runner start';
    // 现场形态：duration 60s，远小于缺省 3600s 上限 → 时长闸直接否，不判超时
    // （主进程日志原话 `timedOut=false … lastErrorReason=timeout`，无人接手自动重试）。
    expect(
      isScheduledTaskTimeoutFailure({
        lastError: setupTimeout,
        durationMs: 60_347,
        timeoutSeconds: null,
      }),
    ).toBe(false);
    // 白名单锁：把时长抬到贴上限，结论必须与「classify 为 null 的同类原文」相同
    // —— 都是 true。少了 TIMEOUT_ERROR_KEYS 里那一项，这里会变 false（行为漂移）。
    const atLimit = { durationMs: 1_005_428, timeoutSeconds: 1000 };
    expect(isScheduledTaskTimeoutFailure({ lastError: setupTimeout, ...atLimit })).toBe(true);
    // 时长不足时仍然不判超时，不会因为进了白名单就变得更容易触发重跑。
    expect(
      isScheduledTaskTimeoutFailure({ lastError: setupTimeout, durationMs: 30_000, timeoutSeconds: 1000 }),
    ).toBe(false);
    // 没有 duration 证据 → 一律不判（与其它形态一致）。
    expect(
      isScheduledTaskTimeoutFailure({ lastError: setupTimeout, durationMs: null, timeoutSeconds: 1000 }),
    ).toBe(false);
  });
});
