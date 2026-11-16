import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import {
  AUTO_FAILOVER_CANDIDATE_CHAINS,
  getAutoFailoverCandidateChains,
  isAutoFailoverEligibleError,
  isAutoFailoverEnabled,
  isAutoFailoverManualOnlyModel,
  isMediumPoolGroup,
  isMediumRouteAllowed,
  isMediumRouteEnabled,
  isSimpleRouteEnabled,
  isStrongTierUpgradeAllowed,
  normalizeModelIdForFailover,
  resolveMediumTierModel,
  resolveMidTurnUpgrade,
  resolveNextAutoFailoverModel,
  resolveSimpleBaselineModel,
  resolveStrongTierModel,
  resolveTierForModel,
  resolveVisionCapableModel,
} from './coworkAutoFailover';
import type { ModelRoutingCatalogEntry } from './intentModelRouting';
import { setModelRoutingCatalogProvider } from './intentModelRouting';

/**
 * provider 是模块级单例，用例间会残留 —— 文件级复位保证「未注入」态是默认态
 * （既有那批「期望 glm-5.3 / 静态链」的断言全靠目录缺场的恒等分支）。
 */
afterEach(() => {
  setModelRoutingCatalogProvider(() => null);
});

/**
 * 维度重排用例的评分目录夹具（2026-11-09 动态化后，维度分来自服务端目录；
 * 旧写死表年代的数值断言改为注入这份合成目录）。数值自洽即可 —— 测试锁的是
 * 「维度链位次 vs 综合链位次」的分档行为，不是某模型某天的具体分数。
 *
 * 设计的链序事实（断言依赖）：
 *   code 链：      glm-5.3(61.0) ≈ glm-5.2(61.0) > glm-5.1(56.5) > pro-0813(52.0)
 *   reasoning 链： flash-0731(79.7) > glm-5.3(75.0) > glm-5.2(74.0) > pro-0813(70.0)
 *   综合链（score 降序）：kimi-k2.6(70.9) > pro-0813(69.1) > …
 */
const DIMENSION_FIXTURE: readonly ModelRoutingCatalogEntry[] = [
  { modelId: 'glm-5.3', group: '3', score: 61.3, scoreCo: 61.0, scoreRe: 75.0 },
  { modelId: 'deepseek-v4-pro-0813', group: '2', score: 69.1, scoreCo: 52.0, scoreRe: 70.0 },
  { modelId: 'kimi-k2.6', group: '2', score: 70.9 },
  { modelId: 'glm-5.2', group: '3', score: 68.1, scoreCo: 61.0, scoreRe: 74.0 },
  { modelId: 'glm-5.1', group: '2', score: 62.9, scoreCo: 56.5 },
  { modelId: 'deepseek-v4-flash-0731', group: '2', score: 61.6, scoreRe: 79.7 },
];
const injectDimensionFixture = (): void => setModelRoutingCatalogProvider(() => DIMENSION_FIXTURE);

/**
 * 2026-11-10 链名单跟进（服务端目录换代：glm→g 系、kimi-k2→k3 系、ds flash 升
 * 4.1）的**行为级效果**夹具。2026-11-09 评分动态化（合并 feat/11-30-merge）后
 * 分数改由 /modellist 下发，这套用例从本地估计表断言迁移为注入这份「服务端
 * 打好分」的目录——数值与服务端 model_type_mapping 的换代分同口径（继任模型
 * 按同族继任给分，尚无实测词条时暂用继任分），锁的还是同一件事：换代后各维度
 * head 不再被 deepseek-v4-pro 垄断、也不被 g-5.5 一家通吃。
 *
 * 设计的链序事实（断言依赖）：
 *   knowledge 链：kimi-k3.1-pro(61.6) > g-5.5(60.7) > ds-pro(60.1)
 *   code 链：     g-5.5(61.0) > glm-5.1(56.5) > ds-pro(52.0)
 *   reasoning 链：flash-0731(79.7) > flash-1017(79.7，链序在后) > ds-pro(60.3)
 */
const MODERN_CATALOG: readonly ModelRoutingCatalogEntry[] = [
  { modelId: 'g-5.5', group: '3', score: 68.1, scoreAg: 59.1, scoreCo: 61.0, scoreRe: 74.8, scoreKn: 60.7, scoreMa: 80.7 },
  { modelId: 'kimi-k3.1-pro', group: '2', score: 70.9, scoreAg: 46.7, scoreCo: 50.9, scoreMm: 64.0, scoreKn: 61.6, scoreMa: 71.3 },
  { modelId: 'deepseek-v4-pro-0813', group: '2', score: 69.1, scoreAg: 56.5, scoreCo: 52.0, scoreRe: 60.3, scoreKn: 60.1, scoreMa: 80.4 },
  { modelId: 'qwen3.7-max', group: '2', score: 67.6, scoreIf: 91.1, scoreMa: 82.1 },
  { modelId: 'kimi-k3', group: '2', score: 65.2, scoreAg: 46.4, scoreCo: 50.6, scoreRe: 54.1, scoreMm: 65.7, scoreKn: 52.2, scoreMl: 38.2, scoreIf: 85.8, scoreMa: 62.4 },
  { modelId: 'deepseek-v4-flash-0731', group: '2', score: 61.6, scoreAg: 47.5, scoreCo: 50.0, scoreRe: 79.7, scoreKn: 61.2, scoreMa: 80.0 },
  { modelId: 'deepseek-v4.1-flash-1017', group: '2', score: 61.6, scoreAg: 47.5, scoreCo: 50.0, scoreRe: 79.7, scoreKn: 61.2, scoreMa: 80.0 },
  { modelId: 'qwen3.6-plus', group: '1', score: 60.9, scoreAg: 36.0, scoreCo: 47.0 },
  { modelId: 'qwen3.5-plus', group: '1', score: 42.3, scoreAg: 48.6, scoreMa: 39.5 },
  { modelId: 'glm-5.1', group: '1', score: 62.9, scoreAg: 54.5, scoreCo: 56.5, scoreKn: 55.0, scoreMa: 64.1 },
  { modelId: 'g-5.4-mini', group: '1', score: 45.0 },
];

/**
 * Auto-mode failover rules (2026-09-17 leader decision ①: "auto 模式不能
 * 写死，需要有保底" — a backend-disabled model switches candidates instead
 * of erroring). Locks the switchable/unswitchable classification and the
 * candidate-chain resolution (tried-skip, catalog filter, exhaustion, ref
 * normalization).
 */
