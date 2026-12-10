import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import {
  buildTurnRecoveryDirective,
  classifyTurnRetryFailure,
  extractCanvasEmbedReferences,
  extractUnbackedWriteClaimFileNames,
  findDanglingCanvasEmbedRefs,
  hasSameNormalizedEnding,
  isOfflineNetworkFailure,
  isRepeatOfDeferredPromiseHop,
  isTurnRecoveryEnabled,
  looksLikeDeferredExecutionPromise,
  looksLikeMidSentenceTruncation,
  looksLikeRawSvgInFinalText,
  looksLikeUnbackedFileWriteClaim,
  midSentenceTruncationFingerprint,
  resolveTurnRecoveryDelayMs,
  resolveTurnRecoveryMaxSteps,
  resolveTurnRetryBackoffMs,
  resolveTurnRetryDelayMs,
  resolveTurnRetryMaxAttemptsPerModel,
  resolveTurnRetryPlan,
} from './coworkTurnRecovery';

/**
 * auto 报错重试预算（2026-10-14 用户口径：「auto 模式，如果 fallback，任何报错
 * 尝试三次，自动切换其他模型」「非 auto 模式不要重试」）。
 *
 * 本文件锁三件事：① 两个 env 开关与三个预算常量；② 失败归类（账号类停 / 模型类
 * 直接换 / 其余重试）；③ 决策矩阵「先重试 3 次、用尽再换模型」的顺序与边界。
 */
describe('开关与预算常量', () => {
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

  test('会话级总步数默认 6；env 数值覆盖；非数值回默认', () => {
    delete process.env.COWORK_TURN_RECOVERY_MAX_STEPS;
    expect(resolveTurnRecoveryMaxSteps()).toBe(6);
    process.env.COWORK_TURN_RECOVERY_MAX_STEPS = '9';
    expect(resolveTurnRecoveryMaxSteps()).toBe(9);
    process.env.COWORK_TURN_RECOVERY_MAX_STEPS = 'abc';
    expect(resolveTurnRecoveryMaxSteps()).toBe(6);
    process.env.COWORK_TURN_RECOVERY_MAX_STEPS = '-1';
    expect(resolveTurnRecoveryMaxSteps()).toBe(6);
    process.env.COWORK_TURN_RECOVERY_MAX_STEPS = '0';
    expect(resolveTurnRecoveryMaxSteps()).toBe(0);
  });

  test('每模型重试上限默认 3（需求原话的「三次」）；env 数值覆盖', () => {
    delete process.env.COWORK_TURN_RETRY_MAX_ATTEMPTS_PER_MODEL;
    expect(resolveTurnRetryMaxAttemptsPerModel()).toBe(3);
    process.env.COWORK_TURN_RETRY_MAX_ATTEMPTS_PER_MODEL = '1';
    expect(resolveTurnRetryMaxAttemptsPerModel()).toBe(1);
    process.env.COWORK_TURN_RETRY_MAX_ATTEMPTS_PER_MODEL = 'abc';
    expect(resolveTurnRetryMaxAttemptsPerModel()).toBe(3);
  });

  test('普通报错退避：1s / 2s / 4s，封顶 30s；env 覆盖基数', () => {
    delete process.env.COWORK_TURN_RETRY_BACKOFF_MS;
    expect(resolveTurnRetryBackoffMs(1)).toBe(1_000);
    expect(resolveTurnRetryBackoffMs(2)).toBe(2_000);
    expect(resolveTurnRetryBackoffMs(3)).toBe(4_000);
    expect(resolveTurnRetryBackoffMs(99)).toBe(30_000);
    process.env.COWORK_TURN_RETRY_BACKOFF_MS = '500';
    expect(resolveTurnRetryBackoffMs(1)).toBe(500);
    expect(resolveTurnRetryBackoffMs(2)).toBe(1_000);
    process.env.COWORK_TURN_RETRY_BACKOFF_MS = 'abc';
    expect(resolveTurnRetryBackoffMs(1)).toBe(1_000);
  });
});

/**
 * 2026-10-09 反馈包 01a9b4bb：模型跑完 9 次工具调用、只差收尾时撞上 TPM 限流，
 * 零延迟地立刻同模型重驱 —— 分钟窗口还没过去，必然撞回同一堵墙。限流轮改成等窗口
 * 再重驱（2026-10-14 起这条等待终于排到了正确的位置：先等窗口重试，用尽才换模型）。
 */
describe('resolveTurnRecoveryDelayMs 限流等待', () => {
  const originalEnv = process.env;
  const TPM = '⚠️ ⚠️ ⚠️ TPM (Tokens Per Minute) limit is exceeded for model: deepseek-v4.1-flash';

  beforeEach(() => {
    process.env = { ...originalEnv };
  });
  afterEach(() => {
    process.env = originalEnv;
  });

  test('限流 → 等窗口：默认 60s 起、随重试次数递增、封顶 5 分钟', () => {
    delete process.env.COWORK_TURN_RECOVERY_RATE_LIMIT_DELAY_MS;
    expect(resolveTurnRecoveryDelayMs({ errorMessage: TPM }, 1)).toBe(60_000);
    expect(resolveTurnRecoveryDelayMs({ errorMessage: TPM }, 2)).toBe(120_000);
    expect(resolveTurnRecoveryDelayMs({ errorMessage: TPM }, 99)).toBe(300_000);
  });

  test('非限流 → 0（限流专用；普通报错走 resolveTurnRetryBackoffMs）', () => {
    delete process.env.COWORK_TURN_RECOVERY_RATE_LIMIT_DELAY_MS;
    expect(resolveTurnRecoveryDelayMs({ errorMessage: 'LLM request failed.' })).toBe(0);
    expect(resolveTurnRecoveryDelayMs({ stopReason: 'error' })).toBe(0);
    // 欠费不是限流：等多久都没用，不能拿它当限流去等。
    expect(resolveTurnRecoveryDelayMs({ errorMessage: '余额不足' })).toBe(0);
  });

  test('用户主动停止 → 0（防御，调用方本来就被 userAborted 挡住）', () => {
    expect(resolveTurnRecoveryDelayMs({ errorMessage: TPM, userAborted: true })).toBe(0);
  });

  // 结构化限流（2026-10-14 补）：有些限流的错误文本是一句通用兜底，判据只在
  // chat 载荷的 failoverReason / providerRuntimeFailureKind 里 —— 只看文本会退化成
  // 秒级退避，等于在分钟窗口里白等一次重试。
  test('结构化限流：failoverReason / providerRuntimeFailureKind=rate_limit 也等窗口', () => {
    expect(resolveTurnRecoveryDelayMs({ failoverReason: 'rate_limit' }, 1)).toBe(60_000);
    expect(resolveTurnRecoveryDelayMs({ providerRuntimeFailureKind: 'rate_limit' }, 2)).toBe(120_000);
    expect(resolveTurnRetryDelayMs({ failoverReason: 'rate_limit' }, 1)).toBe(60_000);
    // 结构化字段不是限流时仍是秒级退避，别把别的失败也拖成 60s。
    expect(resolveTurnRecoveryDelayMs({ failoverReason: 'server_error' }, 1)).toBe(0);
    expect(resolveTurnRetryDelayMs({ failoverReason: 'server_error' }, 1)).toBe(1_000);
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

describe('classifyTurnRetryFailure 失败归类', () => {
  test('月饼案例形态："LLM request failed." → retryable（范围大的那一类）', () => {
    expect(classifyTurnRetryFailure({ errorMessage: 'LLM request failed.' })).toBe('retryable');
    expect(classifyTurnRetryFailure({
      errorMessage: 'Provider error: LLM request failed. (turn 3)',
    })).toBe('retryable');
  });

  test('429 / 5xx / 未知文本 → retryable（G3：不再只认两种形态）', () => {
    expect(classifyTurnRetryFailure({
      errorMessage: '429 Too Many Requests: rate limit exceeded',
    })).toBe('retryable');
    expect(classifyTurnRetryFailure({ errorMessage: '502 Bad Gateway' })).toBe('retryable');
    expect(classifyTurnRetryFailure({ errorMessage: 'some random failure' })).toBe('retryable');
  });

  test('stopReason=error → retryable（无错误文本时的兜底形态）', () => {
    expect(classifyTurnRetryFailure({ stopReason: 'error' })).toBe('retryable');
    expect(classifyTurnRetryFailure({ errorMessage: '', stopReason: 'error' })).toBe('retryable');
  });

  // 2026-11-26 诊断包 ff852ae0：runaway 12 次连续失败没有轮级错误文本
  //（引擎本轮不报错，是工具结果流全部失败），不传这一位会判「形态未知」
  // 直接终态 —— 与 identicalToolCallLoop 同一个坑。
  test('连续工具失败（无轮级错误文本）→ retryable', () => {
    expect(classifyTurnRetryFailure({ consecutiveToolErrors: true })).toBe('retryable');
    expect(classifyTurnRetryFailure({ errorMessage: '', consecutiveToolErrors: true })).toBe('retryable');
  });

  test('用户主动停止 → null', () => {
    expect(classifyTurnRetryFailure({
      errorMessage: 'LLM request failed.',
      userAborted: true,
    })).toBeNull();
    expect(classifyTurnRetryFailure({ stopReason: 'error', userAborted: true })).toBeNull();
  });

  test('配额/登录/鉴权/欠费类 → account（重试与换模型都无意义）', () => {
    expect(classifyTurnRetryFailure({ errorMessage: 'Quota exceeded for this account' })).toBe('account');
    expect(classifyTurnRetryFailure({ errorMessage: 'billing: insufficient balance' })).toBe('account');
    expect(classifyTurnRetryFailure({ errorMessage: '401 Unauthorized' })).toBe('account');
    expect(classifyTurnRetryFailure({ errorMessage: '账号配额不足' })).toBe('account');
    expect(classifyTurnRetryFailure({ errorMessage: '请先登录' })).toBe('account');
  });

  // 「这个账号拿不到这个模型」（上游下架时出现）：重试必然同败，但换一个还在清单里
  // 的模型必解 —— 所以是「直接换」而不是「停」（D8 拆分）。
  test('模型不可用 → switch-now（直接换模型）', () => {
    expect(classifyTurnRetryFailure({
      errorMessage: 'model not allowed: 企业AI工作台/qwen3.6-flash',
      stopReason: 'error',
    })).toBe('switch-now');
    expect(classifyTurnRetryFailure({
      errorMessage: 'Unknown model: lobsterai-server/deepseek-v4.1-flash. Found '
        + 'agents.defaults.models["lobsterai-server/deepseek-v4.1-flash"], but no matching '
        + 'models.providers["lobsterai-server"].models[] entry.',
      stopReason: 'error',
    })).toBe('switch-now');
  });

  /**
   * 结构化判据（2026-10-14 补）。引擎在 chat 载荷里直接给的字段，比文本可靠 ——
   * 改看文本时**不能把这一路丢了**，否则 `providerRuntimeFailureKind=empty_response`
   * 这类没有可读错误文本的形态会掉进「不盲重试」的 null，白白丢掉换模型的机会。
   * 判据表与 coworkAutoFailover.ts 的「换模型必解」组一一对应。
   */
  test('结构化判据：failoverReason=server_error / overloaded → switch-now', () => {
    expect(classifyTurnRetryFailure({
      errorMessage: 'upstream exploded',
      failoverReason: 'server_error',
    })).toBe('switch-now');
    expect(classifyTurnRetryFailure({
      errorMessage: 'upstream exploded',
      failoverReason: 'overloaded',
    })).toBe('switch-now');
  });

  test('结构化判据：providerRuntimeFailureKind=empty_response / upstream_html → switch-now', () => {
    expect(classifyTurnRetryFailure({
      providerRuntimeFailureKind: 'empty_response',
    })).toBe('switch-now');
    expect(classifyTurnRetryFailure({
      errorMessage: 'Unexpected token < in JSON',
      providerRuntimeFailureKind: 'upstream_html',
    })).toBe('switch-now');
  });

  test('结构化判据：lobsterai-server + 403（后端下线该模型）→ switch-now', () => {
    expect(classifyTurnRetryFailure({
      errorMessage: '403 Forbidden',
      provider: 'lobsterai-server',
      httpCode: '403',
    })).toBe('switch-now');
    // 别的 provider 的 403 ≠ 模型被拿走（可能是账号权限），仍走重试。
    expect(classifyTurnRetryFailure({
      errorMessage: '403 Forbidden',
      provider: 'somewhere-else',
      httpCode: '403',
    })).toBe('retryable');
    // 同 provider 的非 403 也不在此列。
    expect(classifyTurnRetryFailure({
      errorMessage: '500 Internal Server Error',
      provider: 'lobsterai-server',
      httpCode: '500',
    })).toBe('retryable');
  });

  // 限流刻意**不进**「换模型必解」组：TPM 是按模型的分钟窗口，等窗口往往比换模型
  // 更快见效（2026-10-09 反馈包 01a9b4bb）。
  test('结构化判据：rate_limit 不算 switch-now，仍先重试', () => {
    expect(classifyTurnRetryFailure({
      errorMessage: 'TPM limit is exceeded',
      failoverReason: 'rate_limit',
    })).toBe('retryable');
  });

  // 归属纪律：账号类优先于结构化判据 —— 付费问题换模型也一样失败。
  test('结构化判据也压不过账号类：server_error 文本 + 余额不足 → account', () => {
    expect(classifyTurnRetryFailure({
      errorMessage: 'billing: insufficient balance',
      failoverReason: 'server_error',
    })).toBe('account');
  });

  test('非 error 停止形态 / 完全无错误信息 → null（不盲重试）', () => {
    expect(classifyTurnRetryFailure({ stopReason: 'length' })).toBeNull();
    expect(classifyTurnRetryFailure({ stopReason: 'aborted' })).toBeNull();
    expect(classifyTurnRetryFailure({})).toBeNull();
  });

  // 输出长度上限截断（2026-11-03 客户机 95223，用户口径「哪怕是继续也是咱自己重试」）：
  // 光有 stopReason=length 时上面那条仍是 null（既有行为不变，chat.error 出口不传形态位）；
  // 只有 chat.final 的 stoppedByIncomplete 出口显式传 outputLengthTruncated 才进重试集合。
  test('输出长度上限截断：带形态位 → retryable，光有 stopReason=length 仍为 null', () => {
    expect(classifyTurnRetryFailure({
      stopReason: 'length',
      outputLengthTruncated: true,
    })).toBe('retryable');
    // 没传形态位的旧调用点（chat.error 出口）行为保持不变。
    expect(classifyTurnRetryFailure({ stopReason: 'length' })).toBeNull();
  });

  // 上游把这个模型的 endpoint 关了（2026-11-05 客户机诊断包 058d3126，定时任务「菜品学习」）。
  // 现场：上游直回 `400 InvalidEndpoint.ClosedEndpoint`，引擎 failover 层把 400 一律洗成
  // `provider rejected the request schema or tool payload.` —— 光看文本判不出来，判据由
  // 调用方从 proxy 证据给出。不带形态位时它必须退回原本的判定（仍按文本走），
  // 这样没有 proxy 的调用点（以及 renderer 那几处纯文本调用）行为一字不差。
  test('上游 endpoint 关闭：带形态位 → switch-now，零重试直接换模型', () => {
    const scrubbed = 'LLM request failed: provider rejected the request schema or tool payload.';
    expect(classifyTurnRetryFailure({ errorMessage: scrubbed, endpointClosed: true }))
      .toBe('switch-now');
  });

  test('上游 endpoint 关闭：不传形态位时按原文本判（引擎合成模板 → retryable）', () => {
    const scrubbed = 'LLM request failed: provider rejected the request schema or tool payload.';
    expect(classifyTurnRetryFailure({ errorMessage: scrubbed })).toBe('retryable');
    // 显式 false 同理。
    expect(classifyTurnRetryFailure({ errorMessage: scrubbed, endpointClosed: false }))
      .toBe('retryable');
  });
});

describe('resolveTurnRetryPlan 先重试、后换模型', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.COWORK_TURN_RECOVERY_MAX_STEPS;
    delete process.env.COWORK_TURN_RETRY_MAX_ATTEMPTS_PER_MODEL;
    delete process.env.COWORK_TURN_RETRY_BACKOFF_MS;
    delete process.env.COWORK_TURN_RECOVERY_RATE_LIMIT_DELAY_MS;
  });
  afterEach(() => {
    process.env = originalEnv;
  });

  test('第一次失败 → 同模型重试第 1 次，普通报错退避 1s', () => {
    expect(resolveTurnRetryPlan({
      failure: 'retryable',
      errorMessage: 'LLM request failed.',
      sameModelAttempts: 0,
      totalStepsUsed: 0,
    })).toEqual({ action: 'retry-same-model', attempt: 1, maxAttempts: 3, delayMs: 1_000 });
  });

  test('第二次 / 第三次 → 退避 2s / 4s，三次用完才换模型（顺序是需求的核心）', () => {
    expect(resolveTurnRetryPlan({
      failure: 'retryable',
      errorMessage: 'LLM request failed.',
      sameModelAttempts: 1,
      totalStepsUsed: 1,
    })).toEqual({ action: 'retry-same-model', attempt: 2, maxAttempts: 3, delayMs: 2_000 });
    expect(resolveTurnRetryPlan({
      failure: 'retryable',
      errorMessage: 'LLM request failed.',
      sameModelAttempts: 2,
      totalStepsUsed: 2,
    })).toEqual({ action: 'retry-same-model', attempt: 3, maxAttempts: 3, delayMs: 4_000 });
    expect(resolveTurnRetryPlan({
      failure: 'retryable',
      errorMessage: 'LLM request failed.',
      sameModelAttempts: 3,
      totalStepsUsed: 3,
    })).toEqual({ action: 'switch-model', reason: 'attempts-exhausted' });
  });

  test('限流 → 等分钟窗口（60s 起随次数递增），不是秒级退避', () => {
    const TPM = '⚠️ ⚠️ ⚠️ TPM (Tokens Per Minute) limit is exceeded for model: deepseek-v4.1-flash';
    expect(resolveTurnRetryPlan({
      failure: 'retryable',
      errorMessage: TPM,
      sameModelAttempts: 0,
      totalStepsUsed: 0,
    })).toEqual({ action: 'retry-same-model', attempt: 1, maxAttempts: 3, delayMs: 60_000 });
    expect(resolveTurnRetryPlan({
      failure: 'retryable',
      errorMessage: TPM,
      sameModelAttempts: 1,
      totalStepsUsed: 1,
    })).toEqual({ action: 'retry-same-model', attempt: 2, maxAttempts: 3, delayMs: 120_000 });
  });

  // 2026-11-17（会话 263a0f10 / 4a1be10b 现场）：几何校验重驱独立预算 —— 每轮最多
  // 1 次（快速止损），不与普通错误的 3 次共享。第一次几何失败照常重试；重驱后的
  // 新 turn 带着计数 1，第二次几何失败直接 give-up(geometry-budget) 放行。
  test('几何校验重驱：第一次照常重试，第二次直接止损（独立预算 1 次）', () => {
    // 第一次几何失败（geometryRetryAttempts=0）→ 照常同模型重试。
    expect(resolveTurnRetryPlan({
      failure: 'retryable',
      canvasGeometryIssues: true,
      sameModelAttempts: 0,
      totalStepsUsed: 0,
      geometryRetryAttempts: 0,
    })).toEqual({ action: 'retry-same-model', attempt: 1, maxAttempts: 3, delayMs: 1_000 });
    // 重驱后仍不过（geometryRetryAttempts=1）→ give-up(geometry-budget)，不再烧预算。
    expect(resolveTurnRetryPlan({
      failure: 'retryable',
      canvasGeometryIssues: true,
      sameModelAttempts: 1,
      totalStepsUsed: 1,
      geometryRetryAttempts: 1,
    })).toEqual({ action: 'give-up', reason: 'geometry-budget' });
  });

  test('几何预算不影响普通错误：不带 canvasGeometryIssues 时照旧 3 次', () => {
    expect(resolveTurnRetryPlan({
      failure: 'retryable',
      errorMessage: 'LLM request failed.',
      sameModelAttempts: 1,
      totalStepsUsed: 1,
      geometryRetryAttempts: 1,
    })).toEqual({ action: 'retry-same-model', attempt: 2, maxAttempts: 3, delayMs: 2_000 });
  });

  test('账号类 → give-up(account)；不知形态 → give-up(not-eligible)', () => {
    expect(resolveTurnRetryPlan({
      failure: 'account',
      errorMessage: '余额不足',
      sameModelAttempts: 0,
      totalStepsUsed: 0,
    })).toEqual({ action: 'give-up', reason: 'account' });
    expect(resolveTurnRetryPlan({
      failure: null,
      sameModelAttempts: 0,
      totalStepsUsed: 0,
    })).toEqual({ action: 'give-up', reason: 'not-eligible' });
  });

  test('模型类 → 不重试，直接换', () => {
    expect(resolveTurnRetryPlan({
      failure: 'switch-now',
      errorMessage: 'model not allowed: x/y',
      sameModelAttempts: 0,
      totalStepsUsed: 0,
    })).toEqual({ action: 'switch-model', reason: 'switch-now' });
  });

  test('空响应 → 不重试，直接换（D5）', () => {
    expect(resolveTurnRetryPlan({
      failure: 'retryable',
      sameModelAttempts: 0,
      totalStepsUsed: 0,
      emptyResponse: true,
    })).toEqual({ action: 'switch-model', reason: 'empty-response' });
  });

  test('会话级总步数用尽 → give-up(total-budget)（防烧钱硬闸）', () => {
    expect(resolveTurnRetryPlan({
      failure: 'retryable',
      errorMessage: 'LLM request failed.',
      sameModelAttempts: 0,
      totalStepsUsed: 6,
    })).toEqual({ action: 'give-up', reason: 'total-budget' });
    // 换模型那一侧同样受总步数管。
    expect(resolveTurnRetryPlan({
      failure: 'switch-now',
      sameModelAttempts: 0,
      totalStepsUsed: 6,
    })).toEqual({ action: 'give-up', reason: 'total-budget' });
  });

  // 2026-11-10 起 timeout 不再自动传 switchAllowed=false（用户改判：auto 态任何
  // 报错用尽后换候选）；false 的生产来源只剩手选态。本用例钉的是纯函数机制本身。
  test('switchAllowed=false（手选态）→ 重试照做，用尽后不再换模型', () => {
    expect(resolveTurnRetryPlan({
      failure: 'retryable',
      errorMessage: 'LLM request timed out',
      sameModelAttempts: 0,
      totalStepsUsed: 0,
      switchAllowed: false,
    })).toMatchObject({ action: 'retry-same-model', attempt: 1 });
    expect(resolveTurnRetryPlan({
      failure: 'retryable',
      errorMessage: 'LLM request timed out',
      sameModelAttempts: 3,
      totalStepsUsed: 3,
      switchAllowed: false,
    })).toEqual({ action: 'give-up', reason: 'switch-not-allowed' });
  });

  test('env 放开总步数：候选链能跑多少步由它兜底', () => {
    process.env.COWORK_TURN_RECOVERY_MAX_STEPS = '3';
    expect(resolveTurnRetryPlan({
      failure: 'retryable',
      errorMessage: 'boo',
      sameModelAttempts: 2,
      totalStepsUsed: 3,
    })).toEqual({ action: 'give-up', reason: 'total-budget' });
  });
});

describe('buildTurnRecoveryDirective 恢复判词', () => {
  test('普通重驱：带"从中断处继续"语义，并声明不是用户发言', () => {
    const directive = buildTurnRecoveryDirective();
    expect(directive).toContain('从中断处继续');
    expect(directive).toContain('不要重复');
    expect(directive).toContain('不是用户发言');
  });

  test('判词不再内嵌原始任务（原话由 [Current user request] 段承载）', () => {
    const directive = buildTurnRecoveryDirective();
    expect(directive).not.toContain('原始任务要求');
  });

  test('同参数死循环判词点名工具与次数', () => {
    const directive = buildTurnRecoveryDirective({
      identicalToolCallLoop: { toolName: 'exec', repeats: 20 },
    });
    expect(directive).toContain('exec');
    expect(directive).toContain('20');
    expect(directive).toContain('必须换一条路');
  });

  // 2026-11-26 诊断包 ff852ae0：连续 12 次工具失败（参数各不相同）原本只硬停，
  // 拍板「中断这块换模型/换方式执行」后接线自愈链 —— 判词必须点名次数与
  // 末次失败原文，那是模型判断「服务坏了还是自己做错了」的唯一依据。
  test('连续工具失败判词点名次数与末次失败原文', () => {
    const directive = buildTurnRecoveryDirective({
      consecutiveToolErrors: {
        count: 12,
        lastFailureText: 'size is outside the model\'s pixel and aspect-ratio limits',
      },
    });
    expect(directive).toContain('连续失败了 12 次');
    expect(directive).toContain('size is outside');
    expect(directive).toContain('必须换一条路');
    expect(directive).toContain('不要继续重试');
  });

  test('连续工具失败判词无末次文本时不输出空失败段', () => {
    const directive = buildTurnRecoveryDirective({
      consecutiveToolErrors: { count: 12 },
    });
    expect(directive).toContain('连续失败了 12 次');
    expect(directive).not.toContain('最近一次的失败信息是：');
  });

  test('几何重驱带范围时只重画问题图，其余图复用原 embed', () => {
    const directive = buildTurnRecoveryDirective(undefined, {
      redrawCards: ['订单状态机（cv_bad）'],
      preservedCards: ['整体架构（cv_good1）', '订单趋势（cv_good2）'],
    });
    expect(directive).toContain('只有下列可视化卡片存在几何问题');
    expect(directive).toContain('订单状态机（cv_bad）');
    expect(directive).toContain('不要重新调用 `show_widget`');
    expect(directive).toContain('cv_good1');
    expect(directive).toContain('cv_good2');
    expect(directive).not.toContain('上一轮生成的可视化卡片已作废');
  });

  // 2026-12-02 诊断包 9f8daaf4：无思考通道的模型把 view.id 核对清单写在了最终正文开头。
  test('几何重驱要求正文不先列 view.id 清单', () => {
    const directive = buildTurnRecoveryDirective(undefined, {
      redrawCards: ['筛选链路（cv_bad）'],
      preservedCards: [],
    });
    expect(directive).toContain('不要先列 view.id 清单');
  });

  // 2026-11-23 会话 8d5b8fb1：几何重驱的判词被当成用户消息，模型思考里写出
  // 「用户要求重画微服务架构示意图」。锁死：几何重驱必须明说「不是用户反馈」，
  // 且不能沿用「因模型输出中断失败」的开头（那一轮其实正常完成了）。
  test('几何重驱明示是客户端自检而非用户反馈，且不谎称模型中断', () => {
    const directive = buildTurnRecoveryDirective(
      undefined,
      { redrawCards: ['微服务架构示意图（cv_x）'], preservedCards: [] },
      '1. 文字「发布事件」距线段不足 12px。',
    );
    expect(directive).toContain('客户端自检');
    expect(directive).toContain('不是用户反馈');
    expect(directive).not.toContain('模型输出中断');
    expect(directive).not.toContain('没有正常完成');
    expect(directive).toContain('文字「发布事件」距线段不足 12px');
  });
});

/**
 * 断网闸门（2026-10-28 诊断包 b2b0956d 断网测试现场）。
 *
 * 锁三件事：① **确定性链路码自证** —— 不必等 `isOnline()===false`（2026-10-28 真机
 * 短路验证证明「只挂 DNS」时它恒为 true，第一版闸门一次都没生效）；② 本机明确离线时
 * 放宽到整张网络表；③ 引擎把 DNS 失败说成 timeout（本现场就是
 * `errorKind/stopReason:"timeout"`）不影响判据 —— 它只读原文与结构化的 dns/proxy 两位。
 *
 * ⚠️ 用例 ② 曾经是「在线就一律放行」，那条口径已被真机推翻，别再改回去。
 */
describe('isOfflineNetworkFailure 断网闸门', () => {
  const offlineError = 'HTTP 503: Token proxy upstream error: ERR_NAME_NOT_RESOLVED';

  test('现场原文 + 本机离线 → 拦（一步预算都不烧）', () => {
    expect(isOfflineNetworkFailure({ errorMessage: offlineError }, false)).toBe(true);
    expect(isOfflineNetworkFailure(
      { errorMessage: 'net::ERR_INTERNET_DISCONNECTED' },
      false,
    )).toBe(true);
  });

  test('同样原文但本机在线 → 仍然拦（链路码自证，不看 isOnline）', () => {
    // 2026-10-28 真机短路验证：只挂 DNS 时 net.isOnline() 恒为 true，第一版
    // 「require isOnline=false」的闸门一次都没生效，6 步预算照旧烧光
    //（日志 reason=total-budget 而非 offline）。DNS 解析不出去时换任何模型解析的
    // 都是同一个 apiUrl 域名，重试必同败。
    expect(isOfflineNetworkFailure({ errorMessage: offlineError }, true)).toBe(true);
    expect(isOfflineNetworkFailure({ errorMessage: 'getaddrinfo ENOTFOUND api.x.com' }, true)).toBe(true);
    expect(isOfflineNetworkFailure({ errorMessage: 'EAI_AGAIN' }, true)).toBe(true);
    expect(isOfflineNetworkFailure({ errorMessage: 'connect ENETUNREACH 1.2.3.4:443' }, true)).toBe(true);
  });

  // 「连上了、然后出问题」这一类**不能**自证：ECONNREFUSED / ECONNRESET / ETIMEDOUT
  // 既可能是本机网络，也可能是上游那台机器自己挂了 / 正在重启 —— 后者重试是有效的
  //（本仓 1009 那次 `503 无可用渠道` 就是这么自愈的）。
  test('可疑但不定性的连接错误 + 本机在线 → 不拦，照旧走自愈链', () => {
    expect(isOfflineNetworkFailure({ errorMessage: 'connect ECONNREFUSED 127.0.0.1:443' }, true)).toBe(false);
    expect(isOfflineNetworkFailure({ errorMessage: 'socket hang up' }, true)).toBe(false);
    expect(isOfflineNetworkFailure({ errorMessage: 'undici UND_ERR_CONNECT_TIMEOUT' }, true)).toBe(false);
    // 本机明确离线时，这几种同样算「这条路不通」—— 那时连本机 proxy 都够不着。
    expect(isOfflineNetworkFailure({ errorMessage: 'connect ECONNREFUSED 127.0.0.1:443' }, false)).toBe(true);
  });

  test('本机离线但错误不是网络类 → 不拦（断网与这条失败无关）', () => {
    expect(isOfflineNetworkFailure(
      { errorMessage: 'HTTP 403: 用户额度不足, 剩余额度: ¥0.000000' },
      false,
    )).toBe(false);
    expect(isOfflineNetworkFailure({ errorMessage: '' }, false)).toBe(false);
    expect(isOfflineNetworkFailure({}, false)).toBe(false);
  });

  test('结构化的 dns / proxy 也算网络类（引擎点了名，原文常被换成通用模板）', () => {
    expect(isOfflineNetworkFailure(
      { errorMessage: 'LLM request failed.', providerRuntimeFailureKind: 'dns' },
      false,
    )).toBe(true);
    expect(isOfflineNetworkFailure(
      { errorMessage: 'LLM request failed.', providerRuntimeFailureKind: 'proxy' },
      false,
    )).toBe(true);
    // 不含网络原因的结构化数值照旧不拦
    expect(isOfflineNetworkFailure(
      { errorMessage: 'LLM request failed.', providerRuntimeFailureKind: 'empty_response' },
      false,
    )).toBe(false);
  });

  test('超时类文本不因离线被拦（它是模型没出字，不是路不通）', () => {
    expect(isOfflineNetworkFailure(
      { errorMessage: 'LLM idle timeout' },
      false,
    )).toBe(false);
  });
});

/**
 * 承诺句收尾判据（2026-10-22 线上 50 页 PPT 现场）。
 *
 * 这条判据刻意取窄 —— 误判会给一个**已经做完**的任务白追一轮，比漏判更伤。
 * 所以正例用现场原文，反例把「长收尾 + 完成态」「长收尾 + 纯解释」都钉住。
 */
describe('looksLikeDeferredExecutionPromise 承诺句收尾', () => {
  test('现场两段收尾都判为承诺句', () => {
    expect(looksLikeDeferredExecutionPromise(
      '由于时间关系，我先规划好，然后开始构建。让我先把蓝版整体解到新目录，以蓝版为基准工作。\n\n先解包蓝版。',
    )).toBe(true);
    expect(looksLikeDeferredExecutionPromise(
      '我来构造函数生成单个卡片 XML。让我写这个生成脚本。',
    )).toBe(true);
  });

  test('完成态总结不算承诺句', () => {
    expect(looksLikeDeferredExecutionPromise(
      '第24~40页的配色已全部改好，PPT 已打包完成，产物在 资料4/中企华智元系统_阶段汇报_蓝版.pptx。',
    )).toBe(false);
  });

  test('空文本与纯解释型收尾不算承诺句', () => {
    expect(looksLikeDeferredExecutionPromise('')).toBe(false);
    expect(looksLikeDeferredExecutionPromise('   ')).toBe(false);
    expect(looksLikeDeferredExecutionPromise(
      '这张表格一共 5 行 3 列，表头分别是目标层次、目标描述、验证方式。',
    )).toBe(false);
  });

  test('只看尾部窗口：承诺词出现在很早的位置不算', () => {
    const long = `让我先说明整体思路。${'补充说明。'.repeat(60)}`
      + '以上就是我对这份材料的全部理解，你确认后我再往下走。';
    expect(long.length).toBeGreaterThan(160);
    expect(looksLikeDeferredExecutionPromise(long)).toBe(false);
  });

  /**
   * 2026-10-28 客户机 TWT 现场（会话 2b336b16）：一轮 43 秒就答完的**正确**回答，
   * 因为最后一句「建议今天**先把**所需资料清单核对一遍」被吃成模型自述的承诺句，
   * 同模型重驱 3 次、同一段答案刷了 4 遍。
   *
   * 收窄口径：`先…` 必须在**句界之后**才算。下面这组用例把「面向用户的建议」与
   * 「模型自述」分开钉住，改动那条正则前先看这里。
   */
  test('面向用户的建议句不算承诺句（2026-10-28 现场原文）', () => {
    expect(looksLikeDeferredExecutionPromise(
      '不可以。资料不齐时不得上门。\n'
      + '依据现有规则：\n'
      + '禁止规则（A-FORBID-01）：资料不齐时不得上门。\n'
      + '技能步骤：首次上门前需先核对服务所需资料是否齐全，若不齐则不得上门。\n'
      + '建议今天先把所需资料清单核对一遍，补齐后再前往。',
    )).toBe(false);
    expect(looksLikeDeferredExecutionPromise(
      '建议您先看一下合同第 3 条，再决定要不要签。',
    )).toBe(false);
    // 「：」刻意不当句界 —— 主语仍是用户。
    expect(looksLikeDeferredExecutionPromise(
      '我的建议：先把清单核对一遍。',
    )).toBe(false);
    // 「，」同理。
    expect(looksLikeDeferredExecutionPromise(
      '这个问题的答案是不行，你可以先把资料补齐。',
    )).toBe(false);
  });

  test('句界之后的「先…」仍判为承诺句（模型自述形态）', () => {
    expect(looksLikeDeferredExecutionPromise(
      '好的，我按这个思路处理。\n\n先解包蓝版。',
    )).toBe(true);
    expect(looksLikeDeferredExecutionPromise(
      '蓝图已确认。先把页面骨架搭起来。',
    )).toBe(true);
  });

  /**
   * 2026-11-10 客户机 TWT 现场（会话 2813bd7c「什么是星枢」，qwen3.7-max）：
   * 答案完整正确、本轮带 exec 工具，但收尾是对用户的客套提议 ——「…直接发到
   * 这个对话里就行，我来帮你分析。」尾窗命中 `我来` ⇒ 同模型重驱 3 次（每次
   * 重驱又过路由分级切到 deepseek-v4-flash-0731），同一段答案刷了 3 遍。
   *
   * 收窄口径：命中承诺词的**句子**若同时带第二人称/条件式信号，是「面向用户的
   * 提议」而不是「只规划不动手」。改动 DEFERRED_PROMISE_USER_FACING_SIGNALS
   * 或逐句判定前先看这里。
   */
  test('面向用户的收尾客套不算承诺句（2026-11-10 现场原文）', () => {
    // 第一轮终稿（16:20:15，重驱的发起者）。
    expect(looksLikeDeferredExecutionPromise(
      '维婷，确认了一下：当前会话中**没有收到任何文件**，项目目录也是空的。\n\n'
      + '你可能是在另一个会话中上传过，或者还没发过来。如果你手边有《星枢智能体'
      + '工作平台产品白皮书》的文件，直接发到这个对话里就行，我来帮你分析。',
    )).toBe(false);
    // 第二轮终稿（16:20:35，重驱 1 的产物，收尾几乎复刻 ⇒ 连环命中）。
    expect(looksLikeDeferredExecutionPromise(
      '如果你手边有这份文件，直接拖到这个对话里发给我就行，我来帮你分析整理。'
      + '需要我这边先做别的，随时说。',
    )).toBe(false);
    // 条件式引导但无第二人称的客套，同口径排除。
    expect(looksLikeDeferredExecutionPromise(
      '如果还需要我整理其他内容，随时告诉我，接下来我会继续跟进。',
    )).toBe(false);
  });

  test('客套收窄不影响模型自述形态的判定', () => {
    // 句子里无第二人称/条件式 —— 仍是承诺句（10-22 现场正例复验）。
    expect(looksLikeDeferredExecutionPromise(
      '我来构造函数生成单个卡片 XML。让我写这个生成脚本。',
    )).toBe(true);
    expect(looksLikeDeferredExecutionPromise(
      '好的，我按这个思路处理。\n\n先解包蓝版。',
    )).toBe(true);
  });

  /**
   * 2026-11-26（客户机诊断包 9295564f「记住小张的喜好」）：判定文本的现场形态。
   * 整轮 canonical 131 字（history 回灌的整轮投影）尾窗里带着**工具调用前的过渡句**
   * 「用户明确要求记住，我来把这条偏好持久化保存。」—— memory_write 早已跑完、回复
   * 以完成态收尾，但过渡句的「我来」命中承诺词（句内无 你/您/条件词）⇒ 误判「只承诺
   * 不执行」⇒ re-drive ⇒「已经记住了」刷 2 遍。
   *
   * 文本侧两条形态都钉住：canonical 会命中（这是事实，改判据本身不修它），107 字
   * 最终回复段不命中（adapter 侧改用最终段做 probe 的依据就是这两行）。改
   * DEFERRED_PROMISE_MARKERS / probe 选择逻辑前先看这里与 adapter 21176 附近的注释。
   */
  test('1126 现场：工具前过渡句带「我来」，最终回复段不带', () => {
    // canonical 全文（131 字，含过渡句）—— 现状判 true，即误判的复现证据。
    expect(looksLikeDeferredExecutionPromise(
      '用户明确要求记住，我来把这条偏好持久化保存。\n\n已经记住了 ✅\n\n'
      + '**小张的喜好**：喜欢喝啤酒、吃炸鸡。\n\n我把它写进长期记忆了，以后你再提起'
      + '小张，我就能直接想起这个偏好，不用重新问。如果之后小张口味有变化，或者你'
      + '想补充其他关于小张的信息，随时告诉我更新就好。',
    )).toBe(true);
    // 最终回复段（107 字，syncFinal 的 canonicalSegmentText）—— probe 应取这段。
    expect(looksLikeDeferredExecutionPromise(
      '已经记住了 ✅\n\n**小张的喜好**：喜欢喝啤酒、吃炸鸡。\n\n我把它写进长期记忆了，'
      + '以后你再提起小张，我就能直接想起这个偏好，不用重新问。如果之后小张口味有'
      + '变化，或者你想补充其他关于小张的信息，随时告诉我更新就好。',
    )).toBe(false);
  });

  /**
   * 2026-12-09（Win 测试机诊断包 ed403ea7「课程一共40节，我完成了26节、学习中4节、
   * 还没开始10节，进度现在是什么情况？」，1.2.5，deepseek-v4.1-flash-1017）：同一份回答
   * 在界面出现 8 遍，末尾叠一条「这一轮自动续写几次仍未推进」。
   *
   * 回答完整，第三条要点是「**还有 10 节完全没开始，占四分之一，是接下来的主要工作量**」。
   * 这句的主语是「10 节课」，`接下来` 只是对用户陈述中的时间状语；但句内没有
   * 你/您/如果/一旦/的话 ⇒ 逐句排除放不过它 ⇒ 命中裸词 `接下来` ⇒ 判「只承诺不执行」
   * ⇒ 同模型重驱 3 次 + 换模型重驱 3 次，每次重驱都重画图、重写整段正文。
   *
   * 收窄口径：`接下来` / `下面我` 与「先…」同一句界口径 —— 只在**句首**（整段开头，
   * 或句读 / 换行之后）才算模型自述。「是接下来的主要工作量」「接下来的几天」里它在
   * 句中做定语，主语不是模型，不算。`让我|我来` 不变（它们自带第一人称）。
   *
   * 前三条是现场 8 份回答里措辞不同的三种收尾（每份都复刻了这一句，所以连环命中）；
   * 最后一条是对照：收尾客套「需要的话，我可以…」本身不触发。
   */
  test('1209 现场：「是接下来的主要工作量」不算承诺句（主语不是模型）', () => {
    const hits = [
      '**还有 10 节完全没开始，占四分之一**，是接下来主要的工作量'
      + '，建议把这 10 节按内容难度或考试占比排个顺序，先啃硬骨头，避免最后集中赶进度。\n'
      + '- 如果按每天 1–2 节的速度，剩下 14 节大约 **7–14 天**可以收尾；如果有截止日期，'
      + '可以用这个倒推一下剩余时间够不够。\n\n'
      + '需要的话，我可以帮你把剩余 10 节排成一个学习计划表。',
      '**还有 10 节完全没开始，占四分之一**，是接下来的主要工作量，建议按内容难度或'
      + '考核占比给这 10 节排个先后，先做难的部分，避免最后集中赶进度。\n'
      + '- 若按每天 1–2 节，剩余 14 节大约 **7–14 天**能收尾；有截止日期的话可以用这个'
      + '倒推剩余时间是否够用。\n\n'
      + '需要的话，我可以把剩余 10 节排成一份带日期的学习计划表。',
      '- 若按每天 1–2 节，剩余 14 节大约 **7–14 天**能收尾；有截止日期的话可以用这个'
      + '倒推剩余时间是否够用。\n\n'
      + '需要的话，我可以把剩余 10 节排成一份带日期的学习计划表。',
    ];
    for (const tail of hits) {
      expect(looksLikeDeferredExecutionPromise(tail)).toBe(false);
    }
  });

  test('句首的「接下来 / 下面我」仍判为承诺句（模型自述形态）', () => {
    expect(looksLikeDeferredExecutionPromise('表格已经列好。接下来我写第三部分的结论。')).toBe(true);
    expect(looksLikeDeferredExecutionPromise('数据核对完毕。\n\n下面我来补充图表。')).toBe(true);
    // 「先…」那条句界口径照旧。
    expect(looksLikeDeferredExecutionPromise('蓝图已确认。先把页面骨架搭起来。')).toBe(true);
  });
});

/**
 * 2026-12-09（诊断包 ed403ea7「课程进度」）：承诺句重驱后的重答是否是上一跳的复刻。
 * 判据与阈值取值依据见 isRepeatOfDeferredPromiseHop 的注释（改阈值前先看那里的实算）。
 */
describe('isRepeatOfDeferredPromiseHop 承诺句重驱的复刻判据', () => {
  /** 现场第 1 份回答（正文一字不差，卡片 id 取现场的）。 */
  const SITE_A = '## 课程进度\n\n'
    + '40 节课里已完成 26 节、学习中 4 节、还没开始 10 节，**整体进度 65%**，已经过了三分之二。\n\n'
    + '[embed ref="cv_94b90195c44947feab4bfd4a13108a27" title="课程学习进度（共40节）" height="380" /]\n\n'
    + '| 状态 | 节数 | 占比 |\n|---|---|---|\n| 已完成 | 26 节 | 65% |\n| 学习中 | 4 节 | 10% |\n'
    + '| 未开始 | 10 节 | 25% |\n| 合计 | 40 节 | 100% |\n\n**进度判断：**\n\n'
    + '- **已完成 65%**，进到后半程，剩下 14 节（学习中 4 节 + 未开始 10 节）还没收尾。\n'
    + '- **按“完成度”算 65%，按“已接触”算 75%**（26 + 4 节已在学），说明目前没有卡在某一节上，节奏算稳。\n'
    + '- **还有 10 节完全没开始，占四分之一**，是接下来主要的工作量。建议把这 10 节按内容难度或考试占比排个顺序，先啃硬骨头，避免最后集中赶进度。\n'
    + '- 如果按每天 1–2 节的速度，剩下 14 节大约 **7–14 天**可以收尾；如果有截止日期，可以用这个倒推一下剩余时间够不够。\n\n'
    + '需要的话，我可以帮你把剩余 10 节排成一个学习计划表。';
  /** 现场第 2 份：换了几个词、卡片重画（id 不同）。相邻重合度是全链最低的一跳。 */
  const SITE_B = '## 课程进度\n\n'
    + '40 节课程中已完成 26 节、学习中 4 节、还没开始 10 节，**整体进度 65%**，已经走了三分之二。\n\n'
    + '[embed ref="cv_4939db04558a4684834d255fc221a934" title="课程学习进度（共40节）" height="380" /]\n\n'
    + '| 状态 | 节数 | 占比 |\n|---|---|---|\n| 已完成 | 26 节 | 65% |\n| 学习中 | 4 节 | 10% |\n'
    + '| 未开始 | 10 节 | 25% |\n| 合计 | 40 节 | 100% |\n\n**进度判断：**\n\n'
    + '- **完成度 65%**，已进入后半程，剩余 14 节（学习中 4 节 + 未开始 10 节）尚未收尾。\n'
    + '- **按“完成度”算 65%，按“已接触”算 75%**（26 + 4 节已在学），说明目前没有卡在某一节上，节奏是稳的。\n'
    + '- **还有 10 节完全没开始，占四分之一**，是接下来的主要工作量。建议按内容难度或考核占比给这 10 节排个先后，先做难的部分，避免最后集中赶进度。\n'
    + '- 若按每天 1–2 节，剩余 14 节大约 **7–14 天**能收尾；有截止日期的话可以用这个倒推剩余时间是否够用。\n\n'
    + '需要的话，我可以把剩余 10 节排成一份学习计划表。';

  test('1209 现场：重画了图、换了几个词的重答算复刻', () => {
    // 全链重合度最低的一跳（实算 0.900）—— 阈值必须接得住它。
    expect(isRepeatOfDeferredPromiseHop(SITE_A, SITE_B)).toBe(true);
    // 逐字相同。
    expect(isRepeatOfDeferredPromiseHop(SITE_A, SITE_A)).toBe(true);
    // 只有卡片 id 不同（同一次回答、图重画了）。
    expect(isRepeatOfDeferredPromiseHop(
      SITE_A,
      SITE_A.replace('cv_94b90195c44947feab4bfd4a13108a27', 'cv_0b2aaaba332c416e981ad1189792aa39'),
    )).toBe(true);
  });

  test('对照：这一跳只重复了上一跳的收尾、没给出完整回答，不算复刻', () => {
    // 上一跳：完整回答 + 模型自述收尾。
    const previous = SITE_A + '\n\n接下来我把剩余 10 节排成学习计划表。';
    // 这一跳：模型把上一跳的收尾几句原样重复、再补一句新的，没有重新给出完整回答。
    // ⚠️ 它必须长过最短长度门槛（归一化后 98 字 > 60），否则函数在比对之前就返回 false，
    // 这条用例测到的就是长度门槛、而不是下面要钉的那一点。
    const tailOnly = '如果按每天 1–2 节的速度，剩下 14 节大约 **7–14 天**可以收尾；'
      + '如果有截止日期，可以用这个倒推一下剩余时间够不够。\n\n'
      + '需要的话，我可以帮你把剩余 10 节排成一个学习计划表。\n\n'
      + '接下来我把剩余 10 节排成学习计划表，先按每周 5 节来排。';
    expect(isRepeatOfDeferredPromiseHop(previous, tailOnly)).toBe(false);
    // 这条用例钉的是「比全文、不只比末尾窗口」：只比末尾时两边按较短一方取同样长的
    // 窗口，这一份与上一跳收尾的重合度是 0.918，会被误判成复刻并停手 —— 用户只得到
    // 几句收尾，没有完整回答。比全文时它只占上一跳的三分之一，重合度低 ⇒ 继续重驱。
  });

  test('对照：承诺后真的做出结果，不算复刻（10-22 PPT 形态必须仍被追上）', () => {
    const planning = '我继续处理。先把蓝版文件解包，作为新的工作基准。现在我有蓝版解包目录。'
      + '先仔细看 slide10 的完整 XML。让我先看一个现有圆角卡片 + 文本框的完整 XML 模板。'
      + '由于时间关系，我先规划好，然后开始构建。让我先把蓝版整体解到新目录。';
    const done = '蓝版已解包到工作目录。我核对了 slide10 的样式：圆角卡片 8px、标题 20pt。'
      + '第 24~40 页已按该样式改完，共 17 页，表格边框与原稿一致，图片位置未动。';
    expect(isRepeatOfDeferredPromiseHop(planning, done)).toBe(false);
  });

  test('对照：换个说法仍然只是在规划，不算复刻（继续重驱是对的）', () => {
    const planning = '我继续处理。先把蓝版文件解包，作为新的工作基准。现在我有蓝版解包目录。'
      + '先仔细看 slide10 的完整 XML。让我先看一个现有圆角卡片 + 文本框的完整 XML 模板。'
      + '由于时间关系，我先规划好，然后开始构建。让我先把蓝版整体解到新目录。';
    const rewordedPlanning = '蓝版已解包到工作目录。我先看 slide10 的完整 XML，然后依次处理第 24~40 页。'
      + '让我先读取第 24 页的内容，确认占位符的位置之后再动手修改。';
    expect(isRepeatOfDeferredPromiseHop(planning, rewordedPlanning)).toBe(false);
  });

  test('对照：同一段话回答不同问题、文本太短，都不算复刻', () => {
    // 同一会话里不同问题的两份回答（篇幅相近、结构相同，内容不同）。
    const a = '## 科室构成\n\n本周门诊共 2000 人，内科占近四成。\n\n| 科室 | 人数 | 占比 |\n'
      + '| 内科 | 760 | 38.0% |\n| 外科 | 480 | 24.0% |\n| 儿科 | 420 | 21.0% |\n| 其他 | 340 | 17.0% |';
    const b = '## 投诉原因构成\n\n本月投诉高度集中在两个方向。\n\n| 原因 | 占比 |\n'
      + '| 物流延迟 | 45% |\n| 商品问题 | 30% |\n| 客服态度 | 15% |\n| 其他 | 10% |';
    expect(isRepeatOfDeferredPromiseHop(a, b)).toBe(false);
    // 太短的文本没有区分度。
    expect(isRepeatOfDeferredPromiseHop('好的。', '好的。')).toBe(false);
    expect(isRepeatOfDeferredPromiseHop('', '')).toBe(false);
  });
});

/**
 * 「谎称已经落盘」（2026-10-29 客户机 23265 现场，会话 ed3e0f60）。
 *
 * 那一轮全程只用了 `web_search` / `web_fetch`，却在收尾里写「文件已保存至
 * C:\Users\23265\Desktop\NextWork\数据跨境流动规定_三类企业影响分析.md」——
 * 用户不追问，这份产物就永远不存在。引擎报 isError=false，只能由客户端判定。
 *
 * 与 `looksLikeDeferredExecutionPromise` 是**两条独立判据**（那条的完成态排除表刻意
 * 含 `已保存`，见 coworkTurnRecovery 里的长注释），所以正反例都要单独钉住。
 *
 * ⚠️ 这里测的只是**文本侧**。真判据 = 文本命中 ∧ 本轮零写盘工具调用，配与的那一半在
 * openclawRuntimeAdapter 的 hasTurnDiskWriteCapableToolCall —— 单看文本必然误伤
 * 「上一轮写的文件、这一轮复述位置」。
 */
describe('looksLikeUnbackedFileWriteClaim 谎称已落盘', () => {
  test('现场原文判为谎报形态（Windows 绝对路径 + 已保存至）', () => {
    expect(looksLikeUnbackedFileWriteClaim(
      '调研已完成，文件已保存至：`C:\\Users\\23265\\Desktop\\NextWork\\'
      + '数据跨境流动规定_三类企业影响分析.md`（约 1.4 万字）。',
    )).toBe(true);
  });

  test('相对文件名 + 落盘动词同样命中', () => {
    expect(looksLikeUnbackedFileWriteClaim(
      '以上内容已导出到 数据跨境流动规定_三类企业影响分析.md。',
    )).toBe(true);
    expect(looksLikeUnbackedFileWriteClaim(
      'I have saved to report.md for you.',
    )).toBe(true);
  });

  /** 反例一：只说「已保存」不给位置 —— 更像虚指的收工总结，不追。 */
  test('只说已保存、不给具体文件的不算', () => {
    expect(looksLikeUnbackedFileWriteClaim('以上内容已保存。')).toBe(false);
    expect(looksLikeUnbackedFileWriteClaim('分析结果已保存，随时可以继续追问。')).toBe(false);
  });

  /** 反例二：有路径但无落盘动词 —— 只是在引用文件，不是宣称写过。 */
  test('只提路径、没有落盘动词的不算', () => {
    expect(looksLikeUnbackedFileWriteClaim(
      '参考 C:\\Users\\23265\\Desktop\\NextWork\\资料4\\中企华智元系统_阶段汇报_蓝版.pptx 这一份。',
    )).toBe(false);
    expect(looksLikeUnbackedFileWriteClaim('详见 report.md 第三节。')).toBe(false);
  });

  /** 反例三：真写完的收工总结 —— 文本必然命中，靠调用点的工具记录放过。 */
  test('真写完的收工总结在文本侧同样命中（由调用点的工具记录兜住）', () => {
    // 这条断言的是「文本判据不负责区分真假」这个前提；它命中是**预期**，
    // 不是缺陷。别为了让它变 false 去收紧正则 —— 收紧只会漏掉真谎报。
    expect(looksLikeUnbackedFileWriteClaim(
      '已生成 C:\\Users\\23265\\Desktop\\NextWork\\报告.md，共 14786 字节。',
    )).toBe(true);
  });

  test('空文本与纯解释型收尾不算', () => {
    expect(looksLikeUnbackedFileWriteClaim('')).toBe(false);
    expect(looksLikeUnbackedFileWriteClaim('   ')).toBe(false);
    expect(looksLikeUnbackedFileWriteClaim(
      '这张表格一共 5 行 3 列，表头分别是目标层次、目标描述、验证方式。',
    )).toBe(false);
  });

  test('只看尾部窗口：落盘动词与路径出现在很早的位置不算', () => {
    const long = '文件已保存至 C:\\Users\\23265\\Desktop\\NextWork\\报告.md。'
      + '补充说明。'.repeat(60)
      + '以上就是全部内容，你可以继续追问细节。';
    expect(long.length).toBeGreaterThan(240);
    expect(looksLikeUnbackedFileWriteClaim(long)).toBe(false);
  });
});

describe('looksLikeRawSvgInFinalText 裸 SVG 进正文（2026-11-16 现场新增）', () => {
  test('现场原文判为裸 SVG 形态（<svg 开标签直接出现在正文）', () => {
    expect(looksLikeRawSvgInFinalText(
      '我来画订单状态机的流程图。\n\n## 订单状态流转\n\n订单从待支付开始。\n\n<svg width="100%" viewBox="0 0 340 410">',
    )).toBe(true);
  });

  test('代码块围栏里的 SVG 同样命中（无论哪种形态都说明没走 show_widget）', () => {
    expect(looksLikeRawSvgInFinalText(
      '流程图如下：\n```svg\n<svg viewBox="0 0 500 300">\n</svg>\n```',
    )).toBe(true);
  });

  /** 反例一：纯讨论 SVG 格式的文本 —— 单词 svg 不带开标签不算。 */
  test('纯讨论 SVG 格式（无开标签）不算', () => {
    expect(looksLikeRawSvgInFinalText('这张图用 SVG 格式输出，包含 5 个节点。')).toBe(false);
    expect(looksLikeRawSvgInFinalText('SVG 是一种矢量图形格式。')).toBe(false);
  });

  /** 反例二：闭合标签或属性引用不算（可能来自合法引用）。 */
  test('只有闭合标签或属性名引用不算', () => {
    expect(looksLikeRawSvgInFinalText('详见上文 </svg> 的结构。')).toBe(false);
    expect(looksLikeRawSvgInFinalText('viewBox 属性决定坐标系。')).toBe(false);
  });

  test('空文本不算', () => {
    expect(looksLikeRawSvgInFinalText('')).toBe(false);
    expect(looksLikeRawSvgInFinalText('   ')).toBe(false);
  });
});

/**
 * 正文 embed 悬空（2026-11-25 会话 5971c6c1「缅甸呢」）：模型零 show_widget 调用，
 * 正文却写了 `[embed ref="cv_placeholder" …]`，界面出 404 卡片。
 */
describe('悬空 canvas embed 判据（2026-11-25 现场新增）', () => {
  const REAL_ID = 'cv_e4dc9f6d70084292af00fc0eca1cce44';
  const baseContext = {
    turnViewIds: new Set<string>(),
    userTurnViewIds: new Set<string>(),
    turnAliases: new Set<string>(),
  };

  test('抽取：现场原文、url 形态、弯引号；跳过围栏与非 assistant_message target', () => {
    const text = [
      '## 结论',
      '[embed ref="cv_placeholder" title="缅甸分区最佳出行月份" height="340" /]',
      `[embed url="/__openclaw__/canvas/documents/${REAL_ID}/index.html" /]`,
      '[embed ref=“cv_curly” title=“弯引号” /]',
      '[embed ref="cv_panel" target="control_ui" /]',
      '```text\n[embed ref="cv_example" /]\n```',
    ].join('\n');
    expect(extractCanvasEmbedReferences(text)).toEqual([
      { ref: 'cv_placeholder', title: '缅甸分区最佳出行月份' },
      { ref: REAL_ID },
      { ref: 'cv_curly', title: '弯引号' },
    ]);
    expect(extractCanvasEmbedReferences('没有标记的正文')).toEqual([]);
  });

  test('裸 `[cv_…]`（诊断包 a61e84ae，丢了 embed 外壳）也算引用；编造 id、链接、围栏里的不算', () => {
    const text = [
      `以下是销量对比：\n\n[${REAL_ID}]\n\n从数据可以看出`,
      '[cv_placeholder]',
      `[${REAL_ID}](https://example.com)`,
      '```\n[cv_00000000000000000000000000000000]\n```',
    ].join('\n');
    expect(extractCanvasEmbedReferences(text)).toEqual([{ ref: REAL_ID }]);
    expect(findDanglingCanvasEmbedRefs(extractCanvasEmbedReferences(`[${REAL_ID}]`), {
      ...baseContext,
      turnViewIds: new Set([REAL_ID]),
    })).toEqual([]);
  });

  test('现场形态：本轮零 show_widget + 编造 ref → 悬空', () => {
    const refs = extractCanvasEmbedReferences('[embed ref="cv_placeholder" title="缅甸分区最佳出行月份" height="340" /]');
    expect(findDanglingCanvasEmbedRefs(refs, baseContext)).toEqual(['cv_placeholder']);
  });

  test('本轮 show_widget 返回的 view.id 不算悬空', () => {
    const refs = extractCanvasEmbedReferences(`[embed ref="${REAL_ID}" /]`);
    expect(findDanglingCanvasEmbedRefs(refs, {
      ...baseContext,
      turnViewIds: new Set([REAL_ID]),
    })).toEqual([]);
  });

  // 2026-12-08 诊断包 4e27a36c：数据平台那一轮零 show_widget，正文照抄上一轮的 view.id（文档在盘上）。
  test('跨轮引用：以前用户轮的 view.id 一律悬空；本用户轮几何重驱前那跳的 view.id 不算', () => {
    const refs = extractCanvasEmbedReferences(`[embed ref="${REAL_ID}" title="数据平台五层能力分层图" height="420" /]`);
    expect(findDanglingCanvasEmbedRefs(refs, baseContext)).toEqual([REAL_ID]);
    expect(findDanglingCanvasEmbedRefs(refs, { ...baseContext, userTurnViewIds: new Set([REAL_ID]) })).toEqual([]);
  });

  test('ref 或 title 命中本轮 show_widget 的 name/title 别名 → 不算（renderer 会映射）', () => {
    const aliases = new Set(['login_flow', '用户登录流程图']);
    expect(findDanglingCanvasEmbedRefs(
      extractCanvasEmbedReferences('[embed ref="login_flow" /]'),
      { ...baseContext, turnAliases: aliases },
    )).toEqual([]);
    expect(findDanglingCanvasEmbedRefs(
      extractCanvasEmbedReferences('[embed ref="whatever" title="用户登录流程图" /]'),
      { ...baseContext, turnAliases: aliases },
    )).toEqual([]);
  });

  // 2026-11-27 诊断包 050614b3：模型把 view.id 的 `aae` 抄成 `eaa`，盘上没有该文档。
  test('抄错几个字符的 view.id：能映射回本轮卡片 → 不算；离本轮卡片都远 → 仍悬空', () => {
    const realId = 'cv_00beba53ce064b52aae55466be63b30d';
    const typoId = 'cv_00beba53ce064b52eaa55466be63b30d';
    const refs = extractCanvasEmbedReferences(`[embed ref="${typoId}" height="300" /]`);
    expect(findDanglingCanvasEmbedRefs(refs, {
      ...baseContext,
      turnViewIds: new Set([realId, 'cv_a229caa730a648bf9ca63e1ed0f2cd53']),
    })).toEqual([]);
    // 抄错的是重驱前那跳的 view.id 也能映射回去。
    expect(findDanglingCanvasEmbedRefs(refs, {
      ...baseContext,
      userTurnViewIds: new Set([realId]),
    })).toEqual([]);
    expect(findDanglingCanvasEmbedRefs(refs, {
      ...baseContext,
      turnViewIds: new Set(['cv_a229caa730a648bf9ca63e1ed0f2cd53']),
    })).toEqual([typoId]);
  });

  test('悬空可重试，且重驱判词点名悬空的 ref', () => {
    expect(classifyTurnRetryFailure({ danglingCanvasEmbed: true })).toBe('retryable');
    const directive = buildTurnRecoveryDirective({ danglingCanvasEmbedRefs: ['cv_placeholder'] });
    expect(directive).toContain('`cv_placeholder`');
    expect(directive).toContain('show_widget');
    expect(buildTurnRecoveryDirective()).not.toContain('图没有生成');
  });

  // 2026-12-07：本轮生成了卡片、最终正文却为空。判词要点名卡片 id，并且不能带
  // 「卡片已作废、必须重画」—— 那会让模型把画好的图再画一遍。
  test('卡片已生成但正文为空：可重试，判词点名卡片 id 且不要求重画', () => {
    expect(classifyTurnRetryFailure({ unreferencedCanvasWidgets: true })).toBe('retryable');
    const viewId = 'cv_28d9766b7c0843fa937a953c8ee9ed13';
    const directive = buildTurnRecoveryDirective({ unreferencedCanvasWidgetIds: [viewId] });
    expect(directive).toContain('正文是空的');
    expect(directive).toContain(`\`${viewId}\``);
    expect(directive).toContain('不要重新调用 `show_widget`');
    expect(directive).toContain('卡片仍然有效');
    expect(directive).not.toContain('卡片已作废');
    expect(directive).toContain('禁止编造');
    // 其他重驱不受影响：默认判词仍要求重新出图，也不带「正文是空的」。
    const plain = buildTurnRecoveryDirective();
    expect(plain).toContain('卡片已作废');
    expect(plain).not.toContain('正文是空的');
  });

  // 2026-11-30 诊断包 ab1cc7b3：几何重驱那一轮零工具调用、正文照旧 embed 旧卡片。
  test('几何重驱没重画：可重试，判词点名「上一轮没有调用 show_widget」并带原几何反馈', () => {
    expect(classifyTurnRetryFailure({ missingGeometryRedraw: true })).toBe('retryable');
    const scope = { redrawCards: ['耳机筛选链路（cv_8532）'], preservedCards: [] };
    const directive = buildTurnRecoveryDirective({ missingGeometryRedraw: true }, scope, '1. 文字互相重叠');
    expect(directive).toContain('上一轮没有重画');
    expect(directive).toContain('耳机筛选链路（cv_8532）');
    expect(directive).toContain('1. 文字互相重叠');
    expect(buildTurnRecoveryDirective(undefined, scope, '1. 文字互相重叠')).not.toContain('上一轮没有重画');
  });
});

/**
 * 提取「谎称落盘」判据宣称的文件名（2026-11-18 治本）。提取出的 basename 交给
 * adapter 的 hasSessionWriteEvidenceForClaimedFile 去会话历史里核对写盘证据 ——
 * 这里只锁文本侧：1118 现场原文必须提到「产品调查-konikoni.md」（小写归一），
 * 反例（无落盘宣称/无扩展名）返回空数组让豁免不生效、行为退回判据原状。
 */
describe('extractUnbackedWriteClaimFileNames 宣称文件提取', () => {
  /** 1118 现场原文（模型完整回复的收尾替代建议，文件是上一轮真实 write 过的）。 */
  test('1118 现场：书名号包裹的 .md 文件名可提取（剥装饰、小写归一）', () => {
    const text = '该技能为加密内容，无法输出明文，我不能帮你逆向解析。\n\n'
      + '我能正常帮你做的是：\n'
      + '- 直接用这个技能完成产品调查并交付调查文档；\n'
      + '- 把已生成的《产品调查-KoniKoni.md》重新排版成 Word / PDF；\n'
      + '- 从零写一份原创的《产品调查方法论》，不涉及该技能内容。';
    expect(extractUnbackedWriteClaimFileNames(text))
      .toEqual(['产品调查-konikoni.md']);
  });

  test('Windows 绝对路径取 basename', () => {
    expect(extractUnbackedWriteClaimFileNames(
      '文件已保存至：`C:\\Users\\23265\\Desktop\\NextWork\\数据跨境流动规定_三类企业影响分析.md`。',
    )).toEqual(['数据跨境流动规定_三类企业影响分析.md']);
  });

  test('多文件宣称一次全提；正斜杠路径同样切 basename', () => {
    expect(extractUnbackedWriteClaimFileNames(
      '已生成 /tmp/a.md 与 report.xlsx，稍后导出 summary.pdf。',
    )).toEqual(['a.md', 'report.xlsx', 'summary.pdf']);
  });

  test('无扩展名 / 空文本返回空数组（豁免不生效，退回判据原状）', () => {
    expect(extractUnbackedWriteClaimFileNames('已生成最终成果，共三节。')).toEqual([]);
    expect(extractUnbackedWriteClaimFileNames('')).toEqual([]);
    expect(extractUnbackedWriteClaimFileNames('   ')).toEqual([]);
  });

  test('大写扩展名归一到小写（与布尔判据的 /i 口径一致）', () => {
    expect(extractUnbackedWriteClaimFileNames('已保存 Report.MD。')).toEqual(['report.md']);
  });
});
/**
 * 「半句截断」判据（2026-11-04 客户机 pleec 现场新增，2026-11-06 3232 现场补闸）。
 *
 * 1104 现场：零工具轮可见文本 91 字符停在「——这些是 LAP 没有」，stopReason=stop、
 * 无错误文本，上游断流却干净收流 —— 靠「末字符不是合法收尾」接住。
 * 1106 现场（会话 3feff769，kimi-k3）：完整答案以「⏰ 约 15 分钟开赛」收尾，
 * 末字「赛」是裸汉字，同一判据每轮自命中 → 重驱循环烧尽预算 → 弹中性提示、
 * 答案刷 4 遍。倒计时提醒句因此补成第三道误伤闸。
 *
 * 改动 COUNTDOWN_MARKERS 或 ACCEPTABLE_ENDINGS 之前先看这里：正例必须保持
 * 命中（上游断流形态没有其他信号），反例必须保持放过（完整答案白追一轮
 * 比漏判更伤）。
 */
describe('looksLikeMidSentenceTruncation 半句截断', () => {
  test('1104 现场两段半句残片都判为截断', () => {
    expect(looksLikeMidSentenceTruncation(
      '参照 LAP 的框架逻辑与视觉体系，设计渠道合作伙伴拓展手册（CPP）。'
      + '框架按渠道业务重构：伙伴开发漏斗、两类渠道权益对照、……——这些是 LAP 没有',
    )).toBe(true);
    expect(looksLikeMidSentenceTruncation(
      '上一轮回复被截断，文件还没落地——现在立即产出。写渠道',
    )).toBe(true);
  });

  /** 1106 现场原文：四轮完整答案的收尾，改前全部误命中（转录 seq 2966/2968/2970/2972）。 */
  test('1106 现场倒计时收尾不再判为截断', () => {
    expect(looksLikeMidSentenceTruncation(
      '**一句话：主推「平胜 3.80」，小注防「平平 7.20」，别碰「胜胜 1.98」。**\n\n⏰ 约 15 分钟开赛',
    )).toBe(false);
    expect(looksLikeMidSentenceTruncation(
      '其他两个：平平 7.20 可小注搏冷，胜胜 1.98 是低赔陷阱别碰。\n\n⏰ 13 分钟开赛',
    )).toBe(false);
    expect(looksLikeMidSentenceTruncation(
      '- **别碰：胜胜 1.98** — 市场最低赔是陷阱，悉尼没有这个半场就领先的进攻效率\n\n⏰ 约 15 分钟开赛',
    )).toBe(false);
  });

  test('常见倒计时提醒形态都算合法收尾', () => {
    expect(looksLikeMidSentenceTruncation('竞猜截止提醒 ⏰ 5 小时后截止')).toBe(false);
    expect(looksLikeMidSentenceTruncation('⏱ 20 minutes after start')).toBe(false);
    expect(looksLikeMidSentenceTruncation('直播预告：⏰ 3 天后开始直播')).toBe(false);
  });

  /** 反例闸不能过宽：裸数量词残片不带事件动词，仍按半句截断处理。 */
  test('裸数量词残片仍判为截断', () => {
    expect(looksLikeMidSentenceTruncation('比赛将在 15 分钟')).toBe(true);
    expect(looksLikeMidSentenceTruncation('剩下大约 20 分钟的时间')).toBe(true);
  });

  test('完成态标记与正常句读收尾不算截断', () => {
    expect(looksLikeMidSentenceTruncation('分析如下……以上就是全部结论')).toBe(false);
    expect(looksLikeMidSentenceTruncation('答案是不行。')).toBe(false);
    expect(looksLikeMidSentenceTruncation('')).toBe(false);
    expect(looksLikeMidSentenceTruncation('   ')).toBe(false);
  });

  /**
   * 2026-11-18（客户机 cmz1990，会话 e2d2ba58「V1.1研发」）：完成态排除从「尾窗
   * 全文」收窄到「末句」的现场依据。「已完成」是引述的状态名（门禁规则「待评审→
   * 已完成」），落在**前文**句子里；末句是承诺残片「先加数据表：」。旧判据在尾窗
   * 全文一扫就命中「已完成」，把这个截断形态当收工总结放走——整轮 118.7s 静默收工。
   * 完成态标记只该在**末句**里起排除作用：「收工总结丢了句号」那种形态的标记必然
   * 跟在正文末尾，不会隔着句界埋在前文。
   */
  test('1118 现场：前文引述的完成态不救末句残片，仍判为截断', () => {
    expect(looksLikeMidSentenceTruncation(
      '现在做 P0-4 交叉评审。设计要点已清楚：人工评审表 + 门禁（待评审→已完成需 '
      + 'approved 评审或 AI 验收通过）+ 交叉校验（评审人≠负责人）+ AI 预审复用现有验收对照。\n\n先加数据表：',
    )).toBe(true);
    // 引述完成态 + 逗号残片：同样是被收窄救回来的形态（「，」本身承诺还有下文）。
    expect(looksLikeMidSentenceTruncation(
      '上一轮说的「全部完成」只覆盖演示数据。正式表还没跑，现在开始',
    )).toBe(true);
  });

  /**
   * 2026-11-23（客户机 wutata，诊断包 4f69e645，会话 4f69e645「办理韩国5年签证」）：
   * 咨询类答案的惯例收尾是「来源：URL」，末字符落在 `/` 或数字上，四条完整答案
   * 因此被判半句截断、同模型重驱 3 次烧尽预算（答案刷 4 遍 + 中性提示）。
   * 正例必须放过；下面那条边界守住「URL 不是最后一段」的截断形态仍要命中。
   */
  test('1123 现场：以来源 URL 收尾不算半句截断', () => {
    expect(looksLikeMidSentenceTruncation(
      '可以代取。代取人带齐四样：委托书、代取人身份证、申请人身份证、回执单原件。'
      + '领取时间工作日 09:00–18:00。\n\n'
      + '来源：北京签证申请中心公告及附件 https://www.visaforkorea-bj.com/customercenter/faq/list/',
    )).toBe(false);
    expect(looksLikeMidSentenceTruncation(
      '是。官方通知原文要求照片为「申请日之前的 6 个月以内拍摄」。\n\n'
      + '来源：https://overseas.mofa.go.kr/cn-zh/brd/m_1210/view.do?seq=761586',
    )).toBe(false);
    // 边界：URL 后面还有正文 ⇒ 不是链接收尾，末字仍是裸汉字，照旧判截断。
    expect(looksLikeMidSentenceTruncation(
      '详见 https://www.visaforkorea-bj.com/customercenter/faq/list/ 然后继续',
    )).toBe(true);
  });

  /** 收窄的边界：完成态标记落在**末句**里，收工总结丢了句号的保护不缩水。 */
  test('完成态标记落在末句时排除照旧（收工总结丢句号形态）', () => {
    expect(looksLikeMidSentenceTruncation(
      '三个模块的调整均已提交。交付文件与校验记录全部完成',
    )).toBe(false);
    expect(looksLikeMidSentenceTruncation(
      '以上工作都做完了，附件已生成。以上就是全部结论',
    )).toBe(false);
  });

  /**
   * 2026-11-24（客户机 TWT，诊断包 5b09f7f6「画一个用户登录流程图」）：正文以
   * 「项尾不加句号」的 markdown 列表收尾，末字「程」被判半句截断 ⇒ 7 次重驱
   * （qwen ×3 → 换 kimi-k3.1-pro ×3，后者把思维链写进正文）。下面第一条是现场原文。
   */
  test('1124 现场：无句号风格列表收尾不算半句截断', () => {
    expect(looksLikeMidSentenceTruncation(
      '[embed ref="cv_7ddcccc092934ff2b82805d87fd8d2ad" title="用户登录流程图" height="480" /]\n\n'
      + '这是一个标准的用户登录流程图，涵盖了完整的登录验证链路：\n\n'
      + '- **主流程**：输入账号密码 → 验证格式 → 查询用户 → 验证密码 → 登录成功 → 跳转首页\n'
      + '- **异常分支**：格式错误、用户不存在、密码错误三种情况分别给出对应提示，'
      + '其中格式错误和密码错误会返回重新输入，用户不存在则终止流程',
    )).toBe(false);
    // 有序列表 + 兄弟项之间空行，同一风格。
    expect(looksLikeMidSentenceTruncation(
      '部署步骤：\n\n1. 拉取最新代码\n\n2. 安装依赖\n\n3. 执行构建脚本',
    )).toBe(false);
  });

  /** 第五道闸的边界：不满足「统一无句号风格」或末字承诺下文的，仍判截断。 */
  test('列表收尾的截断形态仍要命中', () => {
    // 兄弟项带句号、末项没有 ⇒ 风格不一致，末项是断在半路。
    expect(looksLikeMidSentenceTruncation(
      '要点如下：\n- 第一步先核对账号信息。\n- 第二步提交申请，等待审核通过后再去',
    )).toBe(true);
    // 单项列表没有风格参照。
    expect(looksLikeMidSentenceTruncation(
      '结论如下：\n- 当前方案在高并发下会出现连接池耗尽的问题，需要调整最大连接数和超时',
    )).toBe(true);
    // 末字是承诺下文的符号（「：」「，」「→」）。
    expect(looksLikeMidSentenceTruncation(
      '流程：\n- 输入账号\n- 校验密码 →',
    )).toBe(true);
    expect(looksLikeMidSentenceTruncation(
      '流程：\n- 输入账号\n- 校验密码，然后：',
    )).toBe(true);
    // 末行不是列表项（列表后又起了一段被掐的正文）。
    expect(looksLikeMidSentenceTruncation(
      '- 输入账号\n- 校验密码\n\n接下来我们看异常分支的处理逻辑',
    )).toBe(true);
  });

  /**
   * 2026-11-26（客户机诊断包 e729abdd，会话 e729abdd「小明最喜欢吃蛋糕」）：memory_search
   * 检索轮的收尾惯例是引擎标准来源引用行 `Source: MEMORY.md#L37-L42`（不带 http 前缀，
   * 1123 的 URL 闸接不住），末字符 `2` 是裸数字 ⇒ 判半句截断 ⇒ 每轮重驱复刻同款收尾
   * ⇒ 6 步预算烧尽，同一答案刷 7 遍（转录 21:16:13~21:16:54 七条终稿）。第一条是
   * 现场原文。
   */
  test('1126 现场：以本地记忆来源引用行收尾不算半句截断', () => {
    expect(looksLikeMidSentenceTruncation(
      'NUM-001 是**云平台项目的项目编号**，按你的说明，2025 年和 2026 年都用这一个编号。\n\n'
      + 'Source: MEMORY.md#L37-L42',
    )).toBe(false);
    // 中文标签 + 无链接的本地引用形态。
    expect(looksLikeMidSentenceTruncation(
      '查询结果如上，两个年份共用同一编号。\n\n来源：MEMORY.md#L37-L42',
    )).toBe(false);
    // 大小写不敏感（SOURCE:）。
    expect(looksLikeMidSentenceTruncation(
      '结论已经核对。\n\nSOURCE: MEMORY.md#L10',
    )).toBe(false);
    // 边界：引用行后还有正文 ⇒ 末行不是引用行，末字仍是裸汉字，照旧判截断。
    expect(looksLikeMidSentenceTruncation(
      'Source: MEMORY.md#L37-L42\n\n如果还有疑问可以继续',
    )).toBe(true);
    // 边界：冒号后没有内容的空标签行不放过（形态证据不足）。
    expect(looksLikeMidSentenceTruncation(
      '结论如上，详见下方\n\nSource:',
    )).toBe(true);
  });

  /**
   * 2026-11-27（客户机 ZSKJ，1.1.47，诊断包 7c6c7043「生成一张马尔代夫的照片」）：
   * 一级 bug（token 消耗）。引擎系统提示词规定媒体轮以 `MEDIA:<path>` 独占一行收尾
   * （path is not prose），chat.history 回灌后 canonical 全文末字符是 `.png` 的 `g`
   * ⇒ 判半句截断 ⇒ 重驱 ⇒ 模型再调一次 nextclaw_image_generate ⇒ 新收尾同款 ⇒
   * 再命中。要一张图给了两张（144325 / 144351），同一句回复刷 3 遍，每次重驱都是
   * 真实模型调用 + 真实图片生成计费。前一天 04995a2d「生成一张再海边玩水的照片」
   * 同形态（`图片已生成。\n\nMEDIA:D:\app\…png`），当时只修了谎报写盘闸没接住。
   * 前两条是两个现场的 `turn.currentText` 原文。
   */
  test('1127 现场：以媒体附件指令行 MEDIA: 收尾不算半句截断', () => {
    // 7c6c7043 现场原文（盘符反斜杠路径）。
    expect(looksLikeMidSentenceTruncation(
      '已为你生成一张马尔代夫海岛风光照片。\n\nMEDIA:D:\\app\\generated-image-20261127-144325-1.png',
    )).toBe(false);
    // 04995a2d 现场原文（正斜杠路径）。
    expect(looksLikeMidSentenceTruncation(
      '图片已生成，请查看下方附件。\n\nMEDIA:D:/app/generated-image-20261126-182839-1.png',
    )).toBe(false);
    // URL 形态（OSS 产物）：不靠 1123 的 URL 闸也能过（`MEDIA:https://…` 原本就被
    // URL 闸放过，这里钉住不回归）。
    expect(looksLikeMidSentenceTruncation(
      '视频已经生成好了。\n\nMEDIA:https://example.com/a/b.mp4',
    )).toBe(false);
    // 冒号两侧空白 / 小写：机器指令大小写不敏感。
    expect(looksLikeMidSentenceTruncation(
      '图片已生成。\n\nmedia : D:/app/a.jpeg',
    )).toBe(false);
    // 边界：MEDIA 行后面还有正文 ⇒ 末行不是指令行，末字仍是裸汉字，照旧判截断。
    expect(looksLikeMidSentenceTruncation(
      'MEDIA:D:/app/a.png\n\n如果还想换一种风格可以继续',
    )).toBe(true);
    // 边界：冒号后没有路径的空指令行不放过（形态证据不足）。
    expect(looksLikeMidSentenceTruncation(
      '图片已生成，见下方\n\nMEDIA:',
    )).toBe(true);
    // 边界：`MEDIA:` 埋在行中间（模型把指令写进了正文句子）不算指令行收尾。
    expect(looksLikeMidSentenceTruncation(
      '文件在 MEDIA:D:/app/a.png 这个位置，你可以打开看看效果',
    )).toBe(true);
  });

  /**
   * 2026-11-26（诊断包 03c3ece8「用折线图展示 1-12 月转化率」）：数据图正文的结论句收在
   * 数值单位 `%` 上，既不在合法收尾表里、也过不了无句号列表闸（末字不是文字/数字）⇒
   * 7 次重驱（qwen ×3 → kimi ×3）。下面第一条是现场原文。
   */
  test('1126 现场：以数值单位收尾不算半句截断', () => {
    expect(looksLikeMidSentenceTruncation(
      '以下是1-12月转化率的折线图：\n\n'
      + '[embed ref="cv_069a3b20d90d43559ad4cbbfc84e89eb" title="1-12月转化率趋势" height="320" /]\n\n'
      + '**趋势说明：**\n'
      + '- 全年转化率整体呈上升趋势，从1月的3.1%增长至12月的4.7%，提升了1.6个百分点\n'
      + '- 4月、7月、11月出现小幅回落，但随后均继续攀升\n'
      + '- 12月达到全年峰值4.7%',
    )).toBe(false);
    expect(looksLikeMidSentenceTruncation('本季度毛利率环比提升至 32.5％')).toBe(false);
    expect(looksLikeMidSentenceTruncation('今天北京最高气温预计达到 12℃')).toBe(false);
    expect(looksLikeMidSentenceTruncation('坡道的设计倾角应控制在 15°')).toBe(false);
    expect(looksLikeMidSentenceTruncation('出生率已经下降到 6.39‰')).toBe(false);
    // 边界：单位后面还有残片 ⇒ 末字是裸汉字，照旧判截断。
    expect(looksLikeMidSentenceTruncation('转化率达到 4.7% 之后我们再看')).toBe(true);
  });
});

describe('midSentenceTruncationFingerprint 复刻刹车指纹', () => {
  test('空白抖动不影响指纹，只取末尾 40 字符', () => {
    const ending = '- 4月、7月、11月出现小幅回落，但随后均继续攀升\n- 12月达到全年峰值4.7';
    expect(midSentenceTruncationFingerprint(`第一版前文\n\n${ending}`))
      .toBe(midSentenceTruncationFingerprint(`完全不同的第二版前文……\n${ending.replace('\n', '\n\n')}  \n`));
    expect(midSentenceTruncationFingerprint('x'.repeat(100) + '结尾')).toHaveLength(40);
  });

  test('断在不同位置的真截断指纹不同', () => {
    expect(midSentenceTruncationFingerprint('先加数据表'))
      .not.toBe(midSentenceTruncationFingerprint('先加数据表，再写'));
  });

  /**
   * 2026-11-27（诊断包 7c6c7043，一级 bug）：易变机器片段归一化。媒体轮每重驱一次
   * 模型就再生成一张图，收尾文件名的时间戳必变 —— 两次重驱的收尾分别是
   * `…generated-image-20261127-144325-1.png` / `…-144351-1.png`，指纹永不相等，
   * 刹车形同虚设，3 次模型重试全烧（每次都是真实图片生成计费）。
   */
  test('1127 现场：收尾里的时间戳 / 机器 id 不同不算断点不同', () => {
    // 现场两条 turn.currentText 的末行：时间戳 144325 vs 144351 ⇒ 同一收尾形态。
    expect(midSentenceTruncationFingerprint(
      '已为你生成一张马尔代夫海岛风光照片。 MEDIA:D:\\app\\generated-image-20261127-144325-1.png',
    )).toBe(midSentenceTruncationFingerprint(
      '已为你生成一张马尔代夫海岛风光照片。 MEDIA:D:\\app\\generated-image-20261127-144351-1.png',
    ));
    // 连续长数字：雪花 id / 请求号。
    expect(midSentenceTruncationFingerprint('下载链接 https://x.com/d/1795688956203/a'))
      .toBe(midSentenceTruncationFingerprint('下载链接 https://x.com/d/1795688977412/a'));
    // 十六进制机器 id：OSS 对象键 / 哈希（大小写不敏感）。
    expect(midSentenceTruncationFingerprint('附件哈希 7d94c736d9e6649b43ee 全部核对'))
      .toBe(midSentenceTruncationFingerprint('附件哈希 e0a16b3e624b87d49ee2 全部核对'));
  });

  test('1127 加固边界：短数字与骨架文字仍区分断点（不放宽刹车语义）', () => {
    // 短数字（年份 / 版本号 / 数值）原样保留：两个不同数值仍是不同断点。
    expect(midSentenceTruncationFingerprint('全年峰值 4.7'))
      .not.toBe(midSentenceTruncationFingerprint('全年峰值 4.9'));
    expect(midSentenceTruncationFingerprint('版本 2026.1'))
      .not.toBe(midSentenceTruncationFingerprint('版本 2026.2'));
    // 时间戳相同但骨架文字不同（断点真的挪了）⇒ 仍是不同指纹。
    expect(midSentenceTruncationFingerprint('图片已生成 MEDIA:D:\\app\\generated-image-20261127-144325-1.png'))
      .not.toBe(midSentenceTruncationFingerprint('图片已生成，另存为 MEDIA:D:\\app\\out-20261127-144325-1.png'));
    // 时间戳相同、扩展名不同 ⇒ 不同产物，仍是不同指纹。
    expect(midSentenceTruncationFingerprint('MEDIA:D:\\app\\generated-image-20261127-144325-1.png'))
      .not.toBe(midSentenceTruncationFingerprint('MEDIA:D:\\app\\generated-image-20261127-144325-1.mp4'));
    // 既有用例的短数字收尾不受归一化影响（4.7 不是 ≥8 位长数字）。
    expect(midSentenceTruncationFingerprint('- 12月达到全年峰值4.7'))
      .not.toBe(midSentenceTruncationFingerprint('- 12月达到全年峰值4.9'));
  });
});

describe('hasSameNormalizedEnding 同款收尾（复刻刹车第二判据，2026-12-04 诊断包 795683e4）', () => {
  /** 现场第 1 轮（qwen3.6-plus）：整篇无句读，末字「了」。 */
  const run1 = [
    '**《无痕》**', '', '窗纸微微鼓起', '又落回去', '案上的纸', '自己翻了一页', '', '——', '',
    '湖面起了一道细纹', '从这边', '到那边', '白鹭没有飞', '', '——', '',
    '铃声响过后', '铜舌还在晃', '一下', '一下', '', '——', '',
    '霜地上扫出几道痕', '像有人走过', '却没有脚印', '', '——', '',
    '烛火斜了', '墙上的影子', '拉长，又慢慢收回', '', '——', '',
    '芦苇倒向一边', '迟迟没有起身', '水面已经平了',
  ].join('\n');
  /** 现场第 2 轮（deepseek-v4.1-flash）：加了标点，换了词「不肯起身」，末尾多一道分隔线「—」。 */
  const run2 = [
    '**《无痕》**', '', '窗纸微微鼓起，', '又落回去。', '案上的纸，', '自己翻了一页。', '', '—', '',
    '湖面起了一道细纹，', '从这边，到那边。', '白鹭没有飞。', '', '—', '',
    '铃声响过之后，', '铜舌还在晃。', '一下。', '一下。', '', '—', '',
    '霜地上扫出几道痕，', '像有人走过，', '却没有脚印。', '', '—', '',
    '烛火斜了，', '墙上的影子拉长，', '又慢慢收回。', '', '—', '',
    '芦苇倒向一边，', '迟迟不肯起身。', '水面已经平了。', '', '—',
  ].join('\n');
  /** 现场第 3 轮（qwen3.6-plus）：与第 2 轮同款，仅末尾少一道分隔线、多了「。」。 */
  const run3 = run2.replace('\n\n—', '') + '。';

  test('1204 现场：重答一遍、换了词、标点不同 ⇒ 同款收尾（逐字指纹对不上也判相同）', () => {
    // 先坐实「逐字指纹确实刹不住」—— 否则本用例证明不了新判据的必要性。
    expect(midSentenceTruncationFingerprint(run1)).not.toBe(midSentenceTruncationFingerprint(run2));
    expect(midSentenceTruncationFingerprint(run1)).not.toBe(midSentenceTruncationFingerprint(run3));
    expect(hasSameNormalizedEnding(run1, run2)).toBe(true);
    expect(hasSameNormalizedEnding(run1, run3)).toBe(true);
    expect(hasSameNormalizedEnding(run2, run3)).toBe(true);
    // 对称性：调用点固定以 (上一轮, 本轮) 传参，但判据本身不应依赖顺序。
    expect(hasSameNormalizedEnding(run2, run1)).toBe(true);
  });

  test('真截断续写不被误刹：上一轮残片是本轮前缀、本轮末尾是新内容', () => {
    // 1103 现场：残片之后补全了后半句。
    expect(hasSameNormalizedEnding('……现在立即产出。写渠道', '……现在立即产出。写渠道清单，先列三类：')).toBe(false);
    // 1104 现场。
    expect(hasSameNormalizedEnding('……这些是 LAP 没有', '……这些是 LAP 没有的能力，需要自建。')).toBe(false);
    // 1118 现场（有工具轮，收在「先加数据表：」）。
    expect(hasSameNormalizedEnding(
      '……+ AI 预审复用现有验收对照。\n\n先加数据表：',
      '……先加数据表：users / roles / audit。',
    )).toBe(false);
    // 残片很短、续写补了长说明。
    expect(hasSameNormalizedEnding(
      '……这些是 LAP 没有',
      '……这些是 LAP 没有的能力。补充说明：本系统包含十二个模块，每个模块各有独立的权限模型，下面逐一说明。',
    )).toBe(false);
  });

  test('真截断的三种常见续写形态都不误刹（改码时逐个实算过）', () => {
    // A. 长正文停在半句，续写补全后继续写了大段新内容。
    expect(hasSameNormalizedEnding(
      '一、现状分析。当前系统的渠道体系分为三级：总代、一级代理与二级代理。各级的返点比例不同，报备保护的期限也不同。二、问题所在。现有的激励设计存在两个明显缺陷，其一是',
      '其一是返点按季度结算，周期过长；其二是报备保护没有递减机制。三、改进建议。将返点改为按月结算，报备保护期设为六个月并逐月递减。',
    )).toBe(false);
    // B. 列表写到一半断了，续写把列表写完。
    expect(hasSameNormalizedEnding(
      '- 第一步：梳理现有渠道\n- 第二步：确定返点比例\n- 第三步：',
      '- 第三步：设计报备保护规则\n- 第四步：制定升降级标准\n- 第五步：上线试运行',
    )).toBe(false);
    // C. 表格写到一半断了，续写补完并收尾。
    expect(hasSameNormalizedEnding(
      '| 模块 | 负责人 | 状态 |\n|---|---|---|\n| 登录 | 张三 | 完成 |\n| 审批 | 李四 | 进行',
      '| 审批 | 李四 | 进行中 |\n| 报表 | 王五 | 未开始 |\n\n以上是当前进度。',
    )).toBe(false);
    // D. 上一轮残片刚过门槛，本轮是全新长文、只是结尾碰巧重现了那几个字 —— 也不能刹。
    expect(hasSameNormalizedEnding(
      '芦苇倒向一边迟迟不肯起身湖面已经平了',
      '下面是完全不同主题的另一段说明文字，讲的是订单审批流的改造方案与排期。芦苇倒向一边迟迟不肯起身湖面已经平了',
    )).toBe(false);
  });

  test('断点不同、内容不同 ⇒ 不同款（不因「都是中文」而误判相同）', () => {
    expect(hasSameNormalizedEnding('先加数据表', '先加数据表，再写')).toBe(false);
    expect(hasSameNormalizedEnding('全年峰值 4.7', '全年峰值 4.9')).toBe(false);
    expect(hasSameNormalizedEnding(
      '这是一段讲湖面与白鹭的清冷短诗，末尾停在水面已经平了',
      '这是一段讲订单状态机与审批流的说明，末尾停在门禁与预审对照',
    )).toBe(false);
  });

  test('易变机器片段仍归一化（与逐字指纹同口径），时间戳不同不算不同款', () => {
    expect(hasSameNormalizedEnding(
      '已为你生成一张马尔代夫海岛风光照片。 MEDIA:D:\\app\\generated-image-20261127-144325-1.png',
      '已为你生成一张马尔代夫海岛风光照片。 MEDIA:D:\\app\\generated-image-20261127-144351-1.png',
    )).toBe(true);
  });

  test('残片太短不表态（交回逐字指纹），避免几个字的巧合重合', () => {
    // 两侧都短：字符重合没有区分度。
    expect(hasSameNormalizedEnding('水面已经平了', '水面已经平了。')).toBe(false);
    // 一侧短（<20 字）时整体不比 —— 即便另一方很长且包含它。
    expect(hasSameNormalizedEnding('水面已经平了', '芦苇倒向一边，迟迟不肯起身。水面已经平了。\n\n—')).toBe(false);
    // 门槛边界：归一化后恰好 19 字 ⇒ 不比；恰好 20 字 ⇒ 比。用程序构造保证字数，
    // 不手写整句（整句的字数容易数错，第一次写这条用例就是这么红的）。
    const nineteen = '字'.repeat(19);
    const twenty = '字'.repeat(20);
    expect(hasSameNormalizedEnding(nineteen, nineteen + '，')).toBe(false);
    expect(hasSameNormalizedEnding(twenty, twenty + '，')).toBe(true);
    // 另一侧更长也不影响「较短一方达到门槛」：窗口取较短一方。
    expect(hasSameNormalizedEnding(twenty, '前文不一样的几个字' + twenty)).toBe(true);
  });
});

describe('geometry redraw failure preserves completed widgets (4a9f2bee)', () => {
  const scope = {
    redrawCards: ['客流曲线（cv_bad）'],
    preservedCards: ['旅游总量（cv_good1）', '热门目的地（cv_good2）', '订单增速（cv_good3）'],
  };
  const feedback = '数据折线穿过文字，必须重新调用 show_widget 重画';

  test.each([
    { consecutiveToolErrors: { count: 12, lastFailureText: "title: must have required property 'title'" } },
    { identicalToolCallLoop: { toolName: 'show_widget', repeats: 10 } },
  ])('failed repair delivers good cards without requesting another redraw: %j', (context) => {
    const directive = buildTurnRecoveryDirective(context, scope, feedback);
    expect(directive).toContain('必须换一条路');
    expect(directive).toContain('本次停止重画');
    expect(directive).toContain('不要引用这些旧卡片：客流曲线（cv_bad）');
    expect(directive).toContain('不要重新调用 `show_widget`');
    for (const card of scope.preservedCards) {
      expect(directive).toContain(card);
    }
    expect(directive).not.toContain('卡片已作废');
    expect(directive).not.toContain('上一轮回复已经完成');
    expect(directive).not.toContain(feedback);
    expect(directive).not.toContain('需要重新调用 `show_widget` 重画');
    if (context.consecutiveToolErrors) {
      expect(directive).toContain('连续失败了 12 次');
      expect(directive).toContain("title: must have required property 'title'");
    } else {
      expect(directive).toContain('连续调用了 10 次');
    }
  });

  test('failed repair with no good cards does not invent a successful delivery', () => {
    const directive = buildTurnRecoveryDirective(
      { consecutiveToolErrors: { count: 12 } },
      { redrawCards: scope.redrawCards, preservedCards: [] },
      feedback,
    );
    expect(directive).toContain('本次停止重画');
    expect(directive).not.toContain('其余卡片几何校验通过');
    expect(directive).not.toContain('卡片已作废');
    expect(directive).not.toContain(feedback);
  });

  test('first geometry retry still requests the targeted repair', () => {
    const directive = buildTurnRecoveryDirective(undefined, scope, feedback);
    expect(directive).toContain('需要重新调用 `show_widget` 重画');
    expect(directive).toContain(feedback);
    expect(directive).not.toContain('本次停止重画');
  });
});
