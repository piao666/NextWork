/**
 * L2 链路 B（layaChain）：把 L1 → L2 → L3 主链路里的 L2 双模型竞速替换为
 * 「Laya 推理 + 单 LLM 兜底」，与现行 race 链做影子对照（L2-chain）。
 *
 * 纪律来源：《L2改造修订计划v2_20261110》v2.1 §一～§九（P0–P5 拍板落定）：
 *  - P4 `COWORK_L3_MODE=strict`（本文件不直接消费，但整个实验依赖此前提）；
 *  - P5 `COWORK_ROUTING_CHAIN=next`（旧 L1/L3 shadow 摘除，本轴是台账上唯一
 *    分歧字段）；
 *  - D1 B 臂 `classification` 恒 null（直接绕开 category → `classifyDimension`
 *    走恒等链，与现行「分类失败」路径一致）；
 *  - D7 `resolveL2ChainMode` 默认 `laya` + ready 判定（endpoint/model/apiKey
 *    任一缺失 → 自动回 `race`，防单腿化退化）；
 *  - D6 `COWORK_L2_LAYA_ENDPOINT/_MODEL/_API_KEY` 优先，缺省回
 *    `NEXTWORK_LAYA_ACTIVE_*`（与 Stage2 同网关、同 model）；
 *  - C3 race 影子 fire-and-forget 在主路径 settle 后由**调用方**负责有界等待
 *    并入台账；本模块只负责并发火 off，不阻塞主路径。
 *
 * 红线（R4）：**不 import** `layaActiveRouter.ts / skillActivePolicy.ts /
 *  skillRoutingTrace.ts`（Stage2 三件套零改动、零共享 transport）。
 *
 * Criteria：按裁决⑫（`d49b663a`）执行负载主判改写，与 race 现行的
 *  `CLASSIFY_PROMPT_V3` 同源——后续任何 race prompt 调整必须同步评估这里
 *  （风险 R9），判分歧超阈时先核 criteria 是否落后。
 */

import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type { ClassifyDirectRaceOptions, ClassifyDirectRaceResult } from './directCoworkClassify';
import type { L2FailureReason, ValidCategory, ValidComplexity } from './directCoworkClassifyContract';
import { isValidComplexity, pickL2Failure } from './directCoworkClassifyContract';
import { getNativeTraceDir } from './layaNativeTrace';

// ─────────────────────────────────────────────────────────────────────────
// 链路形态开关（D7：默认 laya + ready 判定）
// ─────────────────────────────────────────────────────────────────────────

export const L2_CHAIN_MODES = ['race', 'laya'] as const;
export type L2ChainMode = (typeof L2_CHAIN_MODES)[number];

export const L2_CHAIN_ENV = 'COWORK_L2_CHAIN' as const;
export const L2_SHADOW_RACE_ENV = 'COWORK_L2_SHADOW_RACE' as const;

export const L2_LAYA_ENDPOINT_ENV = 'COWORK_L2_LAYA_ENDPOINT' as const;
export const L2_LAYA_MODEL_ENV = 'COWORK_L2_LAYA_MODEL' as const;
export const L2_LAYA_API_KEY_ENV = 'COWORK_L2_LAYA_API_KEY' as const;
export const L2_LAYA_FALLBACK_MODEL_ENV = 'COWORK_L2_LAYA_FALLBACK_MODEL' as const;
export const L2_CHAIN_POLICY_VERSION = 'l2-chain-v1' as const;

export const L2_LAYA_TIMEOUT_ENV = 'COWORK_L2_LAYA_TIMEOUT_MS' as const;

/** Stage2 端点（D6 缺省回退）—— 只读使用，不改写。 */
const STAGE2_ENDPOINT_ENV = 'NEXTWORK_LAYA_ACTIVE_ENDPOINT' as const;
const STAGE2_MODEL_ENV = 'NEXTWORK_LAYA_ACTIVE_MODEL' as const;
const STAGE2_API_KEY_ENV = 'NEXTWORK_LAYA_ACTIVE_API_KEY' as const;

export const DEFAULT_L2_LAYA_TIMEOUT_MS = 2000;
export const DEFAULT_L2_LAYA_FALLBACK_MODEL = 'ic-model';

/**
 * 三层降级链的 fallback 阶段预算（2026-11-27 海总裁决：laya 挂 → 双腿竞速 →
 * 全灭补跑 default 链）。
 *
 * **这是 fallback 自己的预算，不扣减 laya 已消耗**：laya 快速失败（500 约
 * 300~600ms）时兜底应拿到完整窗口；laya 超时吃满 2000ms 时总墙钟封顶
 * 2000+3500=5500ms，是文档 §3.2 论证过的可接受上限。
 */
export const L2_FALLBACK_BUDGET_ENV = 'COWORK_L2_FALLBACK_BUDGET_MS' as const;
export const DEFAULT_L2_FALLBACK_BUDGET_MS = 3500;

/**
 * 单腿最小可用预算：低于此值不再开腿（与 turnSkillRouter 的 MIN_LEG_BUDGET_MS
 * 同口径 —— Stage2 兜底已用「共享截止时间 + 最小腿预算」解过同构问题）。
 * 宁可返回空判决走 §九 null 兜底，也不拿 200ms 去赌一次必然超时的请求。
 */
export const L2_MIN_LEG_BUDGET_MS = 300;

export function readL2FallbackBudgetMs(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = Number(env[L2_FALLBACK_BUDGET_ENV]);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_L2_FALLBACK_BUDGET_MS;
}

export type L2LayaCallConfig = {
  endpoint: string | null;
  model: string | null;
  apiKey: string | null;
};