describe('isAutoFailoverEligibleError 可切换错误判定', () => {
  test('rate_limit / overloaded / server_error → 可切换', () => {
    expect(isAutoFailoverEligibleError({ failoverReason: 'rate_limit' })).toBe(true);
    expect(isAutoFailoverEligibleError({ failoverReason: 'overloaded' })).toBe(true);
    expect(isAutoFailoverEligibleError({ failoverReason: 'server_error' })).toBe(true);
  });

  test('providerRuntimeFailureKind 可切换族', () => {
    expect(isAutoFailoverEligibleError({ providerRuntimeFailureKind: 'rate_limit' })).toBe(true);
    expect(isAutoFailoverEligibleError({ providerRuntimeFailureKind: 'overloaded' })).toBe(true);
    expect(isAutoFailoverEligibleError({ providerRuntimeFailureKind: 'empty_response' })).toBe(true);
    expect(isAutoFailoverEligibleError({ providerRuntimeFailureKind: 'upstream_html' })).toBe(true);
  });

  test('LobsterAI 403（后端把模型关了）→ 可切换', () => {
    expect(isAutoFailoverEligibleError({
      provider: 'lobsterai-server',
      httpCode: '403',
    })).toBe(true);
  });

  test('auth / billing → 不切（账号问题换模型无用）', () => {
    expect(isAutoFailoverEligibleError({ failoverReason: 'auth' })).toBe(false);
    expect(isAutoFailoverEligibleError({ failoverReason: 'billing' })).toBe(false);
  });

  // 断言的是「不切模型」，不是「不用兜」——同模型重试由 coworkTurnRecovery 负责，
  // 而引擎侧那条 idle 重试在长工具链后的收尾超时里不触发（见 coworkAutoFailover 文件头）。
  test('timeout → 不切（换模型只会抖；不指望引擎替我们兜）', () => {
    expect(isAutoFailoverEligibleError({ failoverReason: 'timeout' })).toBe(false);
  });

  test('其他 provider 的 403 → 不切（不是模型下架形态）', () => {
    expect(isAutoFailoverEligibleError({ provider: 'openai', httpCode: '403' })).toBe(false);
  });

  test('无 metadata / 空对象 → 不切（未知形态给诚实报错）', () => {
    expect(isAutoFailoverEligibleError(undefined)).toBe(false);
    expect(isAutoFailoverEligibleError({})).toBe(false);
  });

  // 2026-10-09 反馈包 01a9b4bb：引擎把限流以 user-copy 文本透传（原文
  // `⚠️ ⚠️ ⚠️ TPM (Tokens Per Minute) limit is exceeded for model: …`），
  // failoverReason / providerRuntimeFailureKind / httpCode 一个都不带 —— 换模型
  // 这条本该生效的路整条失效，落回同模型立刻重驱，必然撞回分钟级的 TPM 窗口。
  // 文本兜底只认限流这一族：TPM 是**按模型**计的，换模型立刻绕开。
  test('限流原文、结构化字段全空 → 可切换（文本兜底）', () => {
    expect(isAutoFailoverEligibleError(
      undefined,
      '⚠️ ⚠️ ⚠️ TPM (Tokens Per Minute) limit is exceeded for model: deepseek-v4.1-flash',
    )).toBe(true);
    expect(isAutoFailoverEligibleError({}, '429 Too Many Requests')).toBe(true);
    expect(isAutoFailoverEligibleError({ provider: 'lobsterai-server' }, 'rate limit exceeded')).toBe(true);
  });

  test('欠费 / 账号 / 未知形态 → 仍不切（没放宽「未知不换模型」那条纪律）', () => {
    expect(isAutoFailoverEligibleError(undefined, '余额不足，请充值')).toBe(false);
    expect(isAutoFailoverEligibleError(undefined, 'Incorrect API key provided')).toBe(false);
    expect(isAutoFailoverEligibleError(undefined, 'LLM request failed.')).toBe(false);
    expect(isAutoFailoverEligibleError(undefined, 'some random failure')).toBe(false);
  });

  // 2026-10-13 诊断包 d7a23739（macOS 生产 1.0.1）：服务端把
  // deepseek-v4.1-flash 下架后，引擎在模型注册表层直接拒绝整个 turn，
  // errorDetail 里只有 {provider, model, modelSource, rawErrorMessage} ——
  // 与上面那条限流同病：三条结构化判据一条都不中，于是 auto 完全没换模型，
  // 把引擎报错原样扔给用户（用户原话「auto 模式应该要切换」）。
  const RETIRED_SERVER_MODEL_MESSAGE =
    'Unknown model: lobsterai-server/deepseek-v4.1-flash. '
    + 'Found agents.defaults.models["lobsterai-server/deepseek-v4.1-flash"], '
    + 'but no matching models.providers["lobsterai-server"].models[] entry.';

  test('引擎注册表拒收（模型已下架）原文 → 可切换（文本兜底之二）', () => {
    expect(isAutoFailoverEligibleError(
      { provider: 'lobsterai-server' },
      RETIRED_SERVER_MODEL_MESSAGE,
    )).toBe(true);
    expect(isAutoFailoverEligibleError(undefined, RETIRED_SERVER_MODEL_MESSAGE)).toBe(true);
    expect(isAutoFailoverEligibleError({}, RETIRED_SERVER_MODEL_MESSAGE)).toBe(true);
  });

  test('半截文本不算 —— 两条片段得同时命中', () => {
    expect(isAutoFailoverEligibleError(undefined, 'Unknown model: foo')).toBe(false);
    expect(isAutoFailoverEligibleError(
      undefined,
      'no matching models.providers["x"].models[] entry',
    )).toBe(false);
  });

  // 2026-11-12 文本兜底之三（nextclaw-electron 76e8fdcb 同案）：dev 实例 strong
  // 轮升级到 glm-5.1（目录 enabled、上游渠道已下线），每轮 400
  // `The model glm-5.1 has been offline`。引擎将其判成 failoverReason:"format"
  // / providerRuntimeFailureKind:"schema"，结构化判据全不中；归类层旧判词不认，
  // auto 会话把报错原样甩给用户。三种窄判词（ClosedEndpoint/endpoint closed/
  // model offline）都走 isUpstreamEndpointClosedError —— 换模型必然解决。
  test('上游「模型下线/endpoint 关闭」判词 → 可切换（文本兜底之三）', () => {
    expect(isAutoFailoverEligibleError(
      undefined,
      '400 The model glm-5.1 has been offline',
    )).toBe(true);
    expect(isAutoFailoverEligibleError(
      {},
      '{"error":{"message":"The model glm-5.1 has been offline","type":"Bad Request"}}',
    )).toBe(true);
    expect(isAutoFailoverEligibleError(
      undefined,
      'The request targeted an endpoint that is currently closed or temporarily unavailable.',
    )).toBe(true);
    expect(isAutoFailoverEligibleError(
      undefined,
      'InvalidEndpoint.ClosedEndpoint',
    )).toBe(true);
    // 窄判纪律：邻近的容量/维护提示不认。
    expect(isAutoFailoverEligibleError(undefined, 'The channel is offline')).toBe(false);
    expect(isAutoFailoverEligibleError(undefined, 'model offline temporarily')).toBe(false);
  });
});

