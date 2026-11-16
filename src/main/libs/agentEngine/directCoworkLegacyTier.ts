/**
 * T3（旁路对比 · 形态 A，裁决⑥）：**改造前（legacy）档位链条**的纯函数重建。
 *
 * 这里冻结的是 B1/B4 落地之前（≤ `5db339db`，2026-11-03 时代）的判定语义，
 * 不是「现在的语义再松一点」。对照物——era 快照里的四段：
 *  - openclawRuntimeAdapter（引擎通道合并表达式，era :9551-9605）
 *  - main.ts（direct 通道合并表达式，era :13283-13320——当时代码里
 *    null 兜底**没有**轻交互否决位）
 *  - directCoworkClassifyRules（era）——旧 L1 规则层：anaphora 无真实分类
 *    可继承时**伪造** `category='inherited:strong', complexity='complex'`
 *  - resolveCronPromptTier（era main.ts :7449）——crhon 通道：
 *    L2 complex/reasoning → strong；长任务形态 → strong；其余按 complexity
 *
 * 纪律（整合设计 §2.1）：**不许 import 现行的 directCoworkClassifyRules /
 * directCoworkTierDecision / directCoworkL3Rules** —— B1/B4/B3 的改动会把
 * 这里的「时代快照」悄悄污染成「新版换皮」。需要的判定词表/正则一律在
 * 本文件内独立重抄。两侧漂移由 directCoworkLegacyTier.test.ts 的 era 快照
 * 对照用例拦住。
 *
 * 保真验证（T3 硬门槛）：拿本函数对 1103 台账 ledger-20261103.jsonl 的
 * 125 行做逐行回放，tier 一致率 ≥98%、via 一致率 ≥95% 才算通过（回放脚本
 * scripts/perf/cr-legacy-fidelity.cjs）。
 *
 * 本模块与现行 L3 一样是 0ms 纯函数（无 fs / 无台账读 / 无模型调用）：
 * 一切「上一轮」信息都由调用方从台账读出后传进来 —— compare 模式下
 * 只在分类器失败时才需要那次读取，与现行 next 链的读法完全一致（见
 * routingLedger.readLastRoutingVerdictBySession）。
 */

// ─────────────────────────────────────────────────────────────────────────
// 链路形态开关（裁决⑥：compare 是海总要的常开形态；next 是现行行为）
// ─────────────────────────────────────────────────────────────────────────

export const ROUTING_CHAIN_MODES = ['legacy', 'next', 'compare', 'swap'] as const;
export type RoutingChainMode = (typeof ROUTING_CHAIN_MODES)[number];

export const ROUTING_CHAIN_ENV = 'COWORK_ROUTING_CHAIN' as const;

/** legacy 充当生效方的模式（旧判定管事；新链影子）。swap 不在集合内 —— 新链生效。 */
export const LEGACY_LIVE_MODES: ReadonlySet<RoutingChainMode> = new Set(['legacy', 'compare']);
/** 需要计算 legacy 影子判定的模式（生效或记账）：生效方两种 + swap 的影子记账。 */
export const LEGACY_COMPUTE_MODES: ReadonlySet<RoutingChainMode> = new Set(['legacy', 'compare', 'swap']);

/**
 * 解析链路开关。
 *  - `legacy` ：定档完全回到改造前语义（旧 L1 伪造、旧并集、宽词表、无新鲜度门）；
 *  - `next`   ：现行行为（新 L1 + B4 合并层 + 按 COWORK_L3_MODE 的 L3）——即本开关
 *               引入之前的默认态；
 *  - `compare`：**生效逻辑与 legacy 相同**，但新链路照常计算并双判记账
 *               （legacyTier/nextTier/chainDivergent 等字段）——海总裁定的常开形态。
 *  - `swap`（裁决⑪ 2026-11-10 海总拍板）：**翻转 compare —— 新链生效、旧链只算
 *               不生效、照常双判记账**（行为面 = next；观测面 = compare）。前置依据已闭
 *               环：保真回放双过（125/125、113/113）+ T4 全量（-32.7%/零误升/零抖动）。
 *  缺省/非法值 → 'swap'（裁决⑪：新链自此接入系统；回退口 = 显式设 compare/legacy/next）。
 */
