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
 * 数据来源（2026-09 快照，用户提供的两份榜单，均为国产模型、不含海外）：
 * - benchlm_china_models_table.html —— 8 个能力维度实测分（AG/CO/RE/MM/KN/ML/IF/MA）
 * - llm-leaderboard.html —— Vellum 系 benchmark 合成的综合分，与手册 §8.1 候选池同源
 *
 * 纪律：
 * - 本模块是纯数据 + 纯函数：不读 env、不碰 IO、不依赖调用顺序。
 * - `resolveDimensionOrderedChain` 永远返回**新数组**。AUTO_FAILOVER_CANDIDATE_CHAINS
 *   是共享常量，且 `resolveVisionCapableModel` 在同一条链上按位置取值 ——
 *   原地排序会连带改掉视觉路由的顺序。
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
 * 实测维度分（benchlm_china_models_table.html，2026-09-08 快照）。
 * 表中「—」= 该模型在此维度无评测数据 → 这里就不写，交给 ESTIMATED / COMPOSITE 回落。
 *
 * 链内模型（AUTO_FAILOVER_CANDIDATE_CHAINS）全部在此或以 estimated 覆盖；
 * `qwen3.7-plus` / `glm-5` 当前不在链上，数据先留着（产品改链时立刻可用）。
 */
const MEASURED_DIMENSION_SCORES: Readonly<Record<string, Partial<Record<IntentDimension, number>>>> = {
  // —— strong 链内 ——
  'glm-5.2': { agent: 59.1, code: 61.0, reasoning: 74.8, knowledge: 60.7, math: 80.7 },
  'glm-5.1': { agent: 54.5, code: 56.5, knowledge: 55.0, math: 64.1 },
  'deepseek-v4-pro-0813': { agent: 56.5, code: 52.0, reasoning: 60.3, knowledge: 60.1, math: 80.4 },
  'deepseek-v4-flash-0731': { agent: 47.5, code: 50.0, reasoning: 79.7, knowledge: 61.2, math: 80.0 },
  'kimi-k2.6': { agent: 46.7, code: 50.9, multimodal: 64.0, knowledge: 61.6, math: 71.3 },
  'kimi-k2.5': {
    agent: 46.4, code: 50.6, reasoning: 54.1, multimodal: 65.7,
    knowledge: 52.2, multilingual: 38.2, instruction: 85.8, math: 62.4,
  },
  'qwen3.7-max': {
    agent: 41.2, code: 49.4, reasoning: 75.1, knowledge: 61.8,
    multilingual: 100.0, instruction: 91.1, math: 82.1,
  },
  'qwen3.6-plus': {
    agent: 36.0, code: 47.0, reasoning: 60.1, multimodal: 66.3,
    knowledge: 54.1, multilingual: 69.7, instruction: 85.5, math: 62.4,
  },
  'qwen3.5-flash': { math: 28.6 },
  // —— default 链内 ——
  'MiniMax-M2.5': { agent: 41.2, code: 48.7 },
  'qwen3.5-plus': { agent: 48.6, math: 39.5 },
  // qwen3.6-flash / doubao-* 三个：benchlm 表里无条目，无实测维度分（靠综合分回落）

  // —— 链外（留档） ——
  'qwen3.7-plus': {
    agent: 37.3, code: 52.6, reasoning: 74.0, multimodal: 72.5,
    knowledge: 56.3, multilingual: 78.9, instruction: 91.1, math: 78.3,
  },
};

/**
 * 估计维度分。仅用于「产品指定进链、但两份榜单都没有条目」的模型。
 *
 * `glm-5.3`：2026-09-21 的产品指定（Zhipu 优先）强档链首，但在两份榜单里
 * 出现次数为 **0**。没有这一步，按维度排序会把它推到队尾，静默推翻产品指定 ——
 * 借同族 GLM-5.2 的实测值并标注 estimated，让它参与排序而不是被淘汰。
 * 表里没有的维度仍走综合分回落。
 */
