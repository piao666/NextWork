/**
 * Auto-mode model failover (2026-09-17 leader decision ①: "auto 模式不能
 * 写死，需要有保底" — a model the backend disabled, an overloaded model or
 * a rate-limited model must switch to the next candidate and retry the turn
 * instead of surfacing the raw error to the user).
 *
 * Scope (mirrors the 0914 review #10 plan plus the 2026-09-17 addition):
 * - Switchable failures: rate_limit / overloaded / server_error (failover
 *   reason or provider failure kind) and the LobsterAI HTTP 403 shape
 *   (model disabled/removed server-side — the "后端把模型关了" case).
 * - NOT switchable: auth / billing (account problems follow the account,
 *   not the model), 400-class parameter errors (a different model mostly
 *   fails the same way).
 * - 2026-11-10 用户改判（推翻 2026-10-14 的「timeouts 不换」那条）：
 *   auto 态下**任何报错形态**（含 timeout）在同模型重试 3 次用尽后一律换
 *   下一个候选。旧白名单把「无可用渠道」503 被引擎归成的 timeout 关在闸外
 *   （2026-11-09 现场 deepseek-v4-flash 渠道下线 12 连挂，auto 只会
 *   switch-not-allowed 放弃）。真断链 / 账号类在 coworkTurnRecovery 与
 *   adapter 的前置闸拦住，不烧预算；本表只影响「哪些形态命中即换、零重试」
 *   —— timeout 仍属 retryable（先重试 3 次、用尽再换），不在本表加条目。
 *
 *   "Not switchable" does NOT mean the engine recovers timeouts for us
 *   (corrected 2026-10-14 after the production "模型响应超时" report). The
 *   engine's own same-model idle retry (`MAX_SAME_MODEL_IDLE_TIMEOUT_RETRIES
 *   = 1`) additionally requires `canRestartForLiveSwitch` — zero tool calls
 *   and zero assistant text **within the current attempt** — so the common
 *   shape (a long tool chain, then silence while the model writes the
 *   answer) never reaches it. And the `models.providers.<id>.timeoutSeconds`
 *   ceiling that would lift the 120s cloud default only exists from engine
 *   2026.8.1 on. App-side same-model retries are therefore the only backstop
 *   we control; see coworkTurnRecovery.ts.
 * - Candidates are DOMESTIC ONLY (0914 review #1 red line: auto mode never
 *   routes to overseas models). Ordered chains measured from the 0911/0914
 *   probes (docs/复杂度路由/问题统计与处置台账.md §三) plus the 2026-09-17
 *   leader-named picks glm-5.3 / glm-5.2. When a live model-catalog snapshot
 *   is available, candidates missing from the catalog are skipped so a
 *   retired model is never re-selected; without a snapshot the chain runs
 *   as-is (the tried-list still prevents loops).
 *
 * Pure module: no fs, no electron imports; the adapter injects the catalog
 * snapshot, so this stays unit-testable. Its ONE local import is
 * `intentModelRouting` (pure data + pure functions — no IO, no env, no
 * electron) for the Phase 3 dimension-ordered strong-chain pick. The
 * dependency is one-way on purpose: `intentModelRouting` re-implements id
 * normalization instead of importing from here, so no cycle forms (see its
 * `toShortId` comment).
 */

/**
 * ══ 改这条链路之前必读（产品纪律，2026-09-22 用户点名要求写进代码）══
 *
 * 模型自动切换**只属于 auto 模式**。判据是渲染层按**会话**判出的模式
 * （renderer services/modelModePreference.ts，2026-09-24 起按会话归属，不再是
 * 一枚 app 级 localStorage 键），经 preload → main 各 handler → adapter 的
 * startSession/continueSession → runTurn 的 `manualModelSelection` 一路透传
 * （这条链任何一段漏传都会退化成"恒为 false"，等于把用户的手选当 auto，
 * 改动时务必逐段确认）。**不是**"会话里有没有 override" —— override 可能是
 * 系统自己写进去的脏数据，也可能是用户真的选了它，光看数据层分不出来。
 *
 * 1) auto 态：引擎报错就自己换模型重试，用户不该看到引擎报错（"只要报错就
 *    自己换模型"）。候选**只**从下面的 AUTO_FAILOVER_CANDIDATE_CHAINS 里取：
 *    按 tier 顺序走、跳过已试过的、再按实时清单过滤掉已下架的；链走完还失败
 *    才把原始错误交出去，绝不循环、绝不自造候选。
 *    ⚠️ 2026-10-14 起「换模型」**不再一击即换**：一轮失败先在同一模型上重试
 *    （默认 3 次、带退避），用尽才轮到本模块挑下一个候选。这条**顺序与预算**的
 *    状态机在 `coworkTurnRecovery.ts`（resolveTurnRetryPlan），本模块仍只负责
 *    「候选是谁」（resolveNextAutoFailoverModel）与「哪些形态可换」的判据。
 * 2) 手选态：用户选了啥就是啥。模型下架 / 被禁用 / 报 403 / "model not
 *    allowed" —— 一律**不动**这个选择，也不换模型重试，把引擎的原始报错如实
 *    展示，由用户自己改（2026-09-22 用户原话："非 auto 模式下用户选择了啥
 *    模型就展示啥模型，报错也展示"、"不要改，auto 模式才改"）。看着像脏数据的
 *    陈旧引用同理：手选态下宁可让它报错，也不能替用户清掉或换掉。
 *    ⚠️ 2026-10-20 用户改判（**推翻**上面 2026-10-14 那句）：手选态**同模型重试
 *    照走**（默认 3 次、带退避），用尽即把引擎原始报错如实交出去。用户原话
 *    「非 auto 的时候，报错。改下，3 次自动重试，超过了还是显示异常」。
 *    也就是说第 2 条纪律现在只剩「**不换模型**」这一半 —— 那是不变的核心；
 *    「连重试也不做」那一半已交还给 coworkTurnRecovery.ts 的同模型重试链。
 *    判据与实现见 openclawRuntimeAdapter.ts 的 maybeAutoRetryTurn 护栏
 *    （策略在 coworkTurnRecovery.ts）。
 * 3) 换模型时**只走路由链**，绝不能把用户手选的模型、或非 auto 路径上的模型
 *    当成候选 —— 那等于把用户的选择偷偷搬进 auto 的路由里。
 * 4) 媒体生成轮（2026-10-10，生图/生视频）：**忽略手选的对话模型**，本轮由 agent
 *    默认模型驱动 —— 手选模型跑不了不该连累一轮生图（用户实测：手选 kimi-k3 后
 *    「生成一张粉色沙滩大海的图片」直接弹「当前模型配置暂不兼容」，图没生成）。
 *    判据与边界（只看本轮措辞、普通轮零影响）见 src/main/mediaTurnModelRouting.ts。
 *    它借的是**上面两把既有刀**（手选短路），不是第三种 auto 模式：**不许**给媒体轮
 *    派 auto failover 候选，更**不许**在媒体轮里 updateAgent 换基线 —— 忽略手选但
 *    **不写回**（不清 session.modelOverride、不改 agent 默认模型）是硬约束。
 *
 * 落点清单（动其中任何一处，都回到这份纪律复核一遍）：
 *   - main.ts   resolveCoworkRunModelRef —— auto 态的陈旧引用清理
 *   - main.ts   ensureServerModelReadyForRunWithAutoFailover —— 候选重试
 *   - adapter   runTurn 的陈旧引用清理、resolveStartupModelRejectionFailover
 *   - adapter   引擎档位路由升级、vision 路由
 *   - adapter   错误后 failover（chat.final 分支）
 * 所有落点都必须带 `options.manualModelSelection !== true` 这一刀；媒体轮的落点
 * 额外带 `mediaGenerationTurn !== true` —— 语义同样是「不换模型」，但对媒体轮而言
 * 「不写库」是硬约束，任何新写点都要先回到这份纪律复核。
 */

