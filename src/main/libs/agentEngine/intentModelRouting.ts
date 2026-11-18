/**
 * 意图 → 榜单维度 → 档内模型排序。
 *
 * 「意图分类器的基本要求」的落地层：分类器输出 {category, complexity}，
 * complexity 决定档位（两档），category（任务类型）决定**档内按哪个能力维度排序**。
 * 这正是《复杂度路由技术开发手册.md》§5.3 设计过、但代码里从未落地的
 * category → 榜单维度映射表 —— 在此之前 category 只写台账，从不参与任何决策，
 * 模型选择完全由 AUTO_FAILOVER_CANDIDATE_CHAINS 的综合分顺序决定。
 *
 * ✅ 接入状态（2026-10-01 · Phase 3）：**已接入**。`resolveDimensionOrderedChain`
 * 现由 `coworkAutoFailover.resolveStrongTierModel(availableModelIds, dimension?)`
 * 调用，两个升档点（引擎通道 openclawRuntimeAdapter.runTurn、direct 通道
 * main.ts）都从分类结果的 category 换出维度再传进去 —— 「按任务类型选模型」
 * 自本日起真正生效。**无开关、默认即生效**（2026-10-01 用户拍板「直接改」）：
 * 唯一会退回链序的情况是分类器自己没出结果（null / 超时），此时维度为 null，
 * 强链走恒等分支 —— 那是事实上的「这轮没有任务类型可依据」，不是逃生门。
 *
 * 接入时落实的三条纪律（原设计要求，留档备查）：
 *   1. `resolveStrongTierModel` 的 dimension 参数**可选**，缺省时恒等返回原链
 *      （既有测试全绿的前提条件就是这条）；
 *   2. 调用点用下面的 `resolveDimensionForClassification` 从 category 换维度；
 *   3. **必须同时有升档方向闸**（`coworkAutoFailover.isStrongTierUpgradeAllowed`）：
 *      目标模型在链内的位次低于当前模型时**不升级**。
 *      ⚠️ 2026-10-02 口径修正：闸的比较用**与选目标同一条链**的位次 —— 有具体
 *      维度时就是重排后的链，无维度时重排函数恒等返回原链。本条原写作「闸的比较
 *      必须用原链位次，用重排后的链比较等于没闸」，**已推翻，别再照它改回去**。
 *      推翻依据（实测，详见该函数的注释）：用原链位次时，只要 current 落在强链
 *      靠前的位置（failover 把基线换成 pro-0813 就会出现），各维度目标的原链位次
 *      全部更低，升档被**永久拦死**（`directionGate=blocked`）。
 *      原句担心的「推理轮次的链头 flash-0731 会把 glm-5.3 上的复杂轮次降级」——
 *      那正是本模块的设计意图（推理任务跑推理最强的模型）：拿综合分的尺子去拦
 *      专项选择，等于让「按任务类型选模型」在最后一步被自己推翻。台账 tier 仍记
 *      strong 也不矛盾，它记的是档位，不是「升到了原链第几名的模型」。
 *
 * 数据来源（**2026-11-09 起改为服务端下发**，用户拍板「本地写死的评分表不要
 * 用了，换成接口获取的」）：
 * - 维度分与综合分来自 `/api/platform/modellist` 的 9 个评分字段
 *   （score + scoreAg…scoreMa，运营维护在 model_type_mapping 表，改表即时
 *   生效），经 serverModelMetadataCache 透传，由 main.ts 注入本模块的目录
 *   provider；
 * - 评分变更与模型增减走同一条刷新链（登录拉取 + ws `model-list-update` →
 *   updateServerModelMetadata → 本模块 getter 惰性读取，无缓存失效问题）；
 * - 本地写死的 MEASURED/ESTIMATED/COMPOSITE 三张快照表（2026-09 benchlm +
 *   Vellum 榜单）**已删除**——那份数据 2026-09-08 就过期了，且口径与新的
 *   BenchAlign 分数不同（旧综合分量纲 42~73），继续并存会出现两把尺子；
 * - MODEL_TTFT_MS 是本地实测数据（服务端无对应字段），**保留**。
 *
 * 纪律：
 * - 本模块是纯函数 + 注入式内存数据源：不读 env、不碰 IO。评分目录由
 *   `setModelRoutingCatalogProvider` 注入（main.ts 传 getAllServerModelMetadata），
 *   未注入 / 目录为空时一切分数解析返回 null —— 排序退回链序（与「分类器
 *   没出结果」同一条恒等分支），不抛错、不兜底编造分数。
 * - `resolveDimensionOrderedChain` 永远返回**新数组**（恒等分支返回原数组
 *   是既有测试锁定的契约）。候选链是现算的（coworkAutoFailover
 *   `getAutoFailoverCandidateChains`），且 `resolveVisionCapableModel` 在同一
 *   条链上按位置取值 —— 原地排序会连带改掉视觉路由的顺序。
 * - 维度**不由 LLM 输出**（分类器只出 category）。让模型直接吐维度名/模型名会引入
 *   幻觉通道，本地映射表才是可审、可测、改一处生效一处的形状。
 */