describe('resolveNextAutoFailoverModel 候选解析', () => {
  test('strong 链按序取下一候选，跳过已试', () => {
    // 11-10 换代插链后链序：glm-5.3(0) > g-5.5(1) > deepseek-v4-pro-0813(2) > kimi-k2.6(3) > kimi-k3.1-pro(4) > …
    expect(resolveNextAutoFailoverModel({
      tier: 'strong',
      triedModels: ['glm-5.3'],
    })).toBe('g-5.5');
    expect(resolveNextAutoFailoverModel({
      tier: 'strong',
      triedModels: ['glm-5.3', 'g-5.5', 'deepseek-v4-pro-0813'],
    })).toBe('kimi-k2.6');
    // 全新链序下的兜底走查：旧链前三都试完 → kimi-k3.1-pro 顶上（kimi pro 系继任位在 k2.6 后）
    expect(resolveNextAutoFailoverModel({
      tier: 'strong',
      triedModels: ['glm-5.3', 'g-5.5', 'deepseek-v4-pro-0813', 'kimi-k2.6'],
    })).toBe('kimi-k3.1-pro');
  });

  test('default 链独立解析', () => {
    expect(resolveNextAutoFailoverModel({
      tier: 'default',
      triedModels: ['MiniMax-M2.5'],
    })).toBe('qwen3.6-flash');
  });

  // 能力证伪清单（AUTO_FAILOVER_UNFIT_MODELS）：MiniMax-M2.5 不会用引擎的
  // tool-search 目录机制，挑中它等于把整轮任务交给一个必然空转的模型
  // （2026-10-13 定时任务实证，见该常量注释）。因为它在 default 链头，空 tried
  // 时也必须跳过 —— 这正是「兜底每轮都挑同一个哑巴模型」的入口。
  test('能力证伪的模型不进候选：空 tried 也跳过链头的 MiniMax-M2.5', () => {
    expect(resolveNextAutoFailoverModel({
      tier: 'default',
      triedModels: [],
    })).toBe('qwen3.6-flash');
  });

  test('能力证伪的模型即使目录里有、没试过，也不补位', () => {
    expect(resolveNextAutoFailoverModel({
      tier: 'default',
      triedModels: [],
      availableModelIds: new Set(['MiniMax-M2.5', 'doubao-seed-2-0-lite-260215']),
    })).toBe('doubao-seed-2-0-lite-260215');
  });

  test('ref 归一化：lobsterai-server/ 前缀的 tried 同样命中', () => {
    // 11-10 插链序：glm-5.3 > g-5.5 > deepseek-v4-pro-0813 > kimi-k2.6 > kimi-k3.1-pro
    expect(resolveNextAutoFailoverModel({
      tier: 'strong',
      triedModels: ['lobsterai-server/glm-5.3', 'lobsterai-server/g-5.5', 'lobsterai-server/deepseek-v4-pro-0813'],
    })).toBe('kimi-k2.6');
  });

  test('目录过滤：不在目录里的候选跳过（后端已下架不选）', () => {
    expect(resolveNextAutoFailoverModel({
      tier: 'strong',
      triedModels: ['deepseek-v4-pro-0813'],
      availableModelIds: new Set(['deepseek-v4-pro-0813', 'kimi-k2.6']),
    })).toBe('kimi-k2.6');
  });

  test('无目录快照 → 链不过滤照常走', () => {
    expect(resolveNextAutoFailoverModel({
      tier: 'strong',
      triedModels: ['deepseek-v4-pro-0813'],
      availableModelIds: null,
    })).toBe('glm-5.3');
  });

  test('链耗尽 → null（不循环，交还诚实报错）', () => {
    expect(resolveNextAutoFailoverModel({
      tier: 'strong',
      triedModels: [...AUTO_FAILOVER_CANDIDATE_CHAINS.strong],
    })).toBeNull();
    expect(resolveNextAutoFailoverModel({
      tier: 'default',
      triedModels: [...AUTO_FAILOVER_CANDIDATE_CHAINS.default],
    })).toBeNull();
  });

  test('目录里一个候选都没有 → null（不硬选幻觉模型）', () => {
    expect(resolveNextAutoFailoverModel({
      tier: 'strong',
      triedModels: [],
      availableModelIds: new Set(['some-other-model']),
    })).toBeNull();
  });
});

describe('normalizeModelIdForFailover', () => {
  test('完整 ref 剥 provider 段', () => {
    expect(normalizeModelIdForFailover('lobsterai-server/glm-5.3')).toBe('glm-5.3');
  });

  test('短 id 原样', () => {
    expect(normalizeModelIdForFailover('glm-5.3')).toBe('glm-5.3');
  });

  test('空串安全', () => {
    expect(normalizeModelIdForFailover('')).toBe('');
    expect(normalizeModelIdForFailover(undefined as unknown as string)).toBe('');
  });
});