export function resolveRoutingChainMode(env: NodeJS.ProcessEnv = process.env): RoutingChainMode {
  const raw = env[ROUTING_CHAIN_ENV]?.trim().toLowerCase();
  return ROUTING_CHAIN_MODES.find(mode => mode === raw) ?? 'swap';
}

// ─────────────────────────────────────────────────────────────────────────
// 旧宽词表（era directCoworkClassifyRules 的 isLongTaskShaped，逐字重抄）
// ─────────────────────────────────────────────────────────────────────────

const MIN_LONG_TASK_CHARS = 12;
const LONG_TASK_VERBS = [
  '生成', '制作', '创建', '编写', '撰写', '翻译', '总结', '分析',
  '重构', '设计', '绘制', '开发', '搭建', '整理', '排版', '规划', '导出',
  '产出', '输出', '做个', '做一个', '做一份', '做一张', '出一份', '来一份', '写个',
  'generate', 'create', 'write', 'build', 'translate', 'summarize', 'analyze',
];
const LONG_TASK_NOUNS = [
  'ppt', 'pptx', 'word', 'docx', 'excel', 'xlsx', 'pdf', 'csv',
  '文件', '报告', '文档', '表格', '演示', '幻灯', '图表', '海报', '清单',
  '方案', '脚本', '代码', '网页', '网站', '应用', '视频', '音频', '图片',
  '简历', '邮件', '文案', '说明书', '教程', '手册', '大纲',
];
const LONG_TASK_VERB_RE = new RegExp(LONG_TASK_VERBS.join('|'), 'i');
const LONG_TASK_NOUN_RE = new RegExp(LONG_TASK_NOUNS.join('|'), 'i');

/** era isLongTaskShaped（0928 并集补丁词表）：长度≥12 时动词或名词任一即命中。 */
export function legacyIsLongTaskShaped(prompt: string): boolean {
  const text = prompt?.trim() ?? '';
  if (!text) return false;
  const hitVerb = LONG_TASK_VERB_RE.test(text);
  const hitNoun = LONG_TASK_NOUN_RE.test(text);
  if (text.length >= MIN_LONG_TASK_CHARS) return hitVerb || hitNoun;
  return hitVerb && hitNoun;
}

// ─────────────────────────────────────────────────────────────────────────
// 旧 L1 规则层形状判定（era rules，逐字重抄 —— 与现行 B1 版刻意不同：
// 无 60min 新鲜度门、无轻交互门、anaphora-tier 伪造 inherited:strong）
// ─────────────────────────────────────────────────────────────────────────

const MAX_ANAPHORA_CHARS = 16;
const MAX_GREETING_CHARS = 12;
const TAIL = '[\\s。.，,！!？?~～]*';
const GREETING_TAIL = '[\\s。.，,！!？?~～啦呀哟呗哈嗯哦]*';

const GREETING_RE = new RegExp(
  '^(你好|您好|hi|hello|嗨|哈喽|在吗|在么|谢谢|多谢|辛苦了|收到|好的|好滴|嗯+|哦+|ok|okay)'
  + GREETING_TAIL
  + '$',
  'i',
);
const ANAPHORA_CONTINUE_RE = new RegExp(
  '^(继续|接着(说|来|讲|写|做|跑)?|再来(一次|一遍)|再(问|说|跑|试|发|看)一(次|遍)|go on|go ahead)'
  + TAIL
  + '$',
  'i',
);
const ANAPHORA_POINTING_RE = new RegExp(
  '^那?(这个|那个|这|那|它|上面(的)?|刚才(的)?|之前(的)?|前(面|一个)?)'
  + '(方案|问题|思路|做法|代码|bug|报错|需求|文件|答案|结果)?'
  + '(呢|怎么样|如何|咋样|对吗|行吗|可以吗)?'
  + TAIL
  + '$',
);
const ANAPHORA_CHANGE_RE = new RegExp(
  '^(改成|换成|换|改|修|删)这?个?(呢|吧|试试|看)?' + TAIL + '$',
);