/** 榜单能力维度（benchlm 8 维）+ `general` 回落标记。
 *  `general` 不是真实维度：它表示「这类任务没有对应的能力维度」（闲聊、写作等），
 *  排序遇 `general` 时保持链序不变。 */
export type IntentDimension =
  | 'agent'
  | 'code'
  | 'reasoning'
  | 'multimodal'
  | 'knowledge'
  | 'multilingual'
  | 'instruction'
  | 'math'
  | 'general';

/** 真实可打分的维度（不含 `general`）—— 断言测试与统计用。 */
export const SCORED_DIMENSIONS: readonly IntentDimension[] = [
  'agent',
  'code',
  'reasoning',
  'multimodal',
  'knowledge',
  'multilingual',
  'instruction',
  'math',
];

/** 中文维度名，进日志/台账用，避免排查时来回查表。 */
export const DIMENSION_LABEL: Readonly<Record<IntentDimension, string>> = {
  agent: '智能体',
  code: '编程',
  reasoning: '推理',
  multimodal: '多模态',
  knowledge: '知识',
  multilingual: '多语言',
  instruction: '指令遵循',
  math: '数学',
  general: '综合',
};

/**
 * 分类器 category（10 类）→ 榜单维度。手册 §5.3 的映射表原文落地。
 *
 * `writing:draft` / `summary:short` 归到 `instruction`：这两类任务的成败主要在
 * 「按用户给的格式/篇幅要求产出」，榜单里对应 IF（指令遵循）维度。
 * `chitchat` 归 `general`：闲聊不挑模型，保持链序。
 */
export const CATEGORY_DIMENSION: Readonly<Record<string, IntentDimension>> = {
  'reasoning:math': 'math',
  'reasoning:analysis': 'reasoning',
  'code:generation': 'code',
  'code:debugging': 'code',
  'agent:multi_step_planning': 'agent',
  'qa:knowledge': 'knowledge',
  'translation': 'multilingual',
  'writing:draft': 'instruction',
  'summary:short': 'instruction',
  'chitchat': 'general',
};

/**
 * 模型路由目录条目 —— 服务端 /modellist 行的子集（字段名与
 * claudeSettings.ServerModelMetadata 完全同形，main.ts 直接把
 * getAllServerModelMetadata() 喂进来，不做二次映射）。
 *
 * 评分字段（2026-11-09 新增）的 null 语义是「未核实」：映射层已把 null 归一成
 * undefined，这里**不存在 0 分**——缺分就是缺分，排序回落链序（对接文档 §4.1）。
 */