describe('resolveStrongTierModel 升档目标', () => {
  test('无目录快照 → 链首（glm-5.3 产品指定）', () => {
    expect(resolveStrongTierModel(null)).toBe('glm-5.3');
    expect(resolveStrongTierModel(undefined)).toBe('glm-5.3');
  });

  test('目录里有链首 → 链首', () => {
    expect(resolveStrongTierModel(new Set(['glm-5.3']))).toBe('glm-5.3');
  });

  test('链首被下架 → 顺延到下一个在目录里的候选', () => {
    expect(resolveStrongTierModel(new Set(['kimi-k2.6', 'glm-5.2']))).toBe('kimi-k2.6');
  });

  test('目录里一个 strong 候选都没有 → 回落链首（不升级会漏，但仍是强档首选）', () => {
    expect(resolveStrongTierModel(new Set(['some-other-model']))).toBe('glm-5.3');
  });

  test('目录为空集 → 回落链首', () => {
    expect(resolveStrongTierModel(new Set())).toBe('glm-5.3');
  });

  // ── 2026-11-10 链名单跟进（服务端目录换代）的行为级效果断言 ──────────────
  // 实测场景（127 例批次台账）：glm-5.3/glm-5.2/kimi-k2.5 下架、kimi-k2.6 与
  // doubao-pro 禁用后，各维度 head 全部顺延到 deepseek-v4-pro-0813（96/131 轮）。
  // 新模型以同族继任估计分入链后：
  //   knowledge 维度：kimi-k3.1-pro（est 61.6 借 kimi-k2.6）> g-5.5（est 60.7）> ds-pro（60.1）
  //   code 维度：    g-5.5（est 61.0 借 glm-5.2）> glm-5.1（56.5）> ds-pro（52.0）
  // —— head 不再被 deepseek-v4-pro 垄断；这条断言失败 = 换代失效、垄断回归。
  test('换代目录 + knowledge 维度 → head 是 kimi-k3.1-pro 而非 deepseek-v4-pro', () => {
    setModelRoutingCatalogProvider(() => MODERN_CATALOG);
    const modernAvailable = new Set([
      'deepseek-v4-pro-0813', 'kimi-k3.1-pro', 'kimi-k3', 'qwen3.7-max',
      'glm-5.1', 'deepseek-v4-flash-0731', 'deepseek-v4.1-flash-1017', 'qwen3.5-flash', 'g-5.5',
    ]);
    expect(resolveStrongTierModel(modernAvailable, 'knowledge')).toBe('kimi-k3.1-pro');
  });

  test('换代目录 + code 维度 → head 是 g-5.5 而非 deepseek-v4-pro', () => {
    setModelRoutingCatalogProvider(() => MODERN_CATALOG);
    const modernAvailable = new Set([
      'deepseek-v4-pro-0813', 'kimi-k3.1-pro', 'kimi-k3', 'qwen3.7-max',
      'glm-5.1', 'deepseek-v4-flash-0731', 'deepseek-v4.1-flash-1017', 'qwen3.5-flash', 'g-5.5',
    ]);
    expect(resolveStrongTierModel(modernAvailable, 'code')).toBe('g-5.5');
  });

  test('换代目录 + reasoning 维度 → head 仍是实测 79.7 的 flash 系（0813 | 1017 顺延）', () => {
    setModelRoutingCatalogProvider(() => MODERN_CATALOG);
    const modernAvailable = new Set([
      'deepseek-v4-pro-0813', 'kimi-k3.1-pro', 'kimi-k3', 'qwen3.7-max',
      'glm-5.1', 'deepseek-v4-flash-0731', 'deepseek-v4.1-flash-1017', 'qwen3.5-flash', 'g-5.5',
    ]);
    expect(resolveStrongTierModel(modernAvailable, 'reasoning')).toBe('deepseek-v4-flash-0731');
  });
});

/**
 * 升档方向闸（2026-10-02 口径修正）。此前**零测试覆盖**，本次补三条行为契约：
 *  ① 带具体维度 → 位次改用维度重排链（修复「failover 之后维度升档被永久锁死」）；
 *  ② 不带维度   → 仍是原强链位次（既有行为一字未变，靠 `general`/缺省恒等重排保证）；
 *  ③ current 已被服务端下架 → 一律放行（用户 2026-10-02：「当前模型不可用就应该继续替换」）。
 *
 * 链序事实（2026-10-02，来自 resolveDimensionOrderedChain 的实测输出）：
 *   原强链：    glm-5.3(0) > pro-0813(1) > kimi-k2.6(2) > glm-5.2(3) > … > glm-5.1(7) > flash-0731(8)
 *   reasoning： flash-0731(0) > glm-5.3(1) > glm-5.2(2) > pro-0813(3) > kimi-k2.5(4) > …
 *   code：      glm-5.3(0) > glm-5.2(1) > glm-5.1(2) > pro-0813(3) > kimi-k2.6(4) > …
 */
describe('isStrongTierUpgradeAllowed 升档方向闸', () => {
  test('带维度：位次用维度重排链 —— 实测场景（failover 到 pro-0813 后仍能升到推理头）', () => {
    // 真机 2026-10-02：pre-run failover 把基线换成 pro-0813（综合链位次 1）之后，
    // reasoning 的目标 flash-0731（综合链位次 8）被旧口径判成「越升越差」，
    // 每轮 directionGate=blocked、upgraded=false。换成维度链位次后放行。
    injectDimensionFixture();
    expect(isStrongTierUpgradeAllowed(
      'lobsterai-server/deepseek-v4-pro-0813',
      'deepseek-v4-flash-0731',
      'reasoning',
    )).toBe(true);
    // code 维度同理：pro-0813 在 code 链位次 3，目标是位次 2 的 glm-5.1。
    expect(isStrongTierUpgradeAllowed('lobsterai-server/deepseek-v4-pro-0813', 'glm-5.1', 'code')).toBe(true);
  });

  test('同一次换模型：不带维度 / general 仍是原强链位次口径（既有行为不变）', () => {
    expect(isStrongTierUpgradeAllowed('deepseek-v4-pro-0813', 'deepseek-v4-flash-0731')).toBe(false);
    expect(isStrongTierUpgradeAllowed('deepseek-v4-pro-0813', 'deepseek-v4-flash-0731', 'general')).toBe(false);
    // 原链位次口径下本来该放行的，两种写法都要放行。
    expect(isStrongTierUpgradeAllowed('glm-5.1', 'deepseek-v4-pro-0813', 'general')).toBe(true);
  });

  test('带维度：目标在维度链上更靠后仍要拦（「越升越差」的防护没被撤掉）', () => {
    // code 链 glm-5.3(0) 比 glm-5.2(1) 靠前 —— 目标是更差的，必须拦。
    expect(isStrongTierUpgradeAllowed('glm-5.3', 'glm-5.2', 'code')).toBe(false);
  });

  test('current 已被服务端下架 → 一律放行（不可用就继续替换）', () => {
    // code 链上 glm-5.3 位次 0 比 glm-5.1 位次 2 靠前：不传清单时会被拦，
    // 于是这一轮继续跑在那个已下架的 glm-5.3 上 —— 正是要修的场景。
    expect(isStrongTierUpgradeAllowed('glm-5.3', 'glm-5.1', 'code')).toBe(false);
    // 传了清单且 current 不在其中 → 放行，换到可用的 glm-5.1。
    expect(isStrongTierUpgradeAllowed(
      'glm-5.3', 'glm-5.1', 'code',
      new Set(['deepseek-v4-pro-0813', 'glm-5.1']),
    )).toBe(true);
    // 清单里有 current → 回到位次口径。
    expect(isStrongTierUpgradeAllowed('glm-5.3', 'glm-5.1', 'code', new Set(['glm-5.3', 'glm-5.1']))).toBe(false);
    // 空集 = 「没有快照」而非「什么都不在」—— 不据此放行（与 getAutoFailoverAvailableModelIds
    // 的 null 契约一致：拿不到清单就不判）。
    expect(isStrongTierUpgradeAllowed('glm-5.3', 'glm-5.1', 'code', new Set())).toBe(false);
  });

  test('current 不在强链（agent 默认模型）→ 放行（升到强档即向上）', () => {
    expect(isStrongTierUpgradeAllowed('lobsterai-server/c-sonnet-4-6', 'glm-5.1', 'code')).toBe(true);
  });
});