/**
 * D6 三层读取：`COWORK_L2_LAYA_*` 优先，缺省回 `NEXTWORK_LAYA_ACTIVE_*`。
 * 任一为空 → 调用方走 `race`（见 resolveL2ChainMode ready 判定）。
 */
export function readL2LayaCallConfig(
  env: Record<string, string | undefined> = process.env,
): L2LayaCallConfig {
  return {
    endpoint: env[L2_LAYA_ENDPOINT_ENV]?.trim() || env[STAGE2_ENDPOINT_ENV]?.trim() || null,
    model: env[L2_LAYA_MODEL_ENV]?.trim() || env[STAGE2_MODEL_ENV]?.trim() || null,
    apiKey: env[L2_LAYA_API_KEY_ENV]?.trim() || env[STAGE2_API_KEY_ENV]?.trim() || null,
  };
}

export function readL2LayaFallbackModel(
  env: Record<string, string | undefined> = process.env,
): string {
  const raw = env[L2_LAYA_FALLBACK_MODEL_ENV]?.trim();
  return raw || DEFAULT_L2_LAYA_FALLBACK_MODEL;
}

export function readL2LayaTimeoutMs(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = Number(env[L2_LAYA_TIMEOUT_ENV]);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_L2_LAYA_TIMEOUT_MS;
}

/**
 * D7：解析 `COWORK_L2_CHAIN`。
 *  - 'race' / 'laya' 显式：直接返回；
 *  - 缺省 / 非法值：默认 'laya'，但**仅当 Laya endpoint/model/apiKey 全配齐**
 *    才生效——任一缺失自动回 'race'（防单腿化退化）；
 *  - 显式 'laya' 但配置不齐 → 仍回 'race'（与缺省同口径，不留隐式单腿窗口）。
 */
export function resolveL2ChainMode(
  env: Record<string, string | undefined> = process.env,
): L2ChainMode {
  const raw = env[L2_CHAIN_ENV]?.trim().toLowerCase();
  if (raw === 'race') return 'race';
  const config = readL2LayaCallConfig(env);
  const layaReady = !!(config.endpoint && config.model && config.apiKey);
  if (raw === 'laya') return layaReady ? 'laya' : 'race';
  return layaReady ? 'laya' : 'race';
}

export function isL2ShadowRaceEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = env[L2_SHADOW_RACE_ENV]?.trim().toLowerCase();
  if (raw === '0' || raw === 'false') return false;
  return true;
}

// ─────────────────────────────────────────────────────────────────────────
// L2-tier criteria v3.4（2026-11-11：category 恢复 + complexity 与 V3 同源）
//
// **为什么必须产 category（D1 修订）**：Phase 3 的动态路由链是
//   category → dimension → `resolveDimensionOrderedChain` 重排 → 取该维度 head。
//   D1 原决策「B 臂 classification 恒 null」把这条链的第一环掐断了——实测 43 个
//   强档轮 dimension 100% 为 null，维度重排退化成恒等链，所有 complex 只能挤到
//   「链上第一个活的模型」（对照：同期 race 链 425 强档轮 dimension 全有效，
//   模型真的按 code/instruction/agent 维度分流）。所以 B 臂必须产出 category。
//
// **为什么 criteria 文本必须与 V3 同源**：Laya 与 race 是同一路由决策的两条实现，
//   判定语义一旦漂移，两臂对照的差异就混进了「提示词不同」这个噪声。这里的十类
//   定义与 complexity 三档逐字对齐 `CLASSIFY_PROMPT_V3`（`directCoworkClassifyPrompt.ts`）
//   ——改 V3 必须同步评估这里（风险 R9）。
//   V3 的第四档 `reasoning` 在 L2 侧并入 `complex`（decideTurnTier 同臂处理），
//   故三档 complex 文本 = V3 的 complex + reasoning 语义。
// ─────────────────────────────────────────────────────────────────────────

/**
 * instructions：**逐条覆盖 V3 的【四、关键判定纪律】八条**（2026-11-11 裁决⑬同源）。
 *
 * 为什么必须收全八条而不是压缩：同源 A/B 实测（race V3 vs laya criteria）显示，
 * 三档 criteria 文本虽已逐字一致，但 instructions 压缩掉纪律 2/4 后模型行为漂移——
 * 「工作汇报改邮件」race 判 medium、laya 判 simple（纪律 4：写作按材料规模/交付要求，
 * 常规内容可 medium）；「泰勒展开推导」race 判 reasoning、laya 判 medium（纪律 6：
 * 确有复杂推导才判 reasoning，L2 侧并入 complex）。判档纪律是行为契约，不能省。
 */
export const L2_LAYA_CRITERIA_INSTRUCTIONS: string =
  '仅按任务描述的实际执行负载判断，不凭任务名称、交付物字面、文件数量、输入长度升档或降档。判定纪律：'
  + '①只对当前请求分类，历史提问仅用于理解指代和任务延续；「继续、那这个呢、照刚才的方式」等明确承接语句结合历史任务判断，独立新问题按本轮内容判断；'
  + '②区分「询问如何做」与「要求实际执行」——「如何制作 PPT」通常是 simple/medium，「制作完整多页 PPT」通常是 complex；'
  + '③区分「局部任务」与「完整交付」——解释一段代码、修改一个函数通常不是 complex，开发并测试完整多模块程序通常是 complex；但要求实际写出或修改代码片段（哪怕只有一个函数）按 medium 起判，不归 simple；'
  + '④区分「知识问答」与「真实工具操作」——要求实际访问网页、提取多项信息、核验来源、保存结果等依赖操作时应判 complex，不因最终答案简短而降档；'
  + '⑤翻译、总结、写作按材料规模、专业难度和交付要求判断：短句可 simple，常规内容可 medium，跨多文件综合处理或大型交付可 complex；'
  + '⑥PPT、PDF、Excel、代码、报告、网页、Tool、Skill 等词语，以及输入长度、附件名称、工具数量，都不能单独触发 complex——复杂度按实际执行负载主判；'
  + '⑦挂载 Skill、数字员工或插件不代表任务复杂，不得仅因会话环境升档（挂了技能的会话里发「你好」依然是 simple）；'
  + '⑧仅依据当前输入中明确的信息判断，不假设未提供的附件内容、工具调用或隐藏工作量；信息不足时按已明确的工作量判断，不因任务可能复杂而一律升档。';