const ESTIMATED_DIMENSION_SCORES: Readonly<Record<string, Partial<Record<IntentDimension, number>>>> = {
  'glm-5.3': { agent: 59.1, code: 61.0, reasoning: 74.8, knowledge: 60.7, math: 80.7 },
  // 2026-11-10 链名单跟进（服务端目录换代：glm→g 系、kimi-k2→k3 系、ds flash 升 4.1）。
  // 四个新 id 两份榜单均无条目 → 按同族继任借分（同 glm-5.3 借 glm-5.2 的先例），
  // 待 benchlm/llm-leaderboard 出条目后以 MEASURED 覆盖。
  'g-5.5': { agent: 59.1, code: 61.0, reasoning: 74.8, knowledge: 60.7, math: 80.7 },                    // 借 glm-5.2
  'kimi-k3.1-pro': { agent: 46.7, code: 50.9, multimodal: 64.0, knowledge: 61.6, math: 71.3 },         // 借 kimi-k2.6
  'kimi-k3': { agent: 46.4, code: 50.6, reasoning: 54.1, multimodal: 65.7, knowledge: 52.2, multilingual: 38.2, instruction: 85.8, math: 62.4 }, // 借 kimi-k2.5
  'deepseek-v4.1-flash-1017': { agent: 47.5, code: 50.0, reasoning: 79.7, knowledge: 61.2, math: 80.0 }, // 借 deepseek-v4-flash-0731
};

/**
 * 综合分（Vellum 系 HLE×1.5 + GPQA + SWE-V + Terminal×0.8）/4.3，
 * 与手册 §8.1 的候选池同源（数值已与 llm-leaderboard.html 的 composite() 对过）。
 * `glm-5.2` 借用 benchlm 总分 68.1；`glm-5.3` 借 `glm-5.2`（estimated）。
 *
 * 作用：某维度**既无实测也无估计**时的回落 —— 保证「没有该维度数据」不等于
 * 「不参与排序」（否则新入链的模型会被静默埋掉）。
 */
const MODEL_COMPOSITE_SCORES: Readonly<Record<string, number>> = {
  // —— strong ——
  'glm-5.3': 68.1,
  'g-5.5': 68.1,                          // 11-10 继任借分（同 glm-5.2 口径）
  'deepseek-v4-pro-0813': 69.1,
  'kimi-k2.6': 70.9,
  'kimi-k3.1-pro': 70.9,                 // 11-10 继任借分（同 kimi-k2.6 口径）
  'glm-5.2': 68.1,
  'qwen3.7-max': 67.6,
  'kimi-k2.5': 65.2,
  'kimi-k3': 65.2,                        // 11-10 继任借分（同 kimi-k2.5 口径）
  'doubao-seed-2-0-pro-260215': 63.5,
  'glm-5.1': 62.9,
  'deepseek-v4-flash-0731': 61.6,
  'deepseek-v4.1-flash-1017': 61.6,      // 11-10 继任借分（同 v4-flash-0731 口径）
  'qwen3.5-flash': 61.4,
  'qwen3.6-plus': 60.9,
  // —— default ——
  'MiniMax-M2.5': 54.9,
  'qwen3.6-flash': 54.3,
  'doubao-seed-2-0-lite-260215': 50.1,
  'doubao-seed-2-0-mini-260215': 44.6,
  'qwen3.5-plus': 42.3,
  // —— 链外（留档） ——
  'qwen3.7-plus': 59.9,
  'glm-5': 72.8,
  'qwen3-max-thinking': 43.2,
  'qwen-plus': 42.3,
};

/**
 * 首 token 延迟（ms）。数据出处两处：
 * - `qwen3.7-max` 8990 / `qwen3.6-plus` 4460：0911 token proxy 实测（见
 *   coworkAutoFailover.ts 链注释）与榜单 lat 4.46s。
 * - 其余取自 llm-leaderboard.html 的 `lat`（秒）×1000。
 * 表里没有的模型 = 无延迟数据 → **不闸**：不该因为缺数据就惩罚它。
 */
