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

// proxy 手里的面别证据 —— 上面那些用例吃的都是**带原文**的 lastError，而引擎还有一条
// 出口把同一份 403 洗成 `LLM request failed.`（2026-10-13 客户机「娱乐新闻」
// Job 69e0512b 相邻两轮就跑出了两种出口），那种 lastError 里两个金额一个字都不剩，
// 文本判据整条读不出面别，换模型环节因此失效。而 token proxy 两次都见过上游原文，
// 它存下来的那个布尔是唯一能救回这一轮的东西。只有 main 进程拿得到（proxy 在 main 里），
// renderer 那几个调用点不传即可、行为与从前一字不差。
describe('proxy 的预扣费面别证据', () => {
  const SCRUBBED = 'LLM request failed.';
  const evidence = { preDeductionShortOfBalance: true };

  test('放行被引擎洗掉原文的那一轮', () => {
    expect(isScheduledTaskModelUnavailableError(SCRUBBED)).toBe(false);
    expect(isScheduledTaskModelUnavailableError(SCRUBBED, evidence)).toBe(true);
  });

  test('兜底决议同样认它，否则会判成 retry-current 拿同一个贵模型重跑', () => {
    expect(isUpstreamModelRejectionError(SCRUBBED)).toBe(false);
    expect(isUpstreamModelRejectionError(SCRUBBED, evidence)).toBe(true);
  });

  test('翻不了「真欠费」的案 —— 那种换哪个模型都跑不动', () => {
    const genuinelyEmpty = '403 用户额度不足, 剩余额度: ¥0.000000';
    expect(isScheduledTaskModelUnavailableError(genuinelyEmpty, evidence)).toBe(false);
    expect(isUpstreamModelRejectionError(genuinelyEmpty, evidence)).toBe(false);
  });

  test('不传证据时行为与从前一字不差', () => {
    expect(isScheduledTaskModelUnavailableError(SCRUBBED)).toBe(false);
    expect(isUpstreamModelRejectionError(SCRUBBED)).toBe(false);
    expect(isScheduledTaskModelUnavailableError('agent timeout')).toBe(false);
    expect(isUpstreamModelRejectionError('agent timeout')).toBe(false);
  });
});

// 上游把模型的 endpoint 关掉（2026-11-05 客户机诊断包 058d3126，定时任务「菜品学习」）。
// 上游直回 `400 InvalidEndpoint.ClosedEndpoint`，引擎照例洗成 schema 模板，于是普通
// 服务端拒绝与「请求体写错了」同形 —— 两条判据都得认 proxy 那份证据，缺一不可：
//   ① 换模型闸不认 → 四道钩子全不认领，用户只能自己重发（现场重发三轮全是同一个 400）；
//   ② 兜底决议不认 → planCronModelFallback 判成 retry-current，拿同一个坏模型重跑。
describe('proxy 的「endpoint 已关闭」证据', () => {
  const SCRUBBED = 'LLM request failed: provider rejected the request schema or tool payload.';
  const evidence = { endpointClosed: true };

  test('放行被引擎洗掉原文的那一轮', () => {
    expect(isScheduledTaskModelUnavailableError(SCRUBBED)).toBe(false);
    expect(isScheduledTaskModelUnavailableError(SCRUBBED, evidence)).toBe(true);
  });

  test('兜底决议同样认它，否则会判成 retry-current 拿同一个模型重跑', () => {
    expect(isUpstreamModelRejectionError(SCRUBBED)).toBe(false);
    expect(isUpstreamModelRejectionError(SCRUBBED, evidence)).toBe(true);
  });

  test('引擎 allowlist 拒绝仍然保留 retry-current —— 请求根本没出本机', () => {
    const allowlist = 'automation model override \'x\' rejected by agents.defaults.models: '
      + 'x is not in [a, b]';
    expect(isScheduledTaskModelUnavailableError(allowlist, evidence)).toBe(true);
    expect(isUpstreamModelRejectionError(allowlist, evidence)).toBe(false);
  });

  test('真欠费压过它 —— 余额为 0 时换哪个模型都跑不动', () => {
    const genuinelyEmpty = '403 用户额度不足, 剩余额度: ¥0.000000';
    expect(isScheduledTaskModelUnavailableError(genuinelyEmpty, evidence)).toBe(false);
    expect(isUpstreamModelRejectionError(genuinelyEmpty, evidence)).toBe(false);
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