/**
 * complexity 三档（与 V3 的 simple/medium/complex 同源；V3 的 reasoning 并入 complex）。
 * 2026-11-11 关键修订：删除 v3.3 ② 的「即使单文件、即使演示用途」——V3 的 complex
 * 要求「完整、结构化、多模块、大规模成果」，单文件 demo/原型属 medium（这正是
 * 上一批 4 例 laya-stronger 的成因：v3.3 把单文件小游戏误升 complex）。
 */
export const L2_LAYA_CRITERIA = {
  simple:
    '简单闲聊、确定性事实、简短解释、短句翻译、局部轻量修改（不含需要实际写出或修改可运行代码片段的改动）。通常不需要多个相互依赖的执行步骤，也没有明显推理难点。仅询问「如何做」的计划咨询、只讨论不执行的对话（不产出成果物），归本档。',
  medium:
    '需要一定知识组织、常规专业分析、局部代码编写或调试、有限材料处理、少量简单操作、单张示意图或流程图的图形生成（如 SVG）。任务有一定工作量，但不构成复杂的执行依赖链或大型交付。',
  complex:
    '必须实际完成多个相互依赖的工具或操作步骤，或者交付完整、结构化、多模块、大规模成果。例如：真实浏览器访问→读取→提取并核验信息；制作完整多页 PPT；跨多份材料分析并形成正式报告；实现多模块可运行系统并测试。复杂度取决于实际执行负载，而非文字长度。真实工具操作类的 complex 不以步骤数量为必要条件——但仅查询单一事实、读取单个值的不算：查询天气、汇率、时间、股价等单一事实值，即使需要调用工具完成，也归 simple/medium，不归 complex。核心难点是复杂数学推导、非平凡算法证明、严密逻辑论证或多约束深度权衡的也归本档（L2 不单设 reasoning 档）；仅涉及技术、代码或多个工具步骤不等于本档。',
} as const;

/**
 * category 十类（**逐字对齐 `CLASSIFY_PROMPT_V3`【二、任务类别 category】**）。
 * 这是动态路由链的第一环：category → dimension → 维度重排 → 该维度 head 模型。
 */
export const L2_LAYA_CATEGORY_CRITERIA_INSTRUCTIONS =
  '判断当前请求属于哪一类任务，必须从左列十类中选择且只能选择一类。类别表示任务性质，不直接决定复杂度；混合任务按主要目标和实际执行需求选择最适合的一类。' as const;

export const L2_LAYA_CATEGORY_CRITERIA = {
  'qa:knowledge': '事实查询、概念解释、一般知识问答。',
  'code:generation': '编写、实现、修改代码或软件功能。',
  'code:debugging': '排查报错、定位缺陷、修复问题。',
  'agent:multi_step_planning': '需要协调多个依赖步骤、工具或系统完成的任务。',
  'writing:draft': '撰写、改写、润色文章、文档及其他内容。',
  'summary:short': '总结、提炼、归纳已有内容。',
  'translation': '语言翻译。',
  'reasoning:math': '数学计算、公式推导、数学证明。',
  'reasoning:analysis': '非平凡逻辑分析、复杂论证、多约束权衡。',
  'chitchat': '问候、闲聊、简单互动。',
} as const;

// ─────────────────────────────────────────────────────────────────────────
// Payload / Parser / Transport（复制自 layaActiveRouter.ts 骨架，零 import）
// ─────────────────────────────────────────────────────────────────────────

/**
 * 2026-11-15（P1-3 升级：代码级历史门控）：label 措辞降级被外测证明不足以阻挡历史
 * 污染——「北京今天天气如何」附带「你好」历史时 category 仍判 chitchat（margin 0.01，
 * systemone 网关两轮输出逐位一致，排除采样方差）。历史对判档的唯一正当用途是消解
 * 指代与任务延续，因此改为确定性预判：最新输入出现指代/延续信号词才附带历史。
 */
export const L2_COREF_SIGNALS: ReadonlyArray<string> = [
  '刚才',
  '刚刚',
  '上面',
  '上述',
  '前面',
  '之前',
  '这个',
  '那个',
  '继续',
  '接着',
  '再来',
  '下一步',
  '在此基础上',
  '它',
  '他',
  '她',
] as const;

export function shouldAttachHistoryForCoref(latestPrompt: string): boolean {
  for (const marker of L2_COREF_SIGNALS) {
    if (latestPrompt.includes(marker)) {
      return true;
    }
  }
  return false;
}