import { isProviderRateLimitText, isUpstreamEndpointClosedError } from '../../../common/coworkErrorClassify';
import type { ServerModelMetadata } from '../claudeSettings';
import type { IntentDimension } from './intentModelRouting';
import { getModelRoutingCatalog, resolveDimensionOrderedChain } from './intentModelRouting';

/** Structural subset of OpenClawSafeRuntimeErrorMetadata — kept local so
 * this module does not import the 12k-line adapter. */
export type AutoFailoverErrorMetadata = {
  failoverReason?: string;
  providerRuntimeFailureKind?: string;
  provider?: string;
  httpCode?: string;
};

const SWITCHABLE_FAILOVER_REASONS = new Set(['rate_limit', 'overloaded', 'server_error']);
const SWITCHABLE_FAILURE_KINDS = new Set(['rate_limit', 'overloaded', 'empty_response', 'upstream_html']);

/** Reason that marks the model as gone/forbidden server-side (the
 * "backend disabled the model" case, e.g. the 2026-09-16 pro-403). */
/**
 * The provider prefix every server-side model ref carries
 * (`lobsterai-server/qwen3.6-flash`). Exported so the cron fallback planner can
 * restore it when a job's model ref was cleared and the prefix is no longer
 * recoverable from the job itself — the candidate chains are all server-side
 * models, so this is the only prefix they can appear under.
 */
export const PROVIDER_LOBSTERAI_SERVER = 'lobsterai-server';
const HTTP_FORBIDDEN = '403';

/**
 * 引擎在**模型注册表**层拒绝一个 ref 的原文 —— 这个模型已被服务端下架。
 *
 * 现场（诊断包 2026-10-13 d7a23739，macOS 生产 1.0.1）：
 *   `Unknown model: lobsterai-server/deepseek-v4.1-flash. Found
 *    agents.defaults.models["lobsterai-server/deepseek-v4.1-flash"], but no
 *    matching models.providers["lobsterai-server"].models[] entry.`
 * errorDetail 里只有 `{provider, model, modelSource, rawErrorMessage}` ——
 * 没有 httpCode、没有 failoverReason、没有 providerRuntimeFailureKind，
 * 上面三条结构化判据一条都不中，于是 auto 模式**完全不换模型**，把引擎报错
 * 原样扔给用户（用户原话："auto 模式应该要切换"）。
 *
 * 与限流那条同族：形态**明确可归类**（不属于"未知形态"），且换一个还在清单
 * 里的模型必然解决 —— 所以补这条文本判据不违反"未知形态不换模型"的纪律。
 *
 * 两条片段同时命中才算：单独的 `Unknown model` 可能出现在别的文案里，
 * `no matching models.providers` 才是引擎源码
 * （openclaw/src/agents/embedded-agent-runner/model.ts）里那段诊断的稳定特征。
 */
export const isRetiredServerModelText = (text: string | null | undefined): boolean => {
  const value = text?.trim();
  if (!value) return false;
  return /Unknown model/i.test(value) && /no matching models\.providers/i.test(value);
};

/**
 * True when a failed turn with this metadata should try the next auto
 * candidate instead of failing the turn. Absent metadata (unclassifiable
 * engine failures) does NOT fail over — an unknown shape gets the honest
 * error, not a silent model swap.
 *
 * 唯一的例外是**限流**（2026-10-09 反馈包 01a9b4bb）：引擎把限流以 user-copy 文本
 * 透传，结构化字段可能一个都不带（现场 `errorDetail` 里只剩
 * `{provider, model, modelSource, rawErrorMessage}`，`failoverReason` 缺失），
 * 而它恰恰是最该换模型的一种失败 —— TPM 是**按模型**计的（原文
 * `limit is exceeded for model: deepseek-v4.1-flash`），换一个模型立刻绕开窗口，
 * 用户当场拿到结果。所以给这一族补文本判据（`errorText`）；其余「未知形态」
 * 照旧不换，那条纪律没动。
 *
 * 文本判据复用 ERROR_RULES 的规则表顺序（见 isProviderRateLimitText），
 * 欠费 / 账号类不会被误判成限流。
 */
export function isAutoFailoverEligibleError(
  metadata: AutoFailoverErrorMetadata | undefined,
  errorText?: string | null,
): boolean {
  const meta = metadata ?? {};

  const failoverReason = meta.failoverReason?.trim();
  if (failoverReason && SWITCHABLE_FAILOVER_REASONS.has(failoverReason)) {
    return true;
  }

  const failureKind = meta.providerRuntimeFailureKind?.trim();
  if (failureKind && SWITCHABLE_FAILURE_KINDS.has(failureKind)) {
    return true;
  }

  // Model disabled/removed server-side: the LobsterAI 403 access-denied
  // shape. A user-picked model still surfaces the error (picked sessions
  // never enter the failover path), an auto session switches candidates.
  if (
    meta.provider?.trim() === PROVIDER_LOBSTERAI_SERVER
    && meta.httpCode?.trim() === HTTP_FORBIDDEN
  ) {
    return true;
  }

  // 文本兜底：引擎没给结构化字段，但原文明确是上游限流。
  if (isProviderRateLimitText(errorText)) {
    return true;
  }

  // 文本兜底之二：模型已被服务端下架，引擎在注册表层直接拒绝（判据见
  // isRetiredServerModelText）。同理 —— 换模型必能绕开。
  if (isRetiredServerModelText(errorText)) {
    return true;
  }

  // 文本兜底之三（2026-11-12，nextclaw-electron 76e8fdcb 同源补全）：上游把
  // 模型 endpoint 关了整条下线 —— `InvalidEndpoint.ClosedEndpoint` /
  // `targeted an endpoint that is currently closed` /
  // `The model X has been offline` 三种窄判词（isUpstreamEndpointClosedError）。
  // 现场：2026-11-12 dev 实例 strong 轮升级到 glm-5.1（目录 enabled、渠道
  // 上游已下线，目录与渠道天然存在同步窗口），每轮 400 被 a) 归类层洗成
  // RequestParameterInvalid、b) 本函数与 isRetiredServerModelText 全不认 ——
  // auto 会话把引擎报错原样甩给用户，违背「auto 模式应该要切换」（2026-10-13
  // 同族先例）。与 retired/限流同纪律：形态明确可归类（三种专用判词，宽判
  // 会误伤限流/容量提示）、换模型必然解决 —— 不碰「未知形态不换模型」。
  // （2026-11-16 自 model_router 89848866 移植。）
  if (isUpstreamEndpointClosedError(errorText ?? '')) {
    return true;
  }

  return false;
}