export type ModelRoutingCatalogEntry = {
  modelId: string;
  group?: string;
  modelType?: number;
  sortOrder?: number;
  /** BenchAlign 加权综合分（与 8 个维度分量纲不同，只做回落，别混排）。 */
  score?: number;
  scoreAg?: number;
  scoreCo?: number;
  scoreRe?: number;
  scoreMm?: number;
  scoreKn?: number;
  scoreMl?: number;
  scoreIf?: number;
  scoreMa?: number;
};

/**
 * 服务端维度分字段 → 榜单维度的映射（对接文档 §2 表格的机器可读版）。
 * `score`（综合分）不在此表里：它走 resolveModelDimensionScore 的综合回落，
 * 不参与维度分语义。
 */
const SERVER_SCORE_DIMENSION_KEYS: Readonly<Record<Exclude<IntentDimension, 'general'>, keyof ModelRoutingCatalogEntry>> = {
  agent: 'scoreAg',
  code: 'scoreCo',
  reasoning: 'scoreRe',
  multimodal: 'scoreMm',
  knowledge: 'scoreKn',
  multilingual: 'scoreMl',
  instruction: 'scoreIf',
  math: 'scoreMa',
};

// ── 注入式目录数据源 ────────────────────────────────────────────────────────
//
// 与 claudeSettings 的 storeGetter/authTokensGetter 同款模式：main.ts 启动时
// 注入 `() => getAllServerModelMetadata()`，本模块保持零 main 依赖、可在测试里
// 任意注入夹具。getter 惰性读取意味着 serverModelMetadataCache 的每次刷新
// （登录拉取 / ws model-list-update）对这里**即时可见**，不需要失效通知。

let modelRoutingCatalogProvider: () => readonly ModelRoutingCatalogEntry[] | null = () => null;

/** 注入目录数据源（main.ts 传 getAllServerModelMetadata；测试传夹具）。 */
export function setModelRoutingCatalogProvider(
  provider: () => readonly ModelRoutingCatalogEntry[] | null,
): void {
  modelRoutingCatalogProvider = provider ?? (() => null);
}

/** 当前目录快照；null = 没有快照（未登录 / 未注入 / 还没拉到）。 */
export function getModelRoutingCatalog(): readonly ModelRoutingCatalogEntry[] | null {
  return modelRoutingCatalogProvider();
}

/** 目录里查一个模型的条目（短 id 归一化后比对；找不到返回 undefined）。 */
function findCatalogEntry(modelRef: string): ModelRoutingCatalogEntry | undefined {
  const catalog = getModelRoutingCatalog();
  if (!catalog) return undefined;
  const id = toShortId(modelRef);
  return catalog.find(entry => entry.modelId === id);
}

/**
 * 首 token 延迟（ms）。数据出处三处：
 * - `qwen3.7-max` 1200 / `qwen3.6-plus` 698：2026-11-15 直连实测刷新。旧值
 *   8990/4460 来自 0911 token proxy（见 coworkAutoFailover.ts 链注释）与榜单
 *   lat 4.46s——代理探针与直连实测差近一个数量级，旧值废止。
 * - 其余取自 llm-leaderboard.html 的 `lat`（秒）×1000。
 * 表里没有的模型 = 无延迟数据 → **不闸**：不该因为缺数据就惩罚它。
 *
 * 2026-11-09 评分动态化时**刻意保留本地数据**：服务端 9 个评分字段里没有延迟
 * 维度，这道闸是唯一拿真实 ttft 拦慢模型的防线（见下面 MODEL_LATENCY_CEILING_MS
 * 注释）。新模型缺数据不闸，无害；老模型名次变了闸照常生效。
 *
 * 导出理由（2026-11-15）：诊断/台账可直接引用这份数据；测试用它注入临时被闸样板
 * ——直连实测刷新后表内暂无超闸模型，「闸住排到队尾」的行为断言需要可注样板。
 * （2026-11-16 自 model_router f7599ed8 移植。）
 */