export function buildL2LayaPayload(input: {
  model: string;
  taskText: string;
}): { model: string; state: string; questions: Record<string, unknown> } {
  return {
    model: input.model,
    // 2026-11-15（P0，审计 §5.3）：「任务：」前缀由调用方 taskText 拼装时自带——这里
    // 再拼一次会让 systemone 收到「任务：任务：…」双重前缀，纯属输入噪声。
    state: input.taskText,
    // 2026-11-15（P2 实测否决，保留调查记录）：同一输入两次判定跨档暴露了采样随机性，
    // 曾尝试显式 temperature=0.1 收敛判类方差——systemone 是 TypeSafe 白名单网关，
    // 直接 400「TypeSafe System One does not accept the request field temperature」。
    // 分类确定性只能由网关/模型侧配置（已列入后端整改单），payload 保持无温度字段。
    // 2026-11-11（D1 修订）：一次调用同时要 category 与 complexity——category 是
    // 动态路由链的第一环（→ dimension → 维度重排），缺了它 B 臂就退化成固定 head。
    // systemone 的 `questions` 本就是按 key 组织的多问题映射，实测零额外延迟。
    questions: {
      complexity_choice: {
        type: 'choice',
        instructions: L2_LAYA_CRITERIA_INSTRUCTIONS,
        criteria: L2_LAYA_CRITERIA,
      },
      category_choice: {
        type: 'choice',
        instructions: L2_LAYA_CATEGORY_CRITERIA_INSTRUCTIONS,
        criteria: L2_LAYA_CATEGORY_CRITERIA,
      },
    },
  };
}

export type L2LayaDecisionStatus =
  | 'valid'
  | 'invalid'
  | 'timeout'
  | 'http_error'
  | 'not_ready';

export type L2LayaDecision = {
  status: L2LayaDecisionStatus;
  /** valid 时填三档之一；其余一律 null（不伪造成合法结论）。 */
  complexity: ValidComplexity | null;
  /** 2026-11-11（D1 修订）：category 十类之一。valid 时必有值——它是动态路由链
   *  的第一环（→ dimension → 维度重排 → 该维度 head 模型）。缺失/越界 → invalid。 */
  category: ValidCategory | null;
  confidence: number | null;
  noneProbability: number | null;
  /**
   * 路线 A（2026-11-11）：**第一 − 第二**的概率差（排除 none 项）。
   *
   * 与 Stage2 的 `computeMargin` 同口径（本模块零 import，故内联实现）：
   * `confidence` 是绝对概率，3 选 1 时均匀随机就是 0.333，模型再准也上不去；
   * 而「领先第二名多少」不受候选数影响，能区分「几乎平手」与「明显领先」。
   *
   * **只做观测，不参与放行决策**。null = 协议未给 probabilities / 候选不足 2 个。
   */
  margin: number | null;
  /** 原始概率分布（含 none 项）。null = 协议未给。 */
  probabilities: Record<string, number> | null;
  /** fetch 总耗时（含网络/网关），独立于模型自报 latency_ms。 */
  latencyMs: number;
  /** 模型自报 latency_ms（字段名与 systemone 协议一致）；非法为 null。 */
  modelLatencyMs: number | null;
  /** input tokens（usage.input_tokens）；非法为 null。 */
  inputTokens: number | null;
  errorDetail: string | null;
};

type RawAnswers = {
  answers?: Record<string, unknown>;
  model?: unknown;
  usage?: { input_tokens?: unknown };
  latency_ms?: unknown;
};

/**
 * strict parser：只接受 `simple/medium/complex` 三档 + 容错 `'reasoning'`→`'complex'`
 * （针对网关侧潜在枚举漂移，独立回归用例见 layaTierChain.test.ts）。
 * 2026-11-11：同时解析 `category_choice`（十类 strict 白名单）——两个 question 缺一
 * 即 invalid（category 是动态路由第一环，缺了它就退回固定 head，宁可走兜底腿）。
 * 缺失/空白/类型错误/越界一律 `invalid`，绝不伪造成合法结论。
 */
export function parseL2LayaTierDecision(
  raw: unknown,
): Omit<L2LayaDecision, 'latencyMs' | 'errorDetail'> {
  const invalid = (
    status: L2LayaDecisionStatus,
  ): Omit<L2LayaDecision, 'latencyMs' | 'errorDetail'> => ({
    status,
    complexity: null,
    category: null,
    confidence: null,
    noneProbability: null,
    margin: null,
    probabilities: null,
    modelLatencyMs: null,
    inputTokens: null,
  });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return invalid('invalid');
  }
  const body = raw as RawAnswers;
  const answer = body.answers?.complexity_choice;
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) {
    return invalid('invalid');
  }
  const choice = (answer as { choice?: unknown }).choice;
  if (typeof choice !== 'string' || !choice.trim()) {
    return invalid('invalid');
  }
  // 严格相等（与 Stage2 `parseLayaActiveDecision` 同口径）：criteria 三档是
  // 常量，网关协作本来就该返回原 case；不做 toLowerCase 宽容（一致 P1 修复，
  // 2026-11-10 双轴口径对齐）。仅做 trim + 'reasoning' → 'complex' 容错（裁决⑫，
  // 独立回归用例见 layaTierChain.test.ts）。
  let value = choice.trim();
  // 容错：网关若返回 'reasoning'（criteria 之外），按 D 拍板映射 'complex'。
  if (value === 'reasoning') value = 'complex';
  if (!isValidComplexity(value) || value === 'reasoning') {
    return invalid('invalid');
  }
  // category_choice：十类 strict 白名单（与 VALID_CATEGORIES 同源）。
  const rawCategory = (body.answers?.category_choice as { choice?: unknown } | undefined)?.choice;
  const category = typeof rawCategory === 'string' ? rawCategory.trim() : '';
  if (!isValidL2LayaCategory(category)) {
    return invalid('invalid');
  }
  const confidence = (answer as { confidence?: unknown }).confidence;
  const noneProbability = (answer as { none_probability?: unknown }).none_probability;
  // 路线 A：保留完整分布并算 margin（与 Stage2 同口径，本模块零 import 故内联）。
  // 只观测，不参与放行决策。
  let margin: number | null = null;
  let probabilities: Record<string, number> | null = null;
  const rawProbabilities = (answer as { probabilities?: unknown }).probabilities;
  if (rawProbabilities && typeof rawProbabilities === 'object' && !Array.isArray(rawProbabilities)) {
    const normalized: Record<string, number> = {};
    for (const [key, value] of Object.entries(rawProbabilities as Record<string, unknown>)) {
      if (typeof value === 'number' && Number.isFinite(value)) normalized[key] = value;
    }
    probabilities = normalized;
    const rank = (excludeNone: boolean): number[] => Object.entries(normalized)
      .filter(([key]) => !excludeNone || key !== 'none')
      .map(([, value]) => value)
      .sort((a, b) => b - a);
    // 单候选回退：排除 none 后不足 2 项时，用 none 作为对手再比一次
    // （Stage1 只召回 1 个技能时，none 就是唯一对手）。
    let ranked = rank(true);
    if (ranked.length < 2) ranked = rank(false);
    if (ranked.length >= 2) margin = +(ranked[0] - ranked[1]).toFixed(4);
  }
  const usageInput = body.usage?.input_tokens;
  const modelLatency = body.latency_ms;
  return {
    status: 'valid',
    complexity: value as Exclude<ValidComplexity, 'reasoning'>,
    category,
    confidence: typeof confidence === 'number' ? confidence : null,
    noneProbability: typeof noneProbability === 'number' ? noneProbability : null,
    margin,
    probabilities,
    modelLatencyMs: typeof modelLatency === 'number' ? modelLatency : null,
    inputTokens: typeof usageInput === 'number' ? usageInput : null,
  };
}