export type AutoFailoverTier = 'strong' | 'default';

/**
 * Domestic candidate chains, quality-ordered within each tier. The failing
 * model is skipped by the tried-list, not by chain position — a chain entry
 * that is the session's baseline simply never wins resolution.
 *
 * Ordering source (2026-09-21): the algorithm handbook's composite leaderboard
 * (docs/复杂度路由/复杂度路由技术开发手册.md §榜单) — sorted by 综合分
 * descending, overseas models excluded per the 0914 red line. Tier membership
 * is a MANUAL product call, NOT a score threshold: the old "≥60 strong,
 * <60 fast" boundary was struck down by the algorithm team on 2026-11-09
 * (new-era scores coincidentally reproduce the split — 58~60 has no models —
 * but that is a data coincidence, not the criterion; see the handbook's
 * tombstone note under §8.1). The handbook's own tier pools are replaced
 * by this ranking; `glm-5.2` / `glm-5.3` / `kimi-k2.6` stay in the chain even
 * though the local test catalog lacks them (test and production catalogs
 * differ; the catalog filter below drops genuinely retired ids at runtime).
 *
 * `glm-5.3` leads the strong chain and `deepseek-v4-pro-0813` follows: an
 * explicit 2026-09-21 product call (Zhipu preferred in real use), overriding
 * the leaderboard's score order for these two slots only. `glm-5.3` carries
 * no leaderboard score; the rest of the chain keeps the descending-score
 * order. `qwen3.7-max` ranks 67.6 here; the 0911 token-proxy read it at
 * ttft 8.99s, but the 2026-11-15 direct measurement landed at 1200ms (see
 * intentModelRouting MODEL_TTFT_MS), which passes the 3000ms latency gate.
 * （2026-11-16 自 model_router 同步 11-10 的继任模型入链。） */
export const AUTO_FAILOVER_CANDIDATE_CHAINS: Record<AutoFailoverTier, readonly string[]> = {
  strong: [
    'glm-5.3',                    // product pick — Zhipu first（2026-11-10 测试目录已下架；链位保留判档/历史目录兼容）
    'g-5.5',                      // 11-10 入链：Zhipu 系继任（网关映射 mog-6），插产品 pick 顺延位；est 借 glm-5.2
    'deepseek-v4-pro-0813',       // 69.1
    'kimi-k2.6',                  // 70.9（2026-11-10 目录 enabled=0）
    'kimi-k3.1-pro',              // 11-10 入链：kimi pro 系继任 k2.6 位；est 借 kimi-k2.6
    'glm-5.2',                    // 68.1（目录已下架）
    'qwen3.7-max',                // 67.6（0911 proxy 8.99s 作废；2026-11-15 直连实测 1200ms 过闸）
    'kimi-k2.5',                  // 65.2（目录已下架）
    'kimi-k3',                    // 11-10 入链：kimi 标准系继任 k2.5 位；est 借 kimi-k2.5
    'doubao-seed-2-0-pro-260215', // 63.5
    'glm-5.1',                    // 62.9
    'deepseek-v4-flash-0731',     // 61.6
    'deepseek-v4.1-flash-1017',   // 11-10 入链：ds flash 系继任；est 借 v4-flash-0731（probe 1.4s 全场最快）
    'qwen3.5-flash',              // 61.4
    'qwen3.6-plus',               // 60.9
  ],
  default: [
    'MiniMax-M2.5',                // 54.9
    'qwen3.6-flash',               // 54.3
    'doubao-seed-2-0-lite-260215', // 50.1
    'doubao-seed-2-0-mini-260215', // 44.6
    'qwen3.5-plus',                // 42.3
  ],
};

/**
 * 手选专用（manual-only）模型：**彻底不进 auto 候选链**，要用只能用户手动选。
 *
 * 与 AUTO_FAILOVER_UNFIT_MODELS 的分工：那份是「能力证伪」——不挑它当候选、但
 * 链里保留判档位置；这份是连链都不进。2026-11-09 用户需求原话：「xjyh-ds-flash
 * 是咱们自己部署的模型，性能有限，不要进入 auto 模型了，要使用的话让用户手动
 * 选」——自部署模型并发容量有限，auto 兜底/升档把它选中会把它打满，影响所有
 * 手动使用它的会话。
 *
 * 只作用于动态构链（getAutoFailoverCandidateChains）；静态回退链里本来就没有
 * 它（全库源码零引用，此前它进 auto 的唯一通道是 main.ts 的 primary 解析，那
 * 里另有一道闸）。手选态本来就不换模型，用户手选它不受任何影响。
 */
const AUTO_FAILOVER_MANUAL_ONLY_MODELS: ReadonlySet<string> = new Set([
  'xjyh-ds-flash',
]);

/**
 * 手选专用模型的静态元数据：服务端目录不下发这批模型，主进程的悬空模型守卫
 * （claudeSettings 的 catalog 校验）与引擎注册表（buildServerFallbackModels）
 * 需要「非目录但合法」的通道，否则手选它会被判成「已下架」无声换成目录默认
 * （2026-11-16 用户实测：选了 xjyh-ds-flash 发「你好」，实际跑 deepseek，
 * 日志 `no longer in the server catalog; falling back`）。
 * 渲染层入口见 modelSelectorModels.ts 的 MANUAL_ONLY_MODELS，三处同源同步。
 */
export const AUTO_FAILOVER_MANUAL_ONLY_MODEL_IDS: readonly string[] = [
  'xjyh-ds-flash',
];

/** 该模型是否为手选专用（见 AUTO_FAILOVER_MANUAL_ONLY_MODELS）—— auto 的一切
 * 自动选择（兜底候选、升档目标、direct 通道的 primary 兜底）都不得落到它身上。
 * 与 isAutoFailoverUnfitModel 同款形态：吃 ref 或裸 id，内部归一化。 */
export function isAutoFailoverManualOnlyModel(modelRef: string | undefined | null): boolean {
  const id = normalizeModelIdForFailover(modelRef ?? '');
  return id ? AUTO_FAILOVER_MANUAL_ONLY_MODELS.has(id) : false;
}

/**
 * 手选专用模型的运行时元数据（服务端不下发，主进程静态供给）。字段口径对齐
 * 服务端模型的「能跑」最低要求：openai 传输 + 支持工具调用 + agenticReady，
 * 否则会被 evaluateServerModelRunGate 拦下（ServerModelRunGateReason 三连拒）。
 */
export const AUTO_FAILOVER_MANUAL_ONLY_MODEL_METADATA: Record<string, ServerModelMetadata> = Object.fromEntries(
  AUTO_FAILOVER_MANUAL_ONLY_MODEL_IDS.map(modelId => [modelId, {
    modelId,
    modelName: modelId,
    provider: 'LobsterAI',
    apiFormat: 'openai',
    supportsImage: false,
    supportsVideo: false,
    supportsThinking: true,
    supportsToolCalling: true,
    agenticReady: true,
    contextWindow: 128_000,
    maxTokens: 8_192,
  }]),
);