function eraIsGreeting(prompt: string): boolean {
  const text = prompt.trim();
  return text.length <= MAX_GREETING_CHARS && GREETING_RE.test(text);
}

export function legacyIsShortAnaphoraShaped(prompt: string): boolean {
  const text = prompt.trim();
  if (!text || text.length > MAX_ANAPHORA_CHARS) return false;
  return ANAPHORA_CONTINUE_RE.test(text) || ANAPHORA_POINTING_RE.test(text) || ANAPHORA_CHANGE_RE.test(text);
}

/** era L1 规则层的可行值：可能带出伪造类别 inherited:strong（不进合法类目表）。 */
export type LegacyRuleVerdict = {
  ruleId: 'greeting' | 'short-anaphora' | 'short-anaphora-tier';
  category: string;
  complexity: string;
  inherited: boolean;
} | null;

/** era matchClassificationRules 的语义重抄（wantsStrongTier / nullInheritedTier 只消费前两行）。 */
export function legacyMatchClassificationRules(input: {
  prompt: string;
  inheritedClassification: { category: string; complexity: string } | null;
  inheritedTier: 'strong' | 'default' | null;
}): LegacyRuleVerdict {
  const text = input.prompt?.trim() ?? '';
  if (!text) return null;
  if (eraIsGreeting(text)) {
    return { ruleId: 'greeting', category: 'chitchat', complexity: 'simple', inherited: false };
  }
  if (legacyIsShortAnaphoraShaped(text)) {
    const inherited = input.inheritedClassification;
    if (inherited) {
      if (typeof inherited.complexity === 'string' && inherited.complexity && typeof inherited.category === 'string' && inherited.category) {
        return { ruleId: 'short-anaphora', category: inherited.category, complexity: inherited.complexity, inherited: true };
      }
    }
    // B1 之前的旧语义：无分类可继承时伪造 inherited:strong/complex。
    if (input.inheritedTier === 'strong') {
      return { ruleId: 'short-anaphora-tier', category: 'inherited:strong', complexity: 'complex', inherited: true };
    }
  }
  return null;
}

// ─────────────────────────────────────────────────────────────────────────
// 旧合并表达式（era 引擎通道 :9597-9605；直接通道同构但无轻交互否决——
// era 代码里两条通道的差异只在 nullTierFallback 那一臂：引擎侧
// `nullInheritedTier === 'strong' && !isLightInteractionShaped(prompt)`，
// direct 侧只有 `nullInheritedTier === 'strong'`。isLightInteractionShaped
// 是 2026-10-03 的词表（先于 B1 落地），因此**属于 era 语义**，一并重抄。
// ─────────────────────────────────────────────────────────────────────────

const MAX_LIGHT_INTERACTION_CHARS = 20;
const LIGHT_QUESTION_RE = /[?？]|吗|呢|多少|几|什么|怎么|如何|为什么|哪个|哪一|是不是|有没有/;

function eraIsLightInteractionShaped(prompt: string): boolean {
  const text = prompt?.trim() ?? '';
  if (!text || text.length > MAX_LIGHT_INTERACTION_CHARS) return false;
  if (legacyIsShortAnaphoraShaped(text)) return false;
  if (LONG_TASK_NOUN_RE.test(text)) return false;
  return LIGHT_QUESTION_RE.test(text) || eraIsGreeting(text);
}

/** 台账 via 的历史枚举（era）：engine-route / direct-route / null-fallback / long-task-shape / vision。 */
export const LEGACY_TIER_VIAS = ['engine-route', 'direct-route', 'null-fallback', 'long-task-shape', 'vision'] as const;
export type LegacyTierVia = (typeof LEGACY_TIER_VIAS)[number];