export const MODEL_TTFT_MS: Readonly<Record<string, number>> = {
  'qwen3.7-max': 1200,
  'qwen3.6-plus': 698,
  'deepseek-v4-flash-0731': 1420,
  'deepseek-v4-pro-0813': 1200,
  'qwen3.6-flash': 950,
  'kimi-k2.5': 690,
  'kimi-k2.6': 680,
};

/**
 * 维度 head 的延迟闸：ttft 超过此值的模型不得占据任何维度的第一名。
 *
 * 为什么需要：维度排序只读能力分，会把慢模型（历史样板：qwen3.7-max 曾以
 * token proxy 实测 ttft 8.99s——2026-11-15 直连实测刷新为 1200ms，代理口径
 * 与直连实测差近一个数量级）系统性推上「翻译/指令遵循」类任务的 head —— 链
 * 注释里它仍留在链上的理由恰恰是「延迟维度未实现」。这道闸是拿数据把延迟维
 * 度补上一小块。
 */
export const MODEL_LATENCY_CEILING_MS = 3000;

/** 分数来源，进日志/台账用。 */
export type DimensionScoreSource = 'measured' | 'estimated' | 'composite';

export type ModelDimensionScore = {
  score: number;
  source: DimensionScoreSource;
};

/**
 * 模型 id 归一化：`lobsterai-server/glm-5.2` → `glm-5.2`。
 * 与 coworkAutoFailover.normalizeModelIdForFailover 同一契约（那边剥离 provider
 * 段是为了比对 catalog，这里是为了查表）；本模块不反向依赖那边，避免
 * Phase 3 接入链排序后形成循环导入。
 */
function toShortId(modelRef: string): string {
  const trimmed = (modelRef ?? '').trim();
  const slashIndex = trimmed.indexOf('/');
  return slashIndex >= 0 ? trimmed.slice(slashIndex + 1) : trimmed;
}

/**
 * 该模型是否被延迟闸挡在维度 head 之外。
 * 无 ttft 数据的模型一律返回 false（不闸）。
 */
export function isLatencyGated(modelRef: string): boolean {
  const ttft = MODEL_TTFT_MS[toShortId(modelRef)];
  return typeof ttft === 'number' && ttft > MODEL_LATENCY_CEILING_MS;
}

/**
 * 解析某模型在某维度上的分数，两级回落：服务端维度分（measured）→ 服务端综合分
 * （composite）。
 * 两级全无 → null（调用方按「无数据」处理，排序里保持原链位次）。
 *
 * ⚠️ 与旧实现的差别（2026-11-09）：estimated 级已删除——那是本地快照表年代
 * 「glm-5.3 借同族 GLM-5.2 分数」的产物，服务端现在直接维护 glm-5.3 的实测分
 * （61.3），借分通道没有存在理由。`DimensionScoreSource` 的 'estimated' 枚举值
 * 保留在类型里仅为台账反序列化兼容，本函数不再产生它。
 */
export function resolveModelDimensionScore(
  modelRef: string,
  dimension: IntentDimension,
): ModelDimensionScore | null {
  if (dimension === 'general') {
    return null;
  }
  const entry = findCatalogEntry(modelRef);
  if (!entry) {
    return null;
  }
  const dimensionScore = entry[SERVER_SCORE_DIMENSION_KEYS[dimension]];
  if (typeof dimensionScore === 'number') {
    return { score: dimensionScore, source: 'measured' };
  }
  if (typeof entry.score === 'number') {
    return { score: entry.score, source: 'composite' };
  }
  return null;
}

/** 分类器 category → 榜单维度；未知 category 回落到 `general`（不排序）。 */
export function resolveDimensionForCategory(category: string): IntentDimension {
  const key = (category ?? '').trim();
  return CATEGORY_DIMENSION[key] ?? 'general';
}