/**
 * 当前生效的候选链（2026-11-09 评分/队列动态化，用户拍板「模型队列不要再写死
 * 了，改为模型列表获取的模型，并且收到 ws 通知模型动态增减」）：
 *
 * - 目录在场（main.ts 注入 provider 且 /modellist 已拉到数据）→ 按目录构链；
 * - 目录缺场（未登录 / 未注入 / 测试没配夹具）→ 返回静态
 *   AUTO_FAILOVER_CANDIDATE_CHAINS（**同一对象引用**），行为与动态化之前逐字
 *   相同 —— 既有测试里那批「期望 glm-5.3」的断言继续全绿，靠的就是这条恒等
 *   分支。
 *
 * 构链规则：
 * - 档位 = 服务端 group 字段（UI 分组同源，佳彤口径）：'3'（顶级）/ '2'（主力）
 *   → strong，'1'（极速）→ default；group 缺失或未知值 → default（保守档）。
 * - 排除 modelType === 2（生图模型不参与对话路由；同款排除先例见
 *   openclawConfigSync.ts 的引擎注册表构建）。
 * - 排除 AUTO_FAILOVER_MANUAL_ONLY_MODELS。
 * - 档内排序：综合分 score 降序，同分保持目录原序（稳定）；无分模型殿后、按
 *   目录原序 —— 「未评测」既不当 0 分惩罚、也不当高分优待（对接文档 §4.1 的
 *   null 语义），没有评分数据时退化为服务端 sortOrder 序。
 * - UNFIT 模型**保留在链里**：链还担着判档职责（见 AUTO_FAILOVER_UNFIT_MODELS
 *   注释），「别挑它当候选」由 resolveNextAutoFailoverModel 里那道过滤负责。
 * - 两档全空（目录里只剩生图 / 手选专用模型，现实里不该发生）→ 整体回退静态
 *   链：auto 不能没有保底（2026-09-17 产品决定），不能因为构不出链就变成
 *   「零候选」。
 *
 * ⚠️ 与静态链的已知差异：静态链里 glm-5.3 链头是 2026-09-21 的 product call
 * （当时它没有榜单分）；动态链按服务端 score 降序，glm-5.3（61.3）会排在
 * deepseek-v4-pro-0813（69.1）/ kimi-k2.6（70.9）之后 —— 排序交给数据，人工
 * 插位不再保留。真实升档 head 多数走维度重排（resolveDimensionOrderedChain），
 * score 顺序只影响「分类器没出结果」时的 head 与 failover 顺序。
 *
 * 每次调用现算现排：目录最多几十行、调用频率每轮几次，开销可忽略；**刻意不
 * 缓存** —— provider 惰性读取意味着服务端 / ws 刷新（model-list-update）对
 * 下一次调用即时可见，缓存反而要引入失效通知。
 */
export function getAutoFailoverCandidateChains(): Record<AutoFailoverTier, readonly string[]> {
  const catalog = getModelRoutingCatalog();
  if (!catalog || catalog.length === 0) {
    return AUTO_FAILOVER_CANDIDATE_CHAINS;
  }
  type Ranked = { id: string; score: number; index: number };
  const strong: Ranked[] = [];
  const fallback: Ranked[] = [];
  catalog.forEach((entry, index) => {
    const id = entry.modelId?.trim();
    if (!id) return;
    if (AUTO_FAILOVER_MANUAL_ONLY_MODELS.has(id)) return;
    if (entry.modelType === 2) return;
    const tier = entry.group === '2' || entry.group === '3' ? strong : fallback;
    tier.push({ id, score: typeof entry.score === 'number' ? entry.score : -1, index });
  });
  const byScoreDesc = (a: Ranked, b: Ranked): number =>
    (b.score - a.score) || (a.index - b.index);
  const strongChain = strong.sort(byScoreDesc).map(entry => entry.id);
  const defaultChain = fallback.sort(byScoreDesc).map(entry => entry.id);
  if (strongChain.length === 0 && defaultChain.length === 0) {
    return AUTO_FAILOVER_CANDIDATE_CHAINS;
  }
  return { strong: strongChain, default: defaultChain };
}

/**
 * 已实证**不会用引擎 tool-search 目录机制**的模型：不进兜底候选。
 *
 * 为什么不直接把它们从链里删掉：链还担着**判档**的职责
 * （tierOfChainMember / resolveTierForModel 按链成员归类），删掉入口会让这些模型的
 * 任务掉进 `resolvePromptTier`（按任务内容分类）的分支，档位判定跟着漂。链保留
 * 评分位置，这里单独排除「当候选」这一件事。
 *
 * 2026-10-13 实机（NextWork 1.0.1，定时任务 job 7a8de524「测试12334」）：
 * 该任务原模型 qwen3.6-flash（default 档），三轮余额 403 触发自动兜底，而兜底
 * 每轮都从 default **链头**开始挑 —— 链头正是 MiniMax-M2.5 —— 于是任务被钉在它
 * 身上（09:48 → 11:07 → 11:40 的切换日志见 cronModelFallback 的 tried 记忆）。
 * 而引擎这一版把 40+ 个工具收在 `tool_search` 目录之后
 * （config `tools.toolSearch = { enabled: true, mode: 'directory' }`，即
 * src/main/libs/openclawConfigSync.ts 的 MANAGED_TOOL_SEARCH），
 * MiniMax-M2.5 **连续三轮一次 tool_search 都没调**，只输出一句
 * 「…先进行搜索：」就 `run_completed`，引擎按成功收尾 —— 空转被判成功，
 * 任务再也不会触发下一次兜底，永远卡在这个模型上。
 * 同一时刻 strong 档的 job（27822e75）在同一个引擎、同一份工具面下
 * `tool_search → web_search` 一路正常，所以这不是 cron 场景的问题，是模型差异。
 *
 * ⚠️ 这是**能力证伪**清单，不是「低分模型」清单：加进来必须有「同一环境下别的
 * 模型会调工具、它不调」的对照证据。评分榜的位置由链顺序表达，两件事别混。
 * 排除只作用于「挑兜底候选」这一件事 —— 用户手选的模型不受影响（手选态本来
 * 就不换模型），档位判定、读图路由、档位升级各走各的，均不读这份清单。
 */
const AUTO_FAILOVER_UNFIT_MODELS: ReadonlySet<string> = new Set([
  'MiniMax-M2.5',
]);

/** 'lobsterai-server/deepseek-v4-pro-0813' → 'deepseek-v4-pro-0813' (a bare
 * short id passes through) so chain ids and engine model refs compare on
 * the same axis. */
export function normalizeModelIdForFailover(modelRef: string): string {
  const trimmed = modelRef?.trim() ?? '';
  const slashIndex = trimmed.indexOf('/');
  return slashIndex >= 0 ? trimmed.slice(slashIndex + 1) : trimmed;
}