export type LegacyTierDecision = {
  /** era 逻辑下本轮申请的档位。 */
  tier: 'strong' | 'default';
  /** era 的升档来源（回放对账用：与台账 upgradeTrail[0].via 同口径比对）。 */
  via: Exclude<LegacyTierVia, 'direct-route'>;
  /** era L1 规则层命中即可作前后文对账（ruleId 含伪造类别轮） */
  ruleId: string | null;
  /** 伪造类别轮为 true —— 帮回放报告把这类行单列出来。 */
  fabricatedCategory: boolean;
};

export type LegacyTierDecisionInput = {
  prompt: string;
  /** L2（分类器）判决 complexity；失败/未跑 = null。category 仅台账对账用。 */
  l2Complexity: string | null;
  /** 台账回放/运行期都由调用方把上一轮判决传进来（compare 模式只在需要时读）。 */
  inheritedClassification: { category: string; complexity: string } | null;
  inheritedTier: 'strong' | 'default' | null;
  /** 引擎（'engine'）与直接通道（'direct'）的 nullTierFallback 继承臂在 era 有一字之差。 */
  channel: 'engine' | 'direct' | 'cron';
};

/**
 * era 合并表达式的纯函数重抄。三个通道的差异全部显式化：
 *  - engine：nullTierFallback = 长任务形态 || (继承 strong && !轻交互)；
 *  - direct：nullTierFallback = 长任务形态 || 继承 strong（无轻交互否决）；
 *  - cron：无台账回放语境（resolveCronPromptTier 只看 L2 + 长任务形态）。
 * L1 命中（伪造类别 complex）会像 era 一样沿 wantsStrongTier 把整轮带成 strong。
 */
export function decideLegacyTurnTier(input: LegacyTierDecisionInput): LegacyTierDecision {
  const rule = legacyMatchClassificationRules({
    prompt: input.prompt,
    inheritedClassification: input.inheritedClassification,
    inheritedTier: input.inheritedTier,
  });
  const fabricatedCategory = rule?.category === 'inherited:strong';
  const wantsStrongTier =
    (rule !== null && rule.complexity === 'complex')
    || (input.l2Complexity === 'complex' || input.l2Complexity === 'reasoning');

  const noL2AndNoRule = input.l2Complexity === null && rule === null;
  const longTaskShapeHit = legacyIsLongTaskShaped(input.prompt);
  let nullTierFallback = false;
  if (noL2AndNoRule) {
    const inheritedStrong = input.inheritedTier === 'strong';
    if (input.channel === 'engine') {
      nullTierFallback = longTaskShapeHit || (inheritedStrong && !eraIsLightInteractionShaped(input.prompt));
    } else if (input.channel === 'direct') {
      nullTierFallback = longTaskShapeHit || inheritedStrong;
    } else {
      nullTierFallback = longTaskShapeHit;
    }
  }

  const strong = wantsStrongTier || nullTierFallback || longTaskShapeHit;
  // era via 三元（engine 侧）：wantsStrongTier→engine-route；null兜底→null-fallback；
  // 其余（词表单独命中）→long-task-shape。direct 侧在台账写 direct-route，但仅在
  // 升档时才有 trail；回放只对照 strong 行，此处按 engine 口径给值，调用方按通道折算。
  const via: Exclude<LegacyTierVia, 'direct-route'> = wantsStrongTier
    ? 'engine-route'
    : (noL2AndNoRule ? 'null-fallback' : 'long-task-shape');
  return {
    tier: strong ? 'strong' : 'default',
    via: strong ? via : via,
    ruleId: rule?.ruleId ?? null,
    fabricatedCategory,
  };
}

/** 台账回放时 direct 通道的 via 折算（era main.ts :13319-13320 的 if 链）。 */
export function legacyViaForChannel(
  via: Exclude<LegacyTierVia, 'direct-route'>,
  channel: LegacyTierDecisionInput['channel'],
): LegacyTierVia {
  if (channel === 'direct' && via === 'engine-route') return 'direct-route';
  return via;
}