describe('resolveTierForModel 档位归属', () => {
  test('strong 链成员 → strong（含 ref 前缀）', () => {
    expect(resolveTierForModel('glm-5.3')).toBe('strong');
    expect(resolveTierForModel('lobsterai-server/deepseek-v4-pro-0813')).toBe('strong');
    expect(resolveTierForModel('kimi-k2.6')).toBe('strong');
  });

  test('default 链成员 → default', () => {
    expect(resolveTierForModel('qwen3.6-flash')).toBe('default');
    expect(resolveTierForModel('MiniMax-M2.5')).toBe('default');
  });

  test('两条链都不在 → default（保持既有行为）', () => {
    expect(resolveTierForModel('some-unknown-model')).toBe('default');
    expect(resolveTierForModel('')).toBe('default');
  });

  test('链首即当前强档，失败后被判 strong 而不是被降级进 fast 链', () => {
    const head = resolveStrongTierModel(null);
    expect(resolveTierForModel(head)).toBe('strong');
  });
});

describe('resolveVisionCapableModel 带图轮的可读图模型', () => {
  // 真实 catalog 里的可读图文本模型（2026-09-22 实测清单），故意打乱顺序传入，
  // 断言「链序优先」而不是「传入顺序优先」。
  const VISION_IDS = [
    'qwen3.6-flash',
    'doubao-seed-2-0-mini-260215',
    'kimi-k2.5',
    'MiniMax-M2.5',
    'doubao-seed-2-0-pro-260215',
    'qwen3.6-plus',
    'qwen3.5-flash',
  ];

  test('多个可读图候选 → 取 strong 链里最靠前的（kimi-k2.5 65.2）', () => {
    expect(resolveVisionCapableModel(VISION_IDS)).toBe('kimi-k2.5');
  });

  test('strong 链里的可读图模型被下架 → 顺延到 strong 链下一个可读图者（doubao-pro 63.5）', () => {
    expect(resolveVisionCapableModel(VISION_IDS.filter(id => id !== 'kimi-k2.5'))).toBe('doubao-seed-2-0-pro-260215');
  });

  test('strong 链的可读图模型全没了 → 落到 default 链最靠前者（MiniMax-M2.5 54.9）', () => {
    const defaultOnly = VISION_IDS.filter(id => id !== 'kimi-k2.5' && id !== 'doubao-seed-2-0-pro-260215'
      && id !== 'qwen3.5-flash' && id !== 'qwen3.6-plus');
    expect(resolveVisionCapableModel(defaultOnly)).toBe('MiniMax-M2.5');
  });

  test('链上一个都不命中 → 回落 catalog 首个（保序，不造假）', () => {
    expect(resolveVisionCapableModel(['brand-new-vl-model', 'another-vision'])).toBe('brand-new-vl-model');
  });

  test('ref 前缀归一化：lobsterai-server/ 前缀同样命中链序', () => {
    expect(resolveVisionCapableModel(['lobsterai-server/qwen3.6-flash', 'lobsterai-server/kimi-k2.5']))
      .toBe('kimi-k2.5');
  });

  test('空目录 / null / 空串 → null（不回落到纯文本模型，避免必 400）', () => {
    expect(resolveVisionCapableModel(null)).toBeNull();
    expect(resolveVisionCapableModel(undefined)).toBeNull();
    expect(resolveVisionCapableModel([])).toBeNull();
    expect(resolveVisionCapableModel(['', '  '])).toBeNull();
  });

  test('纯文本模型混在目录里不会被选中（调用方已过滤，这里锁住「只按传入 id 排序」契约）', () => {
    // 调用方的能力闸（supportsImage && modelType !== 2）负责剔除它们；
    // 本函数只保证不会凭空返回目录外的模型。
    expect(resolveVisionCapableModel(['kimi-k2.5'])).toBe('kimi-k2.5');
  });
});

describe('isAutoFailoverEnabled 开关', () => {
  beforeEach(() => {
    delete process.env.COWORK_AUTO_FAILOVER;
  });
  afterEach(() => {
    delete process.env.COWORK_AUTO_FAILOVER;
  });

  test('默认开（生产保底）', () => {
    expect(isAutoFailoverEnabled()).toBe(true);
  });

  test('COWORK_AUTO_FAILOVER=0 一键关（事故回退）', () => {
    process.env.COWORK_AUTO_FAILOVER = '0';
    expect(isAutoFailoverEnabled()).toBe(false);
  });
});

/**
 * 执行中升档目标（Phase ① 只读期，2026-10-03）。补的是 auto 的「下半环」：
 * 换模型此前只有「开始前」与「turn 报错后」两个入口，turn 内跑了几十轮工具、
 * 反复自救失败时没有任何反馈回路（开环）。本函数是闭环里的决策步。
 *
 * 契约里最要紧的一条：**只在 default 档升**。`consecutiveToolErrorCount` 的原
 * 设计意图就是识别 dead external service，服务挂了换多强的模型都一样；只有
 * 「还在弱档却反复自救失败」才是能力不足的可靠签名。
 *
 * 本期**只读** —— 调用方（adapter 的 observeMidTurnUpgrade）只把返回值写进
 * `[CoworkMidTurnUpgrade][readonly]` 日志，不改变行为。
 */