/**
 * 该模型是否已被**能力证伪**（见 AUTO_FAILOVER_UNFIT_MODELS）。
 *
 * 与 `resolveNextAutoFailoverModel` 里那道过滤分工不同：那里管「**别挑它**当
 * 候选」，这里管「**任务已经钉在它身上**了怎么办」。
 *
 * 为什么需要后者（2026-10-13 客户机实证）：兜底把任务改成 UNFIT 模型是**写回
 * payload.model** 的，一旦写成，任务就不再处于「挑候选」的路径上 —— 之后每轮
 * 走的都是「当前模型还在目录里吗」这一判，而它在（目录里列着、也不报错），于是
 * 恒判 retry-current，永远拿同一个模型重跑。这条路径上没有任何地方读得到 UNFIT
 * 名单，光靠候选过滤挡不住，任务就被永久钉死。
 *
 * 实证：job 7a8de524「测试12334」与 d0eb3a45「成语」在 09:48 被写成
 * `lobsterai-server/MiniMax-M2.5`，此后每轮（09:48 → 11:07 → 11:40 → 14:01）
 * 都只输出一句「…先进行搜索：」就 run_completed —— 模型不调 tool_search，
 * 引擎按成功收尾，失败钩子拿不到任何错误可依。
 */
export function isAutoFailoverUnfitModel(modelRef: string | undefined | null): boolean {
  const id = normalizeModelIdForFailover(modelRef ?? '');
  return id ? AUTO_FAILOVER_UNFIT_MODELS.has(id) : false;
}

/**
 * 会话里攥着的、已被服务端下架的模型引用。
 *
 * 2026-09-22 用户实测（"当前模型已不可用，请重新选择"，auto 模式也报）：
 * 老会话把当时的模型写进了 `modelOverride`，服务端随后删掉该模型 —— 会话里
 * 的引用没人清，每轮 `sessions.patch` 都拿它下发，网关按新配置拒掉
 * （`model not allowed: lobsterai-server/qwen3.6-flash`，日志 14:03:19），
 * 整轮失败。更糟的是这个陈旧引用的短 id 与 agent 默认模型不相等，
 * `isSessionModelUserPicked` 会把它误判成"用户手选"，于是引擎路由、
 * vision 路由、auto failover 全部让路 —— 系统自己造成的脏数据被当成了用户决定。
 *
 * 判据只认 `lobsterai-server/<id>` 形式的显式 ref：裸 id 可能属于自定义
 * provider，清单里查不到不代表下架，不动它。没有清单快照时一律不判（宁可不清理，
 * 也不误清用户真正选中的模型）。
 */
export function isRetiredServerModelRef(
  modelRef: string | undefined | null,
  availableModelIds?: ReadonlySet<string> | null,
): boolean {
  const ref = modelRef?.trim() ?? '';
  if (!ref || !availableModelIds || availableModelIds.size === 0) {
    return false;
  }
  const slashIndex = ref.indexOf('/');
  if (slashIndex < 0 || ref.slice(0, slashIndex) !== PROVIDER_LOBSTERAI_SERVER) {
    return false;
  }
  return !availableModelIds.has(normalizeModelIdForFailover(ref));
}

/**
 * 网关以"这个模型不在我能用的清单里"拒绝了一次 patch。
 *
 * `model not allowed: <provider>/<model>` 是引擎对 session model 的校验回执
 * （sessions.patch → INVALID_REQUEST），2026-09-22 实测它出现在
 * "model sync before chat.send" 这一步：配置热载已经完成，会话里那份旧模型
 * 引用仍在往下发。对 auto 会话来说这是**换一个模型重试**的信号，不是要展示给
 * 用户的错误（用户 2026-09-22 要求："auto 模式只要报错就自己换模型"）。
 */
export function isModelNotAllowedError(message: string | undefined | null): boolean {
  return /model not allowed/i.test(message ?? '');
}

/**
 * Next candidate for a failed auto turn, or null when the chain is
 * exhausted (the turn then fails with the honest error — never loops).
 *
 * Resolution order: chain entries after dedup against the tried-list
 * (failed baseline included by the caller), filtered by the catalog when
 * one is provided (entries absent from the catalog are retired server-side
 * and must not be selected).
 */
export function resolveNextAutoFailoverModel(input: {
  tier: AutoFailoverTier;
  triedModels: string[];
  /** Live catalog model ids (short ids). Null/undefined = no snapshot. */
  availableModelIds?: ReadonlySet<string> | null;
}): string | null {
  const tried = new Set(
    (input.triedModels ?? [])
      .map(model => normalizeModelIdForFailover(model))
      .filter(Boolean),
  );
  const chain = getAutoFailoverCandidateChains()[input.tier] ?? [];
  for (const candidate of chain) {
    // 能力证伪的模型（见 AUTO_FAILOVER_UNFIT_MODELS）连候选都不当 —— 它不会
    // 用 tool-search 目录，挑中它等于把整轮任务交给一个必然空转的模型。
    if (AUTO_FAILOVER_UNFIT_MODELS.has(candidate)) continue;
    if (tried.has(candidate)) continue;
    if (input.availableModelIds && !input.availableModelIds.has(candidate)) continue;
    return candidate;
  }
  return null;
}

/**
 * Strong-tier model a routing upgrade switches to.
 *
 * 2026-09-21: the CHAIN HEAD drives upgrades — it replaces the hardcoded
 * `DIRECT_STRONG_TIER_MODEL = 'deepseek-v4-pro-0813'` (which lived in
 * directCoworkClassify.ts and made a product reorder of the strong chain
 * affect only failover order, never the model complex turns actually ran
 * on). The head is now glm-5.3 by product call. With a catalog snapshot the
 * first live candidate wins, so a chain head retired server-side upgrades
 * to the next live model instead of failing every complex turn; without a
 * snapshot the head is used as-is.
 *
 * Historical note on the chain's measured candidates (0911 probe via the
 * token proxy, max_tokens=256): deepseek-v4-pro-0813 ttft 2.71s / total
 * 3.05s (+1.1s first-token over the flash baseline); rejected picks
 * qwen3.7-max ttft 8.99s, glm-5 14.83s. Overseas models are excluded by the
 * 0914 red line, so the chain is domestic-only.
 */
export function resolveStrongTierModel(
  availableModelIds?: ReadonlySet<string> | null,
  dimension?: IntentDimension | null,
): string {
  const baseChain = getAutoFailoverCandidateChains().strong;
  // Phase 3 (2026-10-01): 档内按榜单维度重排后再取 head。`dimension` 缺省 /
  // null / 'general' 时 `resolveDimensionOrderedChain` 恒等返回**同一个数组**
  // —— 下面 find / [0] 与原实现逐字相同，这就是既有 coworkAutoFailover.test.ts
  // 里那 5 条单参数断言（全部期望 'glm-5.3'）继续全绿的证明条件。
  //
  // 顺序很重要：**先按维度重排，再在新链上做目录过滤**。反过来的话，「维度
  // head 被服务端下架」就不会顺延到该维度的第二名，而是退回原链序。
  const chain = resolveDimensionOrderedChain(baseChain, dimension);
  if (availableModelIds) {
    const live = chain.find(candidate => availableModelIds.has(candidate));
    if (live) return live;
  }
  return chain[0] ?? '';
}