const MODEL_TTFT_MS: Readonly<Record<string, number>> = {
  'qwen3.7-max': 8990,
  'qwen3.6-plus': 4460,
  'deepseek-v4-flash-0731': 1420,
  'deepseek-v4-pro-0813': 1200,
  'qwen3.6-flash': 950,
  'kimi-k2.5': 690,
  'kimi-k2.6': 680,
};

/**
 * 维度 head 的延迟闸：ttft 超过此值的模型不得占据任何维度的第一名。
 *
 * 为什么需要：维度排序只读能力分，会把慢模型（qwen3.7-max 实测 ttft 8.99s）
 * 系统性推上「翻译/指令遵循」类任务的 head —— 链注释里它仍留在链上的理由恰恰是
 * 「延迟维度未实现」。这道闸是拿数据把延迟维度补上一小块。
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
 * 解析某模型在某维度上的分数，三级回落：实测 → 估计 → 综合分。
 * 三级全无 → null（调用方按「无数据」处理，排序里保持原链位次）。
 */
export function resolveModelDimensionScore(
  modelRef: string,
  dimension: IntentDimension,
): ModelDimensionScore | null {
  if (dimension === 'general') {
    return null;
  }
  const id = toShortId(modelRef);
  const measured = MEASURED_DIMENSION_SCORES[id]?.[dimension];
  if (typeof measured === 'number') {
    return { score: measured, source: 'measured' };
  }
  const estimated = ESTIMATED_DIMENSION_SCORES[id]?.[dimension];
  if (typeof estimated === 'number') {
    return { score: estimated, source: 'estimated' };
  }
  const composite = MODEL_COMPOSITE_SCORES[id];
  if (typeof composite === 'number') {
    return { score: composite, source: 'composite' };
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
 *   - `null`      = 维度这一层根本没参与（分类器超时 / 开关关闭）
 *   - `'general'` = 参与了，但这个 category 没有对应维度（chitchat / 未知 category /
 *                   short-anaphora-tier 的 'inherited:strong'），保持链序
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
 *     - 级 0：该维度有实测/估计分 —— 该维度的可信候选
 *     - 级 1：只有综合分 —— 没有该维度证据，退而用整体能力
 *     - 级 2：无任何数据 —— 保持链序
 *
 * 为什么必须分证据级：两级榜单的**量纲不同** —— benchlm 维度分区间约 28~100，
 * Vellum 综合分区间约 42~73。混在一张榜上排序，`doubao-seed-2-0-pro`（综合分 63.5）
 * 会在 code 维度越级压过 `glm-5.2` 的实测 61.0，而前者在 code 维度**根本没有评测
 * 数据**。「没有该维度证据」不该等于「该维度更强」，但也不等于「淘汰」——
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
    // 证据级：0 = 该维度有实测/估计分，1 = 仅综合分，2 = 无任何数据。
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
 * `glm-5.2 编程=61.0(实测)` / `glm-5.3 数学=80.7(估计)` / `doubao-… 编程=63.5(综合)`。
 */
export function describeModelDimensionScore(
  modelRef: string,
  dimension: IntentDimension,
): string {
  const resolved = resolveModelDimensionScore(modelRef, dimension);
  if (!resolved) return `${toShortId(modelRef)} ${DIMENSION_LABEL[dimension]}=无数据`;
  const sourceLabel = resolved.source === 'measured'
    ? '实测'
    : resolved.source === 'estimated' ? '估计' : '综合';
  const gated = isLatencyGated(modelRef) ? `,延迟闸(${MODEL_TTFT_MS[toShortId(modelRef)]}ms)` : '';
  return `${toShortId(modelRef)} ${DIMENSION_LABEL[dimension]}=${resolved.score}(${sourceLabel}${gated})`;
}