describe('resolveMidTurnUpgrade 执行中升档目标（Phase ①）', () => {
  test('default 档 → 升到强链 head（含 ref 前缀、以及链外基线）', () => {
    expect(resolveMidTurnUpgrade({ currentModel: 'qwen3.6-flash' })).toBe('glm-5.3');
    expect(resolveMidTurnUpgrade({ currentModel: 'lobsterai-server/qwen3.6-flash' })).toBe('glm-5.3');
    // agent 基线多为 c-sonnet-4-6：不在强链 → 判 default 档 → 该升。
    expect(resolveMidTurnUpgrade({ currentModel: 'lobsterai-server/c-sonnet-4-6' })).toBe('glm-5.3');
  });

  test('已在强档 → null（没得升；且强档下的连续失败更像外部服务问题）', () => {
    for (const model of ['glm-5.3', 'deepseek-v4-pro-0813', 'kimi-k2.6', 'glm-5.1']) {
      expect(resolveMidTurnUpgrade({ currentModel: model })).toBeNull();
    }
    // ref 前缀同样判进强档。
    expect(resolveMidTurnUpgrade({ currentModel: 'lobsterai-server/glm-5.3' })).toBeNull();
  });

  test('空 current → null（无从判断档位）', () => {
    expect(resolveMidTurnUpgrade({ currentModel: '' })).toBeNull();
    expect(resolveMidTurnUpgrade({ currentModel: null })).toBeNull();
    expect(resolveMidTurnUpgrade({ currentModel: undefined })).toBeNull();
  });

  test('目标已在 tried → null（不回头重试，ref 前缀同样命中）', () => {
    expect(resolveMidTurnUpgrade({
      currentModel: 'qwen3.6-flash',
      triedModels: ['glm-5.3'],
    })).toBeNull();
    expect(resolveMidTurnUpgrade({
      currentModel: 'qwen3.6-flash',
      triedModels: ['lobsterai-server/glm-5.3'],
    })).toBeNull();
  });

  test('目录过滤：head 下架 → 顺延到目录里最靠前的 live 候选', () => {
    expect(resolveMidTurnUpgrade({
      currentModel: 'qwen3.6-flash',
      availableModelIds: new Set(['deepseek-v4-pro-0813', 'kimi-k2.6']),
    })).toBe('deepseek-v4-pro-0813');
  });

  test('带维度 → 维度链 head（与「选目标」同一把尺子）', () => {
    injectDimensionFixture();
    // reasoning 维度链头是 flash-0731（维度分 79.7），与综合链 head 不同 ——
    // 这正是 Phase 3「按任务类型选模型」在执行中升档上的延续。
    expect(resolveMidTurnUpgrade({ currentModel: 'qwen3.6-flash', dimension: 'reasoning' }))
      .toBe('deepseek-v4-flash-0731');
    // general / null → 恒等重排，回到综合链序（动态链 head = score 最高者，
    // 夹具里是 kimi-k2.6 70.9 —— 与静态链的产品指定 glm-5.3 不同，排序交给数据）。
    expect(resolveMidTurnUpgrade({ currentModel: 'qwen3.6-flash', dimension: 'general' })).toBe('kimi-k2.6');
    expect(resolveMidTurnUpgrade({ currentModel: 'qwen3.6-flash', dimension: null })).toBe('kimi-k2.6');
  });
});

/**
 * 动态候选链（2026-11-09 评分/队列动态化）。锁的行为契约：
 *  ① group 分档（佳彤口径：'3' 顶级 / '2' 主力 → strong，'1' 极速 → default，
 *     group 缺失/未知 → default 保守档）；
 *  ② 档内 score 降序、同分保目录原序、无分殿后（null ≠ 0 分，不惩罚不优待）；
 *  ③ modelType === 2（生图）与手选专用模型（xjyh-ds-flash）彻底不进链；
 *  ④ 目录缺场 / 两档全空 → 回退静态链（同一引用，行为与动态化前逐字相同）；
 *  ⑤ provider 惰性读取：换目录内容后下一次调用即时可见（ws 增减模型的链路）。
 */
describe('getAutoFailoverCandidateChains 动态候选链（2026-11-09）', () => {
  const CHAIN_FIXTURE: readonly ModelRoutingCatalogEntry[] = [
    // strong 档（group '3' / '2'）：score 降序 + 无分殿后
    { modelId: 'kimi-k2.6', group: '2', score: 70.9 },
    { modelId: 'deepseek-v4-pro-0813', group: '3', score: 69.1 },
    { modelId: 'glm-5.3', group: '3', score: 61.3 },
    { modelId: 'no-score-strong', group: '3' },
    // default 档（group '1' / 缺失）
    { modelId: 'qwen3.6-flash', group: '1', score: 54.3 },
    { modelId: 'xjyh-ds-flash', group: '1', score: 90.0 },
    { modelId: 'groupless-model', score: 40.0 },
    // 生图模型：不进链
    { modelId: 'doubao-seedream-4-0', group: '1', modelType: 2, score: 88.0 },
  ];

  beforeEach(() => {
    setModelRoutingCatalogProvider(() => CHAIN_FIXTURE);
  });

  test('目录在场 → 按 group 分档 + score 降序构链；无分殿后、group 缺失归 default', () => {
    const chains = getAutoFailoverCandidateChains();
    expect(chains.strong).toEqual(['kimi-k2.6', 'deepseek-v4-pro-0813', 'glm-5.3', 'no-score-strong']);
    expect(chains.default).toEqual(['qwen3.6-flash', 'groupless-model']);
  });

  test('手选专用模型（xjyh-ds-flash）与生图模型（modelType 2）彻底不进链', () => {
    const chains = getAutoFailoverCandidateChains();
    const all = [...chains.strong, ...chains.default];
    expect(all).not.toContain('xjyh-ds-flash');
    expect(all).not.toContain('doubao-seedream-4-0');
  });

  test('目录缺场（null / 空数组）→ 回退静态链（同一引用：既有「期望 glm-5.3」断言的恒等分支）', () => {
    setModelRoutingCatalogProvider(() => null);
    expect(getAutoFailoverCandidateChains()).toBe(AUTO_FAILOVER_CANDIDATE_CHAINS);
    setModelRoutingCatalogProvider(() => []);
    expect(getAutoFailoverCandidateChains()).toBe(AUTO_FAILOVER_CANDIDATE_CHAINS);
  });

  test('两档全空 → 整体回退静态链（auto 不能没有保底，2026-09-17 产品决定）', () => {
    setModelRoutingCatalogProvider(() => [{ modelId: 'only-image-model', modelType: 2 }]);
    expect(getAutoFailoverCandidateChains()).toBe(AUTO_FAILOVER_CANDIDATE_CHAINS);
  });

  test('动态链驱动 resolveNextAutoFailoverModel：已试跳过按新链序走', () => {
    expect(resolveNextAutoFailoverModel({ tier: 'strong', triedModels: ['kimi-k2.6'] }))
      .toBe('deepseek-v4-pro-0813');
    expect(resolveNextAutoFailoverModel({ tier: 'default', triedModels: [] }))
      .toBe('qwen3.6-flash');
  });

  test('动态链驱动 resolveTierForModel：group 分档决定档位', () => {
    expect(resolveTierForModel('no-score-strong')).toBe('strong');
    expect(resolveTierForModel('groupless-model')).toBe('default');
    // xjyh-ds-flash 不在链里 → default：只影响 auto 台账/兜底判档，手选态不受影响。
    expect(resolveTierForModel('xjyh-ds-flash')).toBe('default');
  });

  test('provider 惰性读取：目录刷新（ws model-list-update）后下一次调用即时可见', () => {
    setModelRoutingCatalogProvider(() => [{ modelId: 'fresh-model', group: '2', score: 50.0 }]);
    const chains = getAutoFailoverCandidateChains();
    // 一档空一档非空不整体回退 —— 空档是数据事实。
    expect(chains.strong).toEqual(['fresh-model']);
    expect(chains.default).toEqual([]);
  });
});