// ─────────────────────────────────────────────────────────────────────────
// Medium 轮按 category 维度路由到「主力模型池」（2026-11-11 海总拍板）
//
// **为什么需要**：修复 category 产出后，维度重排只作用于 `complex → strong` 这一
// 条路；medium/simple 轮 `effectiveModel = currentModel`（agent 默认模型），根本
// 不参与模型选择。实测：5 个真实任务里 4 个 medium 全跑默认 qwen3.7-max，只有
// 唯一 complex 轮换了模型——「按类别动态选模型」在 medium 档完全缺失。
//
// **池子从哪来**：平台 `platform/modellist` 的 `group` 字段（产品 UI 的三档池）：
//   group=3 顶级 / group=2 主力 / group=1 极速。
// 这里用 group=2 的实时清单作 medium 池，再用 category 维度在池内重排选 head
// （写作→擅长写作的模型、代码→擅长代码的模型），而不是固定取池首。
//
// **默认开**（海总拍板）：`COWORK_MEDIUM_ROUTE=0` 可整体回退到「medium 不换模型」。
// （2026-11-16 自 model_router 移植。）
// ─────────────────────────────────────────────────────────────────────────

export const MEDIUM_ROUTE_ENV = 'COWORK_MEDIUM_ROUTE' as const;

/** medium 路由开关：**默认开**，`'0'`/`'false'` 关闭（回退到 medium 不换模型）。 */
export function isMediumRouteEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env[MEDIUM_ROUTE_ENV]?.trim().toLowerCase();
  return raw !== '0' && raw !== 'false';
}

/**
 * 平台 `group` 字段是否属于 medium 主力池：**主力(group=2) ∪ 极速(group=1)**。
 *
 * **为什么并上 group=1**（2026-11-11 扩充）：平台 group=2 只有 4 个模型，而
 * glm-5.1 在 8/9 个评分维度都是池内最高——「按类别」实际退化成「恒选 glm-5.1」
 * （实测 9/10 类如此）。极速档里有 `deepseek-v4-flash-0731` 这类
 * reasoning 79.7 / knowledge 61.2 / math 80.0 的模型，纳入后
 * reasoning/knowledge/math 三个维度才真正分化。
 *
 * **为什么排除 group=3**：顶级模型留给 complex 轮的 strong 链（升档语义），
 * medium 轮升到顶级会与 complex 轮选出的模型重合，档位失去区分度。
 *
 * 抽成纯函数是为了让「哪些 group 进池」这条语义有测试锚定——它决定整个
 * medium 路由的候选面，改错了只会静默退化（池里模型少几个，维度 head 全塌到
 * 同一个模型），不会有任何报错。
 */
export function isMediumPoolGroup(group: unknown): boolean {
  const normalized = String(group ?? '').trim();
  return normalized === '2' || normalized === '1';
}

/**
 * 在「主力模型池」内按维度重排后取 head。
 *
 * 与 `resolveStrongTierModel` 同构：先按维度重排，再在新链上做目录过滤
 *（顺序不能反——反了「维度 head 被下架」就不会顺延到该维度第二名）。
 * 池为空 → 返回 ''（调用方据此不换模型）。
 */
export function resolveMediumTierModel(
  mediumPool: readonly string[],
  availableModelIds?: ReadonlySet<string> | null,
  dimension?: IntentDimension | null,
): string {
  if (!mediumPool.length) return '';
  const chain = resolveDimensionOrderedChain(mediumPool, dimension);
  if (availableModelIds && availableModelIds.size > 0) {
    const live = chain.find(candidate => availableModelIds.has(candidate));
    if (live) return live;
  }
  return chain[0] ?? '';
}

/**
 * medium 换模型的方向闸 —— 防「越换越差」。
 *
 * **为什么不能照搬强档闸的「当前在 strong 链就不换」**：agent 默认模型
 * （qwen3.7-max）本身就在 strong 链里，而 medium 轮的 currentModel 正是它——
 * 按强链判断会把**所有 medium 轮都拦死**（实测测试当场暴露）。
 *
 * medium 轮的正确语义是「这一档该用主力池的模型」，所以判据只有池内位次：
 *  1. 目标必须能在主力池里找到（`resolveMediumTierModel` 已做目录过滤）；
 *  2. 当前模型已在主力池 → 只能换到**位次更靠前**的（同档择优，不降级）；
 *  3. 当前模型不在主力池（agent 默认模型 / 极速模型 / 上轮强档升档模型）
 *     → 允许切到池 head —— medium 轮本就该收敛到主力档。
 *  4. 当前模型已被服务端下架 → 必须换掉（位次是历史排名，不能拿来拦）。
 */
export function isMediumRouteAllowed(
  currentModel: string | null | undefined,
  targetModel: string | null | undefined,
  mediumPool: readonly string[],
  dimension?: IntentDimension | null,
  availableModelIds?: ReadonlySet<string> | null,
): boolean {
  const current = normalizeModelIdForFailover(currentModel ?? '');
  const target = normalizeModelIdForFailover(targetModel ?? '');
  if (!target || !mediumPool.length) return false;
  if (!current) return true;
  if (current === target) return false;
  // 当前模型已被服务端下架 —— 必须换掉。
  if (availableModelIds && availableModelIds.size > 0 && !availableModelIds.has(current)) {
    return true;
  }
  const chain = resolveDimensionOrderedChain(mediumPool, dimension);
  const currentIndex = chain.indexOf(current);
  // 规则 3：当前不在主力池（默认 / 极速 / 强档 head）→ 允许切到池 head。
  if (currentIndex < 0) return true;
  const targetIndex = chain.indexOf(target);
  if (targetIndex < 0) return false;
  // 规则 2：同池内只能换到更靠前的位次。
  return targetIndex < currentIndex;
}

// ─────────────────────────────────────────────────────────────────────────
// Simple 轮收敛到「极速池 head」（2026-11-12 海总拍板）
//
// **为什么需要**：strong 轮有升档、medium 轮 2026-11-11 起有主力池收敛，simple 轮
// （含打招呼 `rule=greeting` 腿）却是 `effectiveModel = currentModel` —— 不参与
// 任何模型选择。实测（2026-11-12 测试机与 dev 双复现）：agent 默认模型是后端
// 目录 isDefaultText=1 的 qwen3.7-max（group3 旗舰）时，最轻的寒暄请求跑在
// 最贵的档上，比 medium 的收敛语义还倒挂。后端已确认默认模型就是
// qwen3.7-max 且不会改，这个成本洞只能由 simple 档自己的收敛来补。
//
// **语义**：simple 轮该用「极速档」——取目录 group='1'（平台三档池的极速组）
// 内综合分 head（含 available 过滤），不做维度重排（chitchat 等 simple 类的
// category 映射到 'general' 维度，重排本来就是恒等返回）。与 medium 的分工：
// medium 按任务类别在主力池内择优；simple 无类别可言，直接取极速池 head ——
// 极速档本身就是「通用快」。
//
// **honest-error 契约**：group='1' 池空（平台没配极速组）/ 池内候选全部被
// 服务端下架 → 返回 ''，调用方保持当前模型不换 —— 无中生有的 target 违背
// 路由层一贯契约（与 medium 池空回退同款）。
//
// **默认开**：`COWORK_SIMPLE_ROUTE=0` 整体回退「simple 轮不换模型」，
// 结构镜像 COWORK_MEDIUM_ROUTE。
// （2026-11-16 自 model_router 19e0d866 移植。）
// ─────────────────────────────────────────────────────────────────────────

export const SIMPLE_ROUTE_ENV = 'COWORK_SIMPLE_ROUTE' as const;

/** simple 收敛开关：**默认开**，`'0'`/`'false'` 关闭（回退 simple 轮不换模型）。 */
export function isSimpleRouteEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env[SIMPLE_ROUTE_ENV]?.trim().toLowerCase();
  return raw !== '0' && raw !== 'false';
}