/**
 * 分类结果 → 维度，两个升档点共用，保证引擎侧与 direct 侧口径一致。
 *
 * 与 `resolveDimensionForCategory` 的关键差别是**分类为 null 时返回 null 而不是
 * 'general'**：两者语义不同，台账要能分开 ——
 *   - `null`      = 维度这一层根本没参与（分类器超时 / 开关关闭；2026-11-05
 *                   B1 起 tier-only 继承轮也在此列——不再伪造 'inherited:strong'）
 *   - `'general'` = 参与了，但这个 category 没有对应维度（chitchat / 未知
 *                   category），保持链序（历史行里 short-anaphora-tier 的
 *                   'inherited:strong' 落在这里，该假 category 已停产生）
 * 混成一个值会让「维度有没有生效」这件事在台账里查不出来。
 */
export function resolveDimensionForClassification(
  classification: { category: string } | null | undefined,
): IntentDimension | null {
  return classification ? resolveDimensionForCategory(classification.category) : null;
}

/**
 * 把一条档位候选链按指定维度重排，返回**新数组**。
 *
 * 排序规则（稳定，同分保持链内原序）：
 *  1. 被延迟闸挡住的排最后（能力再高也不能当维度 head）；
 *  2. 先按**证据级别**分档，再按分数降序：
 *     - 级 0：该维度有服务端维度分 —— 该维度的可信候选
 *     - 级 1：只有综合分 —— 没有该维度证据，退而用整体能力
 *     - 级 2：无任何数据 —— 保持链序
 *
 * 为什么必须分证据级：维度分与综合分是**两套量纲**（对接文档 §4.2：BenchLM
 * 维度分与 BenchAlign 加权综合分不可互相推导、不可混排）。混在一张榜上排序，
 * 一个综合分高但该维度无评测数据的模型会越级压过该维度的实测强者。
 * 「没有该维度证据」不该等于「该维度更强」，但也不等于「淘汰」——
 * 所以它们排在可信候选之后、仍留在链上（链是候选池，取 head 才是决策）。
 *
 * `dimension` 为空 / `general` → 恒等返回（**原数组**，不复制）：
 * Phase 3 接入时「缺省恒等」正是既有测试全绿的证明条件。
 */
export function resolveDimensionOrderedChain(
  chain: readonly string[],
  dimension?: IntentDimension | null,
): readonly string[] {
  if (!dimension || dimension === 'general') {
    return chain;
  }
  const indexed = chain.map((model, index) => {
    const resolved = resolveModelDimensionScore(model, dimension);
    // 证据级：0 = 该维度有服务端维度分，1 = 仅综合分，2 = 无任何数据。
    const evidence = resolved ? (resolved.source === 'composite' ? 1 : 0) : 2;
    return {
      model,
      index,
      gated: isLatencyGated(model) ? 1 : 0,
      evidence,
      // 无分数者给 -1，保证排在所有有分者（≥0）之后。
      score: resolved ? resolved.score : -1,
    };
  });
  indexed.sort((a, b) =>
    (a.gated - b.gated)
    || (a.evidence - b.evidence)
    || (b.score - a.score)
    || (a.index - b.index));
  return indexed.map(entry => entry.model);
}

/**
 * 模型在某维度上的可读解释串，进日志用：
 * `glm-5.2 编程=61.0(实测)` / `doubao-… 编程=63.5(综合)` / `qwen-… 数学=无数据`。
 * 分数来源都是服务端（2026-11-09 起）：实测 = 服务端维度分，综合 = 服务端综合分。
 */
export function describeModelDimensionScore(
  modelRef: string,
  dimension: IntentDimension,
): string {
  const resolved = resolveModelDimensionScore(modelRef, dimension);
  if (!resolved) return `${toShortId(modelRef)} ${DIMENSION_LABEL[dimension]}=无数据`;
  const sourceLabel = resolved.source === 'composite' ? '综合' : '实测';
  const gated = isLatencyGated(modelRef) ? `,延迟闸(${MODEL_TTFT_MS[toShortId(modelRef)]}ms)` : '';
  return `${toShortId(modelRef)} ${DIMENSION_LABEL[dimension]}=${resolved.score}(${sourceLabel}${gated})`;
}