describe('isAutoFailoverManualOnlyModel 手选专用判定', () => {
  test('xjyh-ds-flash 命中（含 ref 前缀与首尾空白）', () => {
    expect(isAutoFailoverManualOnlyModel('xjyh-ds-flash')).toBe(true);
    expect(isAutoFailoverManualOnlyModel('lobsterai-server/xjyh-ds-flash')).toBe(true);
    expect(isAutoFailoverManualOnlyModel('  xjyh-ds-flash  ')).toBe(true);
  });

  test('其他模型 / 空值不命中', () => {
    expect(isAutoFailoverManualOnlyModel('glm-5.3')).toBe(false);
    expect(isAutoFailoverManualOnlyModel('')).toBe(false);
    expect(isAutoFailoverManualOnlyModel(null)).toBe(false);
    expect(isAutoFailoverManualOnlyModel(undefined)).toBe(false);
  });
});

/**
 * Medium 轮按 category 维度路由到主力模型池（2026-11-11 海总拍板）。
 *
 * 修复前 medium 轮 `effectiveModel = currentModel`（agent 默认模型），完全不参与
 * 模型选择——实测 5 个真实任务里 4 个 medium 全跑默认 qwen3.7-max，「按类别动态
 * 选模型」在 medium 档缺失。这组用例锁定：池内按维度重排、方向闸不降级、开关默认开。
 */
describe('medium 轮主力池路由', () => {
  // 模拟平台 group='2' 的主力池（顺序即池内原始序，维度重排会覆盖它）
  const MEDIUM_POOL = ['qwen3.6-plus', 'qwen3.5-plus', 'glm-5.1', 'g-5.4-mini'];

  test('开关默认开；COWORK_MEDIUM_ROUTE=0/false 才关', () => {
    expect(isMediumRouteEnabled({} as NodeJS.ProcessEnv)).toBe(true);
    expect(isMediumRouteEnabled({ COWORK_MEDIUM_ROUTE: '1' } as NodeJS.ProcessEnv)).toBe(true);
    expect(isMediumRouteEnabled({ COWORK_MEDIUM_ROUTE: '0' } as NodeJS.ProcessEnv)).toBe(false);
    expect(isMediumRouteEnabled({ COWORK_MEDIUM_ROUTE: 'FALSE' } as NodeJS.ProcessEnv)).toBe(false);
  });

  test('池为空 → 返回空串（medium 不换模型，回退修复前行为）', () => {
    expect(resolveMediumTierModel([], null, 'code')).toBe('');
    expect(isMediumRouteAllowed('qwen3.7-max', '', MEDIUM_POOL)).toBe(false);
  });

  test('池内按维度重排：不同 category 落到不同 head', () => {
    const noCatalog = null;
    const code = resolveMediumTierModel(MEDIUM_POOL, noCatalog, 'code');
    const instruction = resolveMediumTierModel(MEDIUM_POOL, noCatalog, 'instruction');
    // 池内没有该维度分数的模型 → 走链序（evidence 级 2），head 是池首
    expect(code).toBeTruthy();
    expect(instruction).toBeTruthy();
    // general / null → 恒等返回池序，head 是池首
    expect(resolveMediumTierModel(MEDIUM_POOL, noCatalog, 'general')).toBe(MEDIUM_POOL[0]);
    expect(resolveMediumTierModel(MEDIUM_POOL, noCatalog, null)).toBe(MEDIUM_POOL[0]);
  });

  test('目录过滤：池首下架 → 顺延到池内最靠前的 live 候选', () => {
    const live = new Set(['qwen3.5-plus', 'glm-5.1']);
    expect(resolveMediumTierModel(MEDIUM_POOL, live, null)).toBe('qwen3.5-plus');
  });

  test('方向闸：当前不在主体池（默认模型 / 强档模型）→ 允许切到池 head', () => {
    // agent 默认 qwen3.7-max 虽在 strong 链里，但 medium 轮本就该收敛到主力档
    // （按强链判断会把所有 medium 轮拦死——这里是该规则的回归锚点）。
    expect(isMediumRouteAllowed('qwen3.7-max', 'qwen3.6-plus', MEDIUM_POOL)).toBe(true);
    // 上轮强档升档模型（g-5.5）→ medium 轮同样收敛到主力池
    expect(isMediumRouteAllowed('g-5.5', 'qwen3.6-plus', MEDIUM_POOL)).toBe(true);
  });

  test('方向闸：池内位次只能更靠前，不能更靠后', () => {
    // 池序 qwen3.6-plus(0) > qwen3.5-plus(1) > glm-5.1(2) > g-5.4-mini(3)
    expect(isMediumRouteAllowed('glm-5.1', 'qwen3.6-plus', MEDIUM_POOL)).toBe(true);
    expect(isMediumRouteAllowed('qwen3.6-plus', 'glm-5.1', MEDIUM_POOL)).toBe(false);
    // 同一模型 → 不换
    expect(isMediumRouteAllowed('qwen3.6-plus', 'qwen3.6-plus', MEDIUM_POOL)).toBe(false);
  });

  test('方向闸：当前模型已下架 → 必须换掉', () => {
    const live = new Set(['qwen3.6-plus']);
    expect(isMediumRouteAllowed('retired-model', 'qwen3.6-plus', MEDIUM_POOL, null, live)).toBe(true);
  });

  test('池分组：主力(group=2) ∪ 极速(group=1) 入池，顶级(group=3) 排除', () => {
    // 2026-11-11 扩充：group=2 只有 4 个模型，glm-5.1 在 8/9 维度通吃，
    // 「按类别」退化成恒定。极速档并入后 reasoning/knowledge/math 才能分化。
    expect(isMediumPoolGroup('2')).toBe(true);
    expect(isMediumPoolGroup('1')).toBe(true);
    // 平台字段可能是数字（group 未强类型化）→ 归一化后同判
    expect(isMediumPoolGroup(2)).toBe(true);
    expect(isMediumPoolGroup(1)).toBe(true);
    expect(isMediumPoolGroup(' 2 ')).toBe(true);
    // 顶级留给 complex 轮的 strong 链；未分组/非法值一律排除
    expect(isMediumPoolGroup('3')).toBe(false);
    expect(isMediumPoolGroup(3)).toBe(false);
    expect(isMediumPoolGroup('0')).toBe(false);
    expect(isMediumPoolGroup('')).toBe(false);
    expect(isMediumPoolGroup(null)).toBe(false);
    expect(isMediumPoolGroup(undefined)).toBe(false);
  });

  test('扩充效果：极速档模型在 reasoning/knowledge/math 顶掉 glm-5.1', () => {
    setModelRoutingCatalogProvider(() => MODERN_CATALOG);
    // deepseek 系 reasoning 79.7 / knowledge 61.2 / math 80.0 均高于
    // glm-5.1（62.9 / 55.0 / 64.1）——这三个维度不再恒选 glm-5.1。
    const expanded = [...MEDIUM_POOL, 'deepseek-v4.1-flash-1017', 'deepseek-v4-flash-0731'];
    expect(resolveMediumTierModel(expanded, null, 'reasoning')).toMatch(/^deepseek-/);
    expect(resolveMediumTierModel(expanded, null, 'knowledge')).toMatch(/^deepseek-/);
    expect(resolveMediumTierModel(expanded, null, 'math')).toMatch(/^deepseek-/);
    // 反向护栏：code/agent 维度仍是 glm-5.1（极速档在该维度没有更高分），
    // 扩充不能变成「所有维度都换模型」。
    expect(resolveMediumTierModel(expanded, null, 'code')).toBe('glm-5.1');
    expect(resolveMediumTierModel(expanded, null, 'agent')).toBe('glm-5.1');
  });
});