/**
 * Simple 轮的收敛目标：group='1'（极速池）内综合分 head。
 *
 * 构池与 getAutoFailoverCandidateChains 同一份数据源、同一套排除口径：
 * 排除生图模型（modelType === 2）与手选专用模型
 * （AUTO_FAILOVER_MANUAL_ONLY_MODELS）；池内按综合分 score 降序、同分保持
 * 目录原序（与动态构链的 byScoreDesc 同款稳定排序）。available 过滤照
 * resolveMediumTierModel 的 find 语义：head 被服务端下架 → 顺延池内下一个
 * live 候选；全下架 → ''。
 *
 * 不走 resolveDimensionOrderedChain：simple 的 category 恒映射 'general'
 * （重排恒等），显式按综合分排序既是最简实现，也让「极速 = 通用快」的语义
 * 直接可读。
 */
export function resolveSimpleBaselineModel(
  availableModelIds?: ReadonlySet<string> | null,
): string {
  const catalog = getModelRoutingCatalog();
  if (!catalog || catalog.length === 0) return '';
  type Ranked = { id: string; score: number; index: number };
  const pool: Ranked[] = [];
  catalog.forEach((entry, index) => {
    const id = entry.modelId?.trim();
    if (!id) return;
    if (String(entry.group ?? '').trim() !== '1') return;
    if (AUTO_FAILOVER_MANUAL_ONLY_MODELS.has(id)) return;
    if (entry.modelType === 2) return;
    pool.push({ id, score: typeof entry.score === 'number' ? entry.score : -1, index });
  });
  if (pool.length === 0) return '';
  pool.sort((a, b) => (b.score - a.score) || (a.index - b.index));
  if (availableModelIds && availableModelIds.size > 0) {
    const live = pool.find(candidate => availableModelIds.has(candidate.id));
    return live ? live.id : '';
  }
  return pool[0].id;
}

/**
 * 升档方向闸（Phase 3, 2026-10-01；**2026-10-02 口径修正：改按维度链位次判**）
 * —— 防「越升越差」。
 *
 * 判据必须与「选目标」用**同一把尺子**：升档目标是从维度重排后的链取 head，那
 * 「好不好」就在同一条重排链上比位次。
 *   - 有具体维度（非 null / 非 'general'）→ 在 `resolveDimensionOrderedChain`
 *     重排后的强链上比位次；
 *   - 无维度 → 重排函数**恒等返回原数组**，就是原强链位次，与 Phase 3 之前
 *     逐字相同（既有的、不带 dimension 的断言继续全绿的证明条件）。
 *
 * ⚠️ 2026-10-02 口径修正 —— 本段**推翻**上一版注释里「判据必须用原强链位次、
 * 绝不能用重排后的链」那句告诫，别再照它改回去：
 *
 * 上一版坚持原链位次，理由是「位次代表综合质量名次，误用重排链会让闸失效——
 * reasoning 维度头是实测 79.7 的 deepseek-v4-flash-0731，它会合法顶掉 glm-5.3」。
 * 但 Phase 3 上线后，**「flash-0731 在推理任务上顶掉 glm-5.3」恰恰是设计意图**：
 * 分类结果说这轮是推理任务，就该跑推理最强的模型。拿综合分的尺子去拦它，等于
 * 让「按任务类型选模型」在最后一步被自己全部推翻。
 *
 * 实测证据（2026-10-02 真机，auto 模式）：
 *   agent 基线模型被服务端下架 → pre-run failover 把基线换成
 *   `deepseek-v4-pro-0813`（**原链位次 1**）→ 此后每轮 currentModel 都是它，而
 *   各维度 head 的原链位次是 reasoning flash-0731=8 / code glm-5.1=7 /
 *   instruction kimi-k2.5=5 / knowledge flash-0731=8 …… **全部大于 1**，于是
 *   全部被拦。日志原样：
 *     [CoworkAutoFailover] pre-run gate blocked model "lobsterai-server/glm-5.3";
 *       switching the agent baseline for "123" to "deepseek-v4-pro-0813" and re-gating.
 *     [CoworkEngineRoute] ... dim=reasoning/推理 target=deepseek-v4-flash-0731
 *       推理=79.7(实测) directionGate=blocked
 *     [CoworkModelLabel] ... currentModel=lobsterai-server/deepseek-v4-pro-0813
 *       tier=strong upgraded=false
 *   即：**越是被 failover 保底修好的会话，维度升档越升不动**（位次越靠前越锁死）。
 *   也解释了「auto 模式开了却看不到升档」——基线恰好落在强链靠前的 agent 上必现。
 *
 * ⚠️ 另一条不能照 0928 文档字面写：判据不是「目标位次低于当前就不升」。auto 模式下
 * `session.modelOverride` 从不被升档写回（ensureSessionModelForTurn 只 patch 引擎侧
 * 会话模型，不落 store），每轮 currentModel 多是 agent 默认模型、多数**不在强链内**，
 * `indexOf` 返回 -1 —— 字面实现会让 `-1 < 任意位次` 恒成立，把升档整个堵死。
 * 所以 current 不在链内时必须放行。
 *
 * 分支（维度重排链上的位次）：
 *  - target 为空            → false（没得升）
 *  - current 为空           → true（无从比较，按旧行为放行）
 *  - current === target     → false（位次相同不算升，调用方另有同判定）
 *  - **current 不在实时清单** → true（**2026-10-02 补**：已被服务端下架的模型没有
 *    「位次」可言，链内位次只是历史排名；拿它去拦一次换模型，等于让这轮**继续跑在
 *    那个不可用的模型上**。2026-10-02 用户原话：「如果当前模型不可用，应该继续
 *    替换」——实测形态：current=glm-5.3（不在清单）在 code 维度链上位次 0，会把
 *    可用的 glm-5.1（位次 2）判成「变差」而拦住。）
 *  - current 不在链内        → true（default 档 / 未知模型，升到强档即向上）
 *  - target 不在链内         → true（不是一次强档升级，不该由本闸接管）
 *  - 都在链内               → 仅 target 位次更靠前才放行
 */
export function isStrongTierUpgradeAllowed(
  currentModel: string | null | undefined,
  targetModel: string | null | undefined,
  dimension?: IntentDimension | null,
  /**
   * 实时模型清单（短 id）。传了才判「current 是否已下架」；缺省（以及既有不传的
   * 单测）不判，行为与加这个参数之前逐字相同。
   */
  availableModelIds?: ReadonlySet<string> | null,
): boolean {
  const current = normalizeModelIdForFailover(currentModel ?? '');
  const target = normalizeModelIdForFailover(targetModel ?? '');
  if (!target) return false;
  if (!current) return true;
  if (current === target) return false;
  // 当前模型已被服务端下架 —— 必须换掉。它的链内位次是历史排名，不能拿来拦。
  if (availableModelIds && availableModelIds.size > 0 && !availableModelIds.has(current)) {
    return true;
  }
  // 与 resolveStrongTierModel 取 head 用的是同一次重排（缺省/`general` 时恒等
  // 返回原数组，位次即原强链位次）。
  const chain = resolveDimensionOrderedChain(getAutoFailoverCandidateChains().strong, dimension);
  const currentIndex = chain.indexOf(current);
  if (currentIndex < 0) return true;
  const targetIndex = chain.indexOf(target);
  if (targetIndex < 0) return true;
  return targetIndex < currentIndex;
}

/**
 * 执行中升档目标（**Phase ①，2026-10-03，只读期**）。
 *
 * 补的是 auto 的「下半环」：换模型此前只有「开始前」与「turn 报错后」两个入口
 * （见文件头纪律与 adapter 的 failover 分支），turn 内跑了几十轮工具、反复自救
 * 失败时没有任何反馈回路 —— 开环。本函数是闭环里的决策步：**给定「当前模型 +
 * 已试列表 + 本轮维度」，回答「该升到谁」，或 null 表示不升。**
 *
 * 为什么只在 default 档升（这是本函数最重要的一条）：
 * `consecutiveToolErrorCount` 的原设计意图就是识别 **dead external service**
 * （见其字段注释），服务挂了换多强的模型都一样。只有「还在弱档、却反复自救
 * 失败」才是**能力不足**的可靠签名 —— 也正是 auto 该兜的场景。已在强档 →
 * 返回 null，让调用方保持现有的「停」，不制造「换个强模型再撞一次」的白跑。
 *
 * **只读期它不生效**：调用方（adapter 的 observeMidTurnUpgrade）只把返回值写进
 * 日志。接线改动行为前，先用 3~5 天真实数据验证判据是否成立（方案 §四）。
 *
 * 判据复用既有函数，绝不新造候选：
 *   - 档位归属   resolveTierForModel（决定了「已在强档则不升」）
 *   - 升档目标   resolveStrongTierModel（维度链 head，目录过滤）
 * 方向闸 `isStrongTierUpgradeAllowed` **刻意不调** —— 理由见函数体内 ① 的注释
 * （「已在强档不升」这一条已蕴含它，显式调用是恒真的噪音）。
 */
export function resolveMidTurnUpgrade(input: {
  /** 这一轮正在跑（且反复失败）的模型 ref。 */
  currentModel: string | null | undefined;
  /** 与 failover 共用的同一份已试列表 —— 升过又失败的模型不再回选。 */
  triedModels?: readonly string[] | null;
  /** 本轮分类出的榜单维度（缺省/`general` 时链序，与升档目标同一把尺子）。 */
  dimension?: IntentDimension | null;
  availableModelIds?: ReadonlySet<string> | null;
}): string | null {
  const current = normalizeModelIdForFailover(input.currentModel ?? '');
  if (!current) return null;

  // ① 已在强档 → 不升（没得升；且强档下的连续失败更像外部服务问题）。
  //
  //    这一条同时**替代了方向闸**，所以下面刻意不调 isStrongTierUpgradeAllowed：
  //    能走到这里的 current 按定义不在强链内，而方向闸对「current 不在链内」
  //    的分支是一律放行（`chain.indexOf(current) < 0 → true`）—— 显式调用只会
  //    是个恒真的噪音，让读者以为它在起作用。⚠️ 若将来放宽本条件（比如允许
  //    强档内按位次往上换），必须把方向闸补回来，「越升越差」那时才重新可能。
  if (resolveTierForModel(current) === 'strong') return null;

  const target = resolveStrongTierModel(input.availableModelIds, input.dimension);
  if (!target) return null;

  // ② 试过的不再选 —— 候选链的遍历语义与 failover 一致（ref 前缀同样归一化）。
  const tried = new Set(
    (input.triedModels ?? []).map(model => normalizeModelIdForFailover(model)).filter(Boolean),
  );
  if (tried.has(normalizeModelIdForFailover(target))) return null;

  return target;
}

/**
 * Tier a model belongs to, decided by chain membership.
 *
 * 2026-09-21: replaces the `=== DIRECT_STRONG_TIER_MODEL` equality checks
 * (openclawRuntimeAdapter, main.ts). Once the upgrade target is resolved
 * from the chain head, "is this the strong model" can no longer be a
 * single-id comparison — a failed glm-5.3 would have been classed 'default'
 * and demoted into the fast chain, the exact opposite of intended. Ids
 * absent from both chains keep the previous default-tier behaviour.
 */
export function resolveTierForModel(model: string): AutoFailoverTier {
  const id = normalizeModelIdForFailover(model);
  return getAutoFailoverCandidateChains().strong.includes(id) ? 'strong' : 'default';
}

/**
 * Auto failover is on by default in production (leader decision 2026-09-17).
 * Opt out for an incident with COWORK_AUTO_FAILOVER=0.
 */
export function isAutoFailoverEnabled(): boolean {
  return process.env.COWORK_AUTO_FAILOVER !== '0';
}

/**
 * Model an auto turn carrying image attachments runs on (2026-09-22 user
 * request: "auto 模式贴图要自动切到能读图的模型，不该提示模型看不懂图").
 *
 * Why this exists: the tier chains above are ranked on TEXT capability only —
 * both the fast baselines (deepseek-v4-flash-0731, glm-5.1) and the strong
 * heads (glm-5.3, deepseek-v4-pro-0813) are text-only. An image turn left on
 * them either renders nothing (the renderer degrades the attachment to a file
 * path when it believes the model is blind) or dies upstream with
 * `400 ... [Unexpected item type in content.]` (the 2026-09-20 qwen3.7-max
 * shape). Neither is acceptable: an image IS the task, so the turn must move
 * to a model that can see it.
 *
 * Resolution order mirrors `resolveStrongTierModel`: walk the SAME strong then
 * default chain and take the first candidate present in the live
 * image-capable catalog, which inherits the 0914 red line (auto never routes
 * overseas — the chains are domestic-only) and the handbook's quality order
 * for free. A catalog whose image-capable members are all off-chain falls back
 * to its own first entry, so a re-ranked or newly-added vision model still
 * works without touching this file. Null means "no vision-capable model
 * resolvable" — the caller then leaves the turn's model alone rather than
 * inventing one.
 *
 * The caller owns capability detection (supportsImage + modelType !== 2, see
 * resolveServerModelSupportsImage in shared/providers/constants.ts); this
 * function only orders ids it is given, keeping it a pure chain resolver.
 *
 * 2026-09-22 user decision on the two directions (do not conflate them):
 * - READING an image/video goes to the TOP model that can read it — this
 *   resolver. The turn switches even when its current model happens to read
 *   images (the measured case: qwen3.6-flash on a qwen3.6-flash baseline
 *   classified the turn `qa:knowledge/simple` and never upgraded).
 * - GENERATING an image/video keeps its own setting (the catalog's default
 *   image model, `isDefaultImage`), untouched by this route.
 */
export function resolveVisionCapableModel(
  visionCapableModelIds?: ReadonlyArray<string> | null,
): string | null {
  const ids = (visionCapableModelIds ?? [])
    .map(model => normalizeModelIdForFailover(model))
    .filter(Boolean);
  if (ids.length === 0) {
    return null;
  }

  const available = new Set(ids);
  const chains = getAutoFailoverCandidateChains();
  const chain = [
    ...chains.strong,
    ...chains.default,
  ];
  return chain.find(candidate => available.has(candidate)) ?? ids[0] ?? null;
}