/**
 * category 十类 strict 白名单（2026-11-11）。与 `VALID_CATEGORIES` 同源——
 * 用本地 const 数组而非直接 import，避免与 contract 模块形成循环依赖，同时
 * 让「十类定义」在本模块内一眼可见（与 V3 prompt 逐字对应）。
 */
const L2_LAYA_VALID_CATEGORIES = [
  'qa:knowledge',
  'code:generation',
  'code:debugging',
  'agent:multi_step_planning',
  'writing:draft',
  'summary:short',
  'translation',
  'reasoning:math',
  'reasoning:analysis',
  'chitchat',
] as const satisfies readonly ValidCategory[];

export function isValidL2LayaCategory(value: unknown): value is ValidCategory {
  return typeof value === 'string'
    && (L2_LAYA_VALID_CATEGORIES as readonly string[]).includes(value);
}

/**
 * 一次 L2-tier Laya systemone 调用（fetch 可注入便于离线测试）。
 * 骨架复制自 `layaActiveRouter.callLayaActiveDecision`，保持 Bearer +
 * AbortController + status check + JSON parse 同形状，但**不 import** Stage2 模块。
 */
export async function callL2LayaTierClassification(input: {
  taskText: string;
  config: L2LayaCallConfig;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}): Promise<L2LayaDecision> {
  const fail = (status: L2LayaDecisionStatus, detail: string): L2LayaDecision => {
    // 2026-11-13 L2 静默兜底盲区诊断：判档 laya 失败本来只进台账
    // （fallbackApplied），台账一旦写不出整个链路就完全失明（13 号每轮
    // 走 ic 兜底却查不到 laya 失败原因的教训）。契约不变：不 throw、不阻断
    // 兜底，只加一行 warn 让 main log 看得见。
    try {
      console.warn(`[LayaTierChain][L2] classify fell back: status=${status} detail=${detail}`);
    } catch { /* diagnostics must never throw */ }
    return {
      status,
      complexity: null,
      category: null,
      confidence: null,
      noneProbability: null,
      margin: null,
      probabilities: null,
      modelLatencyMs: null,
      latencyMs: 0,
      inputTokens: null,
      errorDetail: detail,
    };
  };
  if (!input.config.endpoint || !input.config.model || !input.config.apiKey) {
    return fail('not_ready', 'endpoint/model/apiKey missing (all required; no default)');
  }
  const started = Date.now();
  const doFetch = input.fetchImpl ?? fetch;
  try {
    const res = await doFetch(input.config.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${input.config.apiKey}`,
      },
      body: JSON.stringify(
        buildL2LayaPayload({ model: input.config.model, taskText: input.taskText }),
      ),
      signal: AbortSignal.timeout(input.timeoutMs),
    });
    const parsed = parseL2LayaTierDecision(await res.json());
    const base = { ...parsed, latencyMs: Date.now() - started };
    if (!res.ok) {
      try {
        console.warn(`[LayaTierChain][L2] classify fell back: status=http_error detail=http ${res.status}`);
      } catch { /* diagnostics must never throw */ }
      return { ...base, status: 'http_error', complexity: null, errorDetail: `http ${res.status}` };
    }
    return { ...base, errorDetail: null };
  } catch (error) {
    const elapsed = Date.now() - started;
    const aborted =
      error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    try {
      console.warn(
        `[LayaTierChain][L2] classify fell back: status=${aborted ? 'timeout' : 'invalid'}`
        + ` detail=${error instanceof Error ? error.message : String(error)}`,
      );
    } catch { /* diagnostics must never throw */ }
    return {
      status: aborted ? 'timeout' : 'invalid',
      complexity: null,
      category: null,
      confidence: null,
      noneProbability: null,
      margin: null,
      probabilities: null,
      modelLatencyMs: null,
      latencyMs: elapsed,
      inputTokens: null,
      errorDetail: error instanceof Error ? error.message : String(error),
    };
  }
}

// ─────────────────────────────────────────────────────────────────────────
// L2 影子 race trace（C3-radical 解：独立 trace 落盘，零 bounded-await）
// ─────────────────────────────────────────────────────────────────────────

/**
 * 2026-11-10 终案（取代 bounded-await C3）：影子 race 不在台账写入处做
 * 「~500ms 有界等待」——那个等待实际串行在 turn 路径上（并发下既等不满、
 * 又白等），复盘口径里 shadow 字段大面积 null 是机制本身造成的。
 * 改为：race promise settle 后（race 自带 2500ms 窗口，promise 永远 settle）
 * fire-and-forget 追加到独立 trace 文件，主 turn 路径零等待、零影子开销；
 * race 的真实端到端时延=fire→settle 全量，60/60 组都有 race 判档。
 * 台账侧 shadowRace* 只保留可选快照直填（Step 3 已写），不再做 bounded-await。
 */
export const L2_SHADOW_TRACE_FILE_NAME = 'l2-shadow-race.jsonl';

export const L2_SHADOW_TRACE_FILE_ENV = 'COWORK_L2_SHADOW_TRACE_FILE' as const;

export type L2ShadowRaceTrace = {
  /** 关联键（与 routing ledger `run_id`、native-trace `native_run_id`、
   *  skill-routing-trace `run_id` 同值；direct 通道没有 runId 概念时退化
   *  为 sessionId+ts 派生键——调用方负责生成并一致传入）。 */
  run_id: string;
  ts: string;
  sessionId: string;
  channel: 'direct' | 'engine';
  /** 影子 race 的真实端到端时延（fire→settle 全量，不被任何观察窗截断）。 */
  settleMs: number;
  /** 影子 race 腿数（ClassifyDirectRaceResult.legCount → 计费可观测）。 */
  legCount: number | null;
  /** 影子 race 胜腿 model（race.model）；全灭为空串。 */
  model: string;
  /** 影子 race 判定的 complexity（null = 全灭/null 轮）。 */
  complexity: ValidComplexity | null;
  /** 影子 race 失败原因（race.failure；null = 成功）。 */
  failure: L2FailureReason | null;
};

export function resolveL2ShadowTraceFile(env: NodeJS.ProcessEnv = process.env): string | null {
  const explicit = (env[L2_SHADOW_TRACE_FILE_ENV] ?? '').trim();
  if (explicit) return explicit;
  const dir = getNativeTraceDir();
  return dir ? join(dir, L2_SHADOW_TRACE_FILE_NAME) : null;
}

/** fire-and-forget：trace 写失败只告警，绝不影响路由主路径。 */
export function appendL2ShadowRaceTraceLine(trace: L2ShadowRaceTrace): boolean {
  const file = resolveL2ShadowTraceFile();
  if (!file) return false;
  try {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify(trace)}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
}

/**
 * 调用方在影子 race fire-and-forget 起跑后把 promise 交给本函数：
 * 注册 settle 回调、把 race 结果以完整 settleMs 落 trace。**永不阻塞、永不
 * throw**——race 原本就「fire 即忘」；返回 void，调用方不需要 await。
 *
 * 命名纪律（防把 trace 写当成「关了又开」）：
 *   - 输入 promise 一定不能是已经在别处 .then(...修改原值的；那是 twoplaces
 *     竞争同一 promise；
 *   - 失败由 race.{failure} 报告或上层 catch(then null)——本函数两种都能写。
 */
export function settleShadowRaceTrace(input: {
  promise: Promise<ClassifyDirectRaceResult | null>;
  runId: string;
  sessionId: string;
  channel: 'direct' | 'engine';
  startedAtMs: number;
}): void {
  input.promise
    .then((result) => {
      appendL2ShadowRaceTraceLine({
        run_id: input.runId,
        ts: new Date().toISOString(),
        sessionId: input.sessionId,
        channel: input.channel,
        settleMs: Date.now() - input.startedAtMs,
        legCount: result?.legCount ?? null,
        model: result?.model ?? '',
        complexity: result?.classification?.complexity ?? null,
        failure: result?.failure ?? null,
      });
    })
    .catch(() => {
      // race 异常路径已被调用方 .catch(() => null) 兜住——这里只负责最后一层
      // 兜底吞掉（fire-and-forget 纪律：绝不 throw 到路由主路径）。
    });
}

// ─────────────────────────────────────────────────────────────────────────
// 主链 entry（骨架，Step 3 在 main.ts / adapter 才接 wire）
// ─────────────────────────────────────────────────────────────────────────

export type L2LayaChainSource = 'laya' | 'race_fallback' | 'llm_fallback';

/**
 * 三层降级链的兜底阶段（2026-11-27 海总裁决）。
 *
 * - `race`：双腿竞速（ic-model ‖ ic-model-bk）给出了判决；
 * - `default_chain`：竞速全灭，race 内部补跑 default 档链 head 后给出判决。
 *
 * 顺序即触发顺序；`legCount` 反推口径见 `runL2FallbackChain`。
 */
export type L2FallbackStage = 'race' | 'default_chain';

/**
 * 兜底链产出（原单腿 `runLlmFallback` 的形状扩展）。
 *
 * 与 `L2ChainResult` 的分工：本类型只描述**兜底这一段**，不承载 laya 的信息
 * ——laya 的失败态由 `L2ChainResult.failure` 单独记，避免「laya 不响应」与
 * 「laya 响应但兜底也挂」在台账里混成一条。
 */
export type L2FallbackOutcome = {
  classification: { category: string; complexity: ValidComplexity } | null;
  /** 兜底腿自身的最终失败态（laya 的失败态不在这里）。 */
  failure: L2FailureReason | null;
  /** 生效模型：竞速胜者 / 补跑模型；全灭为空串。 */
  model: string;
  latencyMs: number;
  /** 实际发出腿数：竞速命中恒 2；default 补跑命中 3；预算不足 0。 */
  legCount: number;
  /** 本次兜底实际走的阶段（由 legCount 反推：<3 = race；≥3 = default_chain）。 */
  stage: L2FallbackStage;
  /** true = 本轮**没跑** default 补跑腿（预算不足 / abort / 无候选，三者同义）。 */
  defaultChainSkipped: boolean;
};

export type L2ChainResult = {
  /**
   * 2026-11-11（D1 修订）：**不再恒 null**。Laya valid 时给出 `{category, complexity}`，
   * 与 race 臂的 `DirectClassification` 同形状——这是动态路由链的第一环：
   *   category → `resolveDimensionForClassification` → 维度重排 → 该维度 head 模型。
   * 修复前恒 null 导致 43/43 强档轮 dimension 为 null、所有 complex 挤固定 head。
   * 兜底腿命中时取其真实 classification；双挂为 null（走 §九 null 兜底）。
   */
  classification: { category: ValidCategory; complexity: ValidComplexity } | null;
  /** 生效 complexity（Laya valid → laya 给的；fallback → 兜底腿给的）。 */
  complexity: ValidComplexity | null;
  /** 兜底是否被触发。 */
  fallbackApplied: boolean;
  /** 兜底腿给的 complexity（fallbackApplied=true 时与 complexity 相同）。 */
  fallbackComplexity: ValidComplexity | null;
  /** 生效模型名：laya → 'xjyh-jev-1.1'；fallback → 'ic-model'。 */
  model: string;
  /** 主路径来源（用于 trace/台账区分）。 */
  source: L2LayaChainSource;
  /** Laya 主路径的失败原因（兜底腿的真实失败原因见 fallbackFailure）。 */
  failure: L2FailureReason | null;
  /** Laya 真实延迟（ms）；race arm 不适用。 */
  latencyMs: number;
  /** Laya 自报 model latency（ms）；race arm 不适用。 */
  modelLatencyMs: number | null;
  /** 影子 race 字段（C3）：调用方 fire-and-forget 起跑后由台账入口处回填。 */
  shadowRaceComplexity?: ValidComplexity | null;
  shadowRaceLatencyMs?: number | null;
  shadowRaceLegCount?: number | null;
  // ── 三层降级链字段（2026-11-27）──────────────────────────────────────
  // laya 命中时全为空/0；进了兜底才填。与 fallbackApplied / fallbackComplexity
  // 的分工：那两枚只答「兜底有没有给出判决」，这四枚答「兜底怎么走的、走了多远」。
  /** 兜底阶段；laya 命中为 null。 */
  fallbackStage: L2FallbackStage | null;
  /** 兜底实际发出腿数（laya 命中 0；竞速 2；补跑命中 3；预算不足 0）。 */
  fallbackLegCount: number;
  /** 兜底腿自身的最终失败态（laya 的原始失败态仍在 failure）。 */
  fallbackFailure: L2FailureReason | null;
  /** 兜底总墙钟（含竞速 + default 补跑）。 */
  fallbackLatencyMs: number;
};

/** 失败 Laya 决策 → driver 内部 L2FailureReason。 */
function toL2Failure(status: L2LayaDecisionStatus): L2FailureReason {
  switch (status) {
    case 'timeout':
      return 'timeout';
    case 'http_error':
      return 'transport-error';
    case 'not_ready':
      return 'no-verdict';
    case 'invalid':
    default:
      return 'no-verdict';
  }
}

/**
 * 三层降级链的兜底分派（2026-11-27 海总裁决：laya 挂 → 双腿竞速 → 全灭补跑
 * default 链）。
 *
 * **为什么把分派收在本模块**：direct 与 engine 历史上分叉过
 * `availableModelIds` 漏传（引擎通道忘了传目录快照，兜底补跑会选中已下架的
 * 模型）。两处同构的代码必须共享同一份实现，否则同一条兜底链会在两个通道走出
 * 两种行为。
 *
 * **预算语义**：`budgetMs` 是**兜底自己的窗口**，不扣减 laya 已消耗的时间——
 * 见 `DEFAULT_L2_FALLBACK_BUDGET_MS` 的说明。
 *
 * **`classifyRace` 由调用方注入**而不是本模块 import：本文件对
 * `directCoworkClassify` 只保留 type-only 依赖（文件头「零运行时依赖」的纪律），
 * 避免将来 `directCoworkClassify → layaTierChain` 一加就成循环。
 *
 * **方案 A（补跑固定 1 条）**：竞速两腿并发 + 全灭后补跑 default 档链 head，
 * 这两层都已在 `classifyDirectComplexityRace` 内部实现（`directCoworkClassify.ts`
 * 的 `resolveNextAutoFailoverModel({ tier: 'default' })` 那一段）。本函数**不再
 * 自己补跑一遍**——那会双计费。
 */
export async function runL2FallbackChain(input: {
  budgetMs: number;
  options: ClassifyDirectRaceOptions;
  classifyRace: (options: ClassifyDirectRaceOptions) => Promise<ClassifyDirectRaceResult>;
}): Promise<L2FallbackOutcome> {
  const startedAt = Date.now();
  const elapsed = (): number => Date.now() - startedAt;
  const budgetLeft = input.budgetMs - elapsed();
  const raceTimeoutMs = Math.min(input.options.timeoutMs ?? budgetLeft, budgetLeft);

  // 预算不足：不开腿，如实返回空判决（调用方进 §九 null 兜底）。
  // 宁可诚实为 null，也不拿 200ms 去赌一次必然超时的请求。
  if (raceTimeoutMs < L2_MIN_LEG_BUDGET_MS) {
    return {
      classification: null,
      failure: null,
      model: '',
      latencyMs: elapsed(),
      legCount: 0,
      stage: 'race',
      defaultChainSkipped: true,
    };
  }

  const raceResult = await input.classifyRace({
    ...input.options,
    timeoutMs: raceTimeoutMs,
  }).catch((): ClassifyDirectRaceResult | null => null);

  // stage 由 race 显式回报的 `chained` 判定，**不能**用 legCount 反推：
  // 竞速腿数本身可变（primary 与备腿去重后可能是 2 条，也可能 3 条），
  // legCount === 3 在「3 腿竞速、没补跑」下会误标成 default_chain
  // （2026-11-27 首轮真机验证实测：竞速发了 laya + ic-model + ic-model-bk
  // 三条腿，legCount=3，stage 被错记成 default_chain）。
  const legCount = raceResult?.legCount ?? 0;
  const chained = raceResult?.chained === true;
  const stage: L2FallbackStage = chained ? 'default_chain' : 'race';
  const classification = raceResult?.classification
    && isValidL2LayaCategory(raceResult.classification.category)
    ? {
        category: raceResult.classification.category,
        complexity: raceResult.classification.complexity as ValidComplexity,
      }
    : null;

  return {
    classification,
    failure: pickL2Failure([raceResult?.failure ?? null]),
    model: classification ? (raceResult?.model ?? '') : '',
    latencyMs: elapsed(),
    legCount,
    stage,
    // 「该跑补跑但没跑」= 竞速全灭 且 没发起补跑（预算不足 / abort / 无候选）。
    // 竞速命中时不标 skipped —— 补跑本就不需要，标了会把健康路径记成异常。
    defaultChainSkipped: classification === null && !chained,
  };
}

/**
 * 链路 B 主入口（**本 Step 不导出给通道**；Step 3 由 main.ts / adapter 调用）。
 *
 * 不负责触发 race 影子——race 影子由调用方在自己 tick 内独立 fire-and-forget
 * 并发跑，本函数只确保主路径不被影子阻塞。
 *
 * @param deps.runFallbackChain 三层兜底链（2026-11-27：单腿 → 双腿竞速 + default 补跑）
 */
export async function classifyDirectByLayaChain(input: {
  taskText: string;
  config?: L2LayaCallConfig;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  env?: Record<string, string | undefined>;
  deps: {
    /**
     * 兜底链（原 `runLlmFallback`）。
     * @param budgetMs 本阶段可用墙钟预算（见 `readL2FallbackBudgetMs`）
     */
    runFallbackChain: (budgetMs: number) => Promise<L2FallbackOutcome>;
  };
}): Promise<L2ChainResult> {
  const env = input.env ?? process.env;
  const config = input.config ?? readL2LayaCallConfig(env);
  const timeoutMs = input.timeoutMs ?? readL2LayaTimeoutMs(env);

  const decision = await callL2LayaTierClassification({
    taskText: input.taskText,
    config,
    timeoutMs,
    fetchImpl: input.fetchImpl,
  });

  if (decision.status === 'valid' && decision.complexity && decision.category) {
    const model = (config.model ?? 'laya').trim() || 'laya';
    return {
      // 2026-11-11（D1 修订）：产出真实 classification —— 动态路由链的第一环。
      classification: { category: decision.category, complexity: decision.complexity },
      complexity: decision.complexity,
      fallbackApplied: false,
      fallbackComplexity: null,
      model,
      source: 'laya',
      failure: null,
      latencyMs: decision.latencyMs,
      modelLatencyMs: decision.modelLatencyMs,
      // 三层降级链字段：laya 命中即空，兜底未启动。
      fallbackStage: null,
      fallbackLegCount: 0,
      fallbackFailure: null,
      fallbackLatencyMs: 0,
    };
  }

  // Laya invalid/timeout/http_error/not_ready → 三层兜底链（双腿竞速 → default 补跑）。
  const fb = await input.deps.runFallbackChain(readL2FallbackBudgetMs(env));
  // P0 修正（2026-11-10 拍板）：双挂时 `failure` 记**Laya 的原始失败态**——
  // 由 Laya 决策的 status 推（toL2Failure），不取 fb.failure。
  // 理由：本字段是 L2 分类器在台账 `l2Status` 上的唯一签名，若记兜底腿的
  // outcome.failure（transport-error 居多），laya 的真因（timeout 居多）就
  // 完全被覆盖，复盘无法分辨「Laya 不响应」与「Laya 响应但兜底腿挂」。
  // 兜底腿自己的失败态现在有了独立字段 `fallbackFailure`（2026-11-27），
  // 两个来源彻底分离，不再靠 fallbackApplied / fallbackComplexity 联合表达。
  return {
    // 2026-11-11（D1 修订）：兜底腿命中时同样产出真实 classification——if 它只给
    // complexity 没给合法 category，则退化为 null（宁可走 §九 null 兜底，也不塞伪值）。
    classification: fb.classification && isValidL2LayaCategory(fb.classification.category)
      ? { category: fb.classification.category, complexity: fb.classification.complexity }
      : null,
    complexity: fb.classification?.complexity ?? null,
    fallbackApplied: true,
    fallbackComplexity: fb.classification?.complexity ?? null,
    model: fb.model,
    // 2026-11-27：三层链路下兜底来源恒为 race 臂（竞速或 default 补跑）。
    // `'llm_fallback'` 退役为只读历史值，新代码不再产生。
    source: 'race_fallback',
    failure: fb.classification ? null : toL2Failure(decision.status),
    latencyMs: decision.latencyMs,
    modelLatencyMs: decision.modelLatencyMs,
    fallbackStage: fb.stage,
    fallbackLegCount: fb.legCount,
    fallbackFailure: fb.failure,
    fallbackLatencyMs: fb.latencyMs,
  };
}