/**
 * Simple 轮收敛到极速池 head（2026-11-12 海总拍板）。
 *
 * 修复前 simple 轮（含打招呼 `rule=greeting` 腿）`effectiveModel = currentModel`
 * —— 而 agent 默认模型是后端目录 isDefaultText=1 的 qwen3.7-max（group3 旗舰）
 * 时，最轻的寒暄请求跑最贵的档（2026-11-12 测试机与 dev 双复现）。这组用例
 * 锁定：group=1 池内按综合分取 head、目录过滤顺延、排除口径、开关默认开。
 */
describe('simple 轮极速池收敛', () => {
  // 以 2026-11-12 test 目录为原型的合成夹具：group=1 三家 L120，
  // group=2/3 各有代表——断言只依赖「谁在极速组、综合分谁高」这个结构。
  const SIMPLE_CATALOG: readonly ModelRoutingCatalogEntry[] = [
    { modelId: 'deepseek-v4.1-flash-1017', group: '1', score: 65 },
    { modelId: 'deepseek-v4-flash-0731', group: '1', score: 55 },
    { modelId: 'qwen3.6-plus', group: '2', score: 60.9 },
    { modelId: 'qwen3.7-max', group: '3', score: 67.6 },
  ];

  test('开关默认开；COWORK_SIMPLE_ROUTE=0/false 才关', () => {
    expect(isSimpleRouteEnabled({} as NodeJS.ProcessEnv)).toBe(true);
    expect(isSimpleRouteEnabled({ COWORK_SIMPLE_ROUTE: '1' } as NodeJS.ProcessEnv)).toBe(true);
    expect(isSimpleRouteEnabled({ COWORK_SIMPLE_ROUTE: '0' } as NodeJS.ProcessEnv)).toBe(false);
    expect(isSimpleRouteEnabled({ COWORK_SIMPLE_ROUTE: 'FALSE' } as NodeJS.ProcessEnv)).toBe(false);
  });

  test('目录缺场 → 返回空串（simple 不换模型，honest-error 契约）', () => {
    expect(resolveSimpleBaselineModel(null)).toBe('');
    expect(resolveSimpleBaselineModel(new Set(['x']))).toBe('');
  });

  test('极速组内按综合分取 head：group=2/3 分更高也不越组', () => {
    setModelRoutingCatalogProvider(() => SIMPLE_CATALOG);
    // qwen3.7-max(67.6) / qwen3.6-plus(60.9) 分数都不低，但 simple 只认极速组：
    // head 必须是 group=1 里综合分最高的 deepseek-v4.1-flash-1017(65)。
    expect(resolveSimpleBaselineModel(null)).toBe('deepseek-v4.1-flash-1017');
    // 目录顺序也不能救低分者：把 0731 挪到目录首位仍按分排。
    setModelRoutingCatalogProvider(() => [SIMPLE_CATALOG[1], ...SIMPLE_CATALOG.filter((_, i) => i !== 1)]);
    expect(resolveSimpleBaselineModel(null)).toBe('deepseek-v4.1-flash-1017');
  });

  test('head 被下架 → 顺延极速组内下一个 live 候选，组内全灭 → 空串', () => {
    setModelRoutingCatalogProvider(() => SIMPLE_CATALOG);
    expect(resolveSimpleBaselineModel(new Set(['deepseek-v4-flash-0731'])))
      .toBe('deepseek-v4-flash-0731');
    // 极速组两个 live 候选都下架 → 宁可空串也不无中生有（不留 currentModel
    // 的调用方语义，也不把 group=2 抬进来）。
    expect(resolveSimpleBaselineModel(new Set(['qwen3.6-plus', 'qwen3.7-max']))).toBe('');
  });

  test('排除口径与动态构链同款：生图模型与手选专用模型不进池', () => {
    setModelRoutingCatalogProvider(() => ([
      { modelId: 'image-model', group: '1', modelType: 2, score: 99 },
      { modelId: 'xjyh-ds-flash', group: '1', score: 98 },
      { modelId: 'plain-flash', group: '1', score: 70 },
      { modelId: 'scoreless-flash', group: '1' },
    ]));
    // 生图 + 手选专用（AUTO_FAILOVER_MANUAL_ONLY_MODELS，产品决定它只服务
    // 手选）都被排除，head 落到 plain-flash；无分模型殿后但不被淘汰。
    expect(resolveSimpleBaselineModel(null)).toBe('plain-flash');
    // plain-flash 下架 → 顺延到无分候选（保持目录序，-1 分不判死刑）。
    expect(resolveSimpleBaselineModel(new Set(['scoreless-flash']))).toBe('scoreless-flash');
  });

  test('极速组整个没配（平台未下 group=1）→ 空串，保持现状不换', () => {
    setModelRoutingCatalogProvider(() => [
      { modelId: 'qwen3.7-max', group: '3', score: 67.6 },
      { modelId: 'qwen3.6-plus', group: '2', score: 60.9 },
    ]);
    expect(resolveSimpleBaselineModel(null)).toBe('');
  });
});
