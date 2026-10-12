import { describe, expect, test } from 'vitest';

import {
  isScheduledTaskModelUnavailableError,
  isUpstreamModelMissingError,
  isUpstreamModelRejectionError,
} from './modelUnavailable';

// 判据要能把「谁拒的」分开：引擎 allowlist 拒绝（请求没出本机）与上游推理网关
// 说没有这个模型（请求发出去了、404 打回来）。兜底决议只对后者跳过
// `retry-current`，所以两条边界都必须锁住。
describe('isUpstreamModelMissingError', () => {
  test('recognizes the upstream 404 the engine surfaces to the user', () => {
    // 现场原文（2026-10-12 客户机，测试网关 model-api-test.maas.com.cn 对 glm-4.7）。
    expect(
      isUpstreamModelMissingError(
        'The selected model was not found by the provider. '
        + 'Check the model id or choose a different model. rawError=404 Model not exist.',
      ),
    ).toBe(true);
    // 引擎的 failover 决策行（同一轮的另一处落点）。
    expect(isUpstreamModelMissingError('reason=model_not_found from=lobsterai-server/glm-4.7')).toBe(
      true,
    );
    expect(isUpstreamModelMissingError('model_not_found')).toBe(true);
  });

  test('does not count an allowlist rejection as "upstream says no"', () => {
    // 这两种原文都来自引擎自己（请求根本没出本机），刷新目录/配置后拿同一个模型
    // 重跑是有意义的 —— 必须留在 retry-current 那条路上。
    expect(
      isUpstreamModelMissingError(
        'cron payload.model "glm-4.7" rejected by agents.defaults.models allowlist: '
        + 'glm-4.7 is not in [lobsterai-server/qwen3.6-flash, lobsterai-server/glm-5.3]',
      ),
    ).toBe(false);
    expect(
      isUpstreamModelMissingError(
        "automation model override 'glm-4.7' rejected by agents.defaults.models: "
        + 'glm-4.7 is not in [lobsterai-server/qwen3.6-flash]',
      ),
    ).toBe(false);
  });

  test('leaves unrelated failures (and empty input) alone', () => {
    // 欠费：换多少模型都没用，也不属于「上游没有这个模型」。
    expect(isUpstreamModelMissingError('403 用户额度不足, 剩余额度: ¥0.000000')).toBe(false);
    expect(isUpstreamModelMissingError('agent timeout')).toBe(false);
    expect(isUpstreamModelMissingError('')).toBe(false);
    expect(isUpstreamModelMissingError(null)).toBe(false);
    expect(isUpstreamModelMissingError(undefined)).toBe(false);
  });
});

// 宽判据（renderer 归类文案 + main 触发自动重试）的既有口径，一起锁住。
describe('isScheduledTaskModelUnavailableError', () => {
  test('covers both the allowlist rejection and the upstream 404', () => {
    expect(
      isScheduledTaskModelUnavailableError(
        'automation model override \'glm-4.7\' rejected by agents.defaults.models: '
        + 'glm-4.7 is not in [lobsterai-server/qwen3.6-flash]',
      ),
    ).toBe(true);
    expect(isScheduledTaskModelUnavailableError('rawError=404 Model not exist.')).toBe(true);
  });

  test('lets an exhausted balance win over "model unavailable"', () => {
    // 2026-09-27 实测：403 欠费被抢答成「该重新选择模型」，换哪个模型都没钱。
    expect(isScheduledTaskModelUnavailableError('403 用户额度不足, 剩余额度: ¥0.000000')).toBe(false);
  });
});

// 「余额够别的、只是不够这一轮」的预扣费 403 —— 2026-10-12 客户机实测的那条
// （测试原话「我当时这个模型是关闭的，你应该给我切换啊，你第一次咋没切换呢」）。
// 它必须**放行换模型**，同时不能把「真欠费」一起放进来：后者换哪个模型都跑不动。
const SHORT_OF_BALANCE =
  'HTTP 403: 预扣费额度失败, 用户剩余额度: ¥5.558049, 需要预扣费额度: ¥7.216267';

describe('isScheduledTaskModelUnavailableError / pre-deduction shortage', () => {
  test('triggers the automatic model fallback (the reported fault)', () => {
    expect(isScheduledTaskModelUnavailableError(SHORT_OF_BALANCE)).toBe(true);
  });

  test('a genuinely empty balance still wins — switching models cannot help', () => {
    expect(isScheduledTaskModelUnavailableError('403 用户额度不足, 剩余额度: ¥0.000000')).toBe(false);
    expect(isScheduledTaskModelUnavailableError('预扣费额度失败，用户剩余额度：￥0.000000')).toBe(false);
  });
});

// 兜底决议的第二道闸：这一轮是不是**上游**把模型拒了。为真才跳过 retry-current ——
// 否则「模型还在目录里 → 拿同一个模型重跑一次」，而余额不会因为刷新目录而变，必然
// 再回同一句 403（现场那三个任务每轮都这么自旋）。
describe('isUpstreamModelRejectionError', () => {
  test('covers both the upstream 404 and the pre-deduction rejection', () => {
    expect(isUpstreamModelRejectionError(SHORT_OF_BALANCE)).toBe(true);
    expect(isUpstreamModelRejectionError('rawError=404 Model not exist.')).toBe(true);
    expect(isUpstreamModelRejectionError('reason=model_not_found from=lobsterai-server/glm-4.7'))
      .toBe(true);
  });

  test('leaves the allowlist rejection on the retry-current path', () => {
    // 请求没出本机，刷新配置后拿同一个模型重跑是有意义的（同 isUpstreamModelMissingError）。
    expect(
      isUpstreamModelRejectionError(
        "automation model override 'glm-4.7' rejected by agents.defaults.models: "
        + 'glm-4.7 is not in [lobsterai-server/qwen3.6-flash]',
      ),
    ).toBe(false);
    expect(isUpstreamModelRejectionError('403 用户额度不足, 剩余额度: ¥0.000000')).toBe(false);
    expect(isUpstreamModelRejectionError('agent timeout')).toBe(false);
    expect(isUpstreamModelRejectionError(null)).toBe(false);
  });
});