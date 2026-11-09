/**
 * B3：L3 严格高置信保护规则（终裁⑤=B，规则集版本 l3-strict-four-v1）。
 *
 * 取代 isLongTaskShaped 的宽词表（长度≥12 / 一个动词或一个名词 / 动词+名词共现）。
 * 旧词表在 L2 合法返回 simple/medium 时也能推翻判决，台账里 41% 的强档轮由此产生，
 * 且「已收到你编辑的文档」「输出我的 api key」这类轻交互也被误升。
 *
 * 契约：
 *  - 确定性纯函数：无 IO、无 LLM、0ms。
 *  - 只做「强档下限」保护，不改写 L2 的 category/complexity。
 *  - 每条规则要求**正向证据组合**（动作 + 对象 + 范围），并带**局部**否决：
 *    否定/疑问只否决它所修饰的那个动作，不否决整句里后半段的真实任务
 *    （「别解释，直接做一套 PPT」仍命中）。
 *  - 高 precision、允许 recall 损失：拿不准一律返回未命中，交给 L2。
 *  - category 不是门槛（L2 为 null 时也能触发），本模块不读它。
 *  - 证据码是稳定枚举串，不写用户原文。
 *
 * 输入先做 NFKC 归一（全角标点/字母 → 半角）并转小写，所以下面的正则只写半角标点。
 */

export const L3_POLICY_VERSION = 'l3-strict-four-v1' as const;

/** 固定优先序：仅决定「主因」展示顺序，不阻止收集其他命中的规则。 */
export const L3_RULE_IDS = [
  'heavy_ppt_deliverable',
  'multi_source_report',
  'multi_module_implementation',
  'critical_multi_step_operation',
] as const;

export type L3RuleId = (typeof L3_RULE_IDS)[number];

export type L3Evidence = {
  strong: boolean;
  /** 主因（按 L3_RULE_IDS 的优先序取第一个命中的规则）。 */
  ruleId: L3RuleId | null;
  matchedRuleIds: L3RuleId[];
  /** 稳定诊断码，不含用户原文。 */
  evidenceCodes: string[];
};

type RuleMatch = { codes: string[] } | null;

function normalizeTaskText(prompt: string): string {
  return (prompt ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

// 动作所在从句里、动作前面的那一小段（取最近的标点之后）。局部否决只看这一段。
function clausePrefixBefore(text: string, start: number): string {
  const head = text.slice(Math.max(0, start - 12), start);
  const parts = head.split(/[,.;!?]/);
  return parts[parts.length - 1] ?? '';
}

const NEGATION_TAIL_RE = /(不要|别|不用|无需|不需要|不必|勿|不想|先不|没必要)[再去帮给我要先]{0,3}$/;
const ASKING_RE = /(如何|怎么|怎样|教我|教教我|能不能教|什么是|为什么|how to|how do|what is)/;

/** 动作被「不要/别…」直接修饰，或所在从句是在问方法 → 该次命中无效。 */
function isNegatedOrAsked(text: string, start: number): boolean {
  const prefix = clausePrefixBefore(text, start);
  return NEGATION_TAIL_RE.test(prefix) || ASKING_RE.test(prefix);
}

// ── R1 heavy_ppt_deliverable ───────────────────────────────────────────
const PPT_PRODUCE_RE = new RegExp(
  '(做|制作|生成|创建|产出|导出|完成|设计|出个|出一|来个|来一|写个|写一|make|create|generate|build|produce|prepare)'
  + '[^.!?;\\n]{0,20}?'
  + '(pptx?|幻灯片|演示文稿|powerpoint|slide deck|slides|presentation)',
  'g',
);
// 动作与对象之间出现这些词 = 只要局部内容，不是整份演示。
const PPT_PARTIAL_MIDDLE_RE = /(一页|单页|1页|封面|标题|大纲|提纲|文案|某页|修改|调整|润色|美化|优化)/;
// 对象后面紧跟这些词 = 对象其实是「ppt 的某个局部」。
const PPT_PARTIAL_SUFFIX_RE = /^(文件)?(的)?(标题|大纲|提纲|封面|目录|配色|错字|模板|制作方法|教程|技巧|思路|文案|一页|单页|某一页|修改|调整|润色|美化|优化)/;

function matchHeavyPpt(text: string): RuleMatch {
  for (const m of text.matchAll(PPT_PRODUCE_RE)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const middle = m[0].slice(m[1].length, m[0].length - m[2].length);
    if (isNegatedOrAsked(text, start)) continue;
    if (PPT_PARTIAL_MIDDLE_RE.test(middle)) continue;
    if (PPT_PARTIAL_SUFFIX_RE.test(text.slice(end, end + 8))) continue;
    return { codes: ['ppt:produce-deck'] };
  }
  return null;
}

// ── R2 multi_source_report ─────────────────────────────────────────────
// 只认文本里明确的数量词 + 材料名（附件本体不进分类器，「这几份文件」不算多源）。
const MULTI_SOURCE_RE = /([两二三四五六七八九十]|[2-9]|[1-9]\d+)(份|篇|个|家|本|项|套|组)(不同)?[^.!?;\n]{0,6}?(财报|论文|报告|文献|文档|资料|文件|公告|数据库|数据源|来源|网站|研报|合同|材料|表格)/;
const SYNTHESIS_RE = /(对比|比较|对照|交叉|核实|核对|互证|差异|异同|共同点|综合分析|汇总分析|整合分析|横向)/;
const REPORT_DELIVERABLE_RE = /(写|撰写|生成|输出|形成|产出|出具|整理成|汇总成|编制|制作|完成)[^.!?;\n]{0,10}(报告|白皮书|综述|研报|简报)/;
const REPORT_SMALL_SCOPE_RE = /(一句话|一段话|几句话|简短|简单(总结|说明|汇总))/;

function matchMultiSourceReport(text: string): RuleMatch {
  if (REPORT_SMALL_SCOPE_RE.test(text)) return null;
  if (!MULTI_SOURCE_RE.test(text)) return null;
  if (!SYNTHESIS_RE.test(text)) return null;
  if (!REPORT_DELIVERABLE_RE.test(text)) return null;
  return { codes: ['report:multi-source', 'report:synthesis', 'report:deliverable'] };
}

// ── R3 multi_module_implementation ─────────────────────────────────────
const IMPLEMENT_TARGET_RE = new RegExp(
  '(开发|搭建|实现|编写|构建|创建|重构|做|写|生成|完成|build|develop|implement|create)'
  + '[^.!?;\\n]{0,24}?'
  + '(应用|系统|后端|网站|平台|服务|app\\b|小程序|项目|全栈|商城|程序)',
  'g',
);
const MODULE_FAMILIES: ReadonlyArray<readonly [string, RegExp]> = [
  ['frontend', /(前端|前后端|react|vue|小程序端)/],
  ['backend', /(后端|前后端|服务端|api|接口|fastapi|express|spring|django|flask)/],
  ['database', /(数据库|mysql|postgres|mongodb|sqlite|redis|持久化|数据存储)/],
  ['auth', /(登录|鉴权|认证|权限|注册|oauth|jwt)/],
  ['admin', /(管理后台|后台管理|管理端)/],
  ['deploy', /(部署|docker|上线)/],
  ['test', /(测试|单测|联调|e2e)/],
];
const IMPLEMENT_DIAGRAM_ONLY_RE = /(流程图|原型图|架构图|示意图|设计文档|不用写代码|不需要代码|无需代码|只要方案|只需要方案)/;

function matchMultiModuleImplementation(text: string): RuleMatch {
  if (IMPLEMENT_DIAGRAM_ONLY_RE.test(text)) return null;
  let hasIntent = false;
  for (const m of text.matchAll(IMPLEMENT_TARGET_RE)) {
    if (!isNegatedOrAsked(text, m.index ?? 0)) {
      hasIntent = true;
      break;
    }
  }
  if (!hasIntent) return null;
  const modules = MODULE_FAMILIES.filter(([, re]) => re.test(text)).length;
  if (modules < 2) return null;
  return { codes: ['impl:build-target', `impl:modules>=2`] };
}

// ── R4 critical_multi_step_operation ───────────────────────────────────
// 族 A：浏览器真实实操。「打开/点击」本身算第一步，再加至少一个**不同类**的后续
// 步骤（读取 / 截图 / 填写 / 保存 / 核对 / 视口 …）即可 —— 设计里「打开页面→读取
// title/H1」只读任务也算依赖链，不能因为只报几个字段就降成 simple。
const BROWSER_WORD_RE = /(浏览器|browser)/;
const BROWSER_URL_RE = /(https?:\/\/|localhost|127\.0\.0\.1)/;
const BROWSER_URL_SUPPORT_RE = /(截图|截屏|dom|h1|视口|viewport|screenshot)/;
const BROWSER_STEPS: ReadonlyArray<readonly [string, RegExp]> = [
  ['open', /(打开|访问|进入|重新访问|open|visit|navigate)/],
  ['click', /(点击|click)/],
  ['read', /(读取|读出|回读|获取|提取|抓取|记录|title|h1|dom|页面标题|主标题|最终 ?url|href|链接地址)/],
  ['shot', /(截图|截屏|screenshot)/],
  ['fill', /(填写|输入|提交)/],
  ['save', /(保存)/],
  ['verify', /(核对|验证|检查)/],
  ['viewport', /(视口|viewport)/],
];

function matchBrowserChain(text: string): RuleMatch {
  const hasWord = BROWSER_WORD_RE.test(text);
  const hasSupportedUrl = BROWSER_URL_RE.test(text) && BROWSER_URL_SUPPORT_RE.test(text);
  if (!hasWord && !hasSupportedUrl) return null;
  const hits: Array<{ key: string; index: number }> = [];
  for (const [key, re] of BROWSER_STEPS) {
    const m = re.exec(text);
    if (m) hits.push({ key, index: m.index });
  }
  // 必须真的「开始操作」：有 open 或 click 之一。
  const starter = hits.filter(h => h.key === 'open' || h.key === 'click');
  if (starter.length === 0 || hits.length < 2) return null;
  const earliest = Math.min(...starter.map(h => h.index));
  if (isNegatedOrAsked(text, earliest)) return null;
  return { codes: ['op:browser-chain'] };
}

// 族 B：检索 + 来源核验。检索动词（未被否定）+ 可追溯来源要求 + 多项信号。
// 「核验/核实/验证」只当动作词，不当多项信号 —— 单个事实的核验（查一家公司的联系
// 方式）不属于依赖链；多项信号必须来自逐条 / 多个 / 公告类材料 / 交叉求证。
const SEARCH_VERB_RE = /(搜索|检索|搜一下|查找|查询|查证|核查|核验|核实|调研)/g;
const TRACE_RE = /(可核验|可追溯|来源|出处|官方链接|原始公告|证据链|引用|真实性|是否属实)/;
const MULTI_SIGNAL_RE = /(逐条|多个|多家|多方|至少[两二三四五2-9]|[两二三四五2-9][个家份条篇]|交叉|求证|公告)/;
// 「不要继续检索证券公告」这类被否定的从句整段剔除后再判，免得否定从句里的词充当正向证据。
const NEGATED_CLAUSE_RE = /(不要|别|不用|无需|不必|禁止|不得)[^,.;!?\n]*/g;

function matchWebVerification(text: string): RuleMatch {
  const positive = text.replace(NEGATED_CLAUSE_RE, ' ');
  if (!TRACE_RE.test(positive) || !MULTI_SIGNAL_RE.test(positive)) return null;
  for (const m of positive.matchAll(SEARCH_VERB_RE)) {
    if (!isNegatedOrAsked(positive, m.index ?? 0)) return { codes: ['op:web-verify'] };
  }
  return null;
}

function matchCriticalOperation(text: string): RuleMatch {
  return matchBrowserChain(text) ?? matchWebVerification(text);
}

const MATCHERS: Record<L3RuleId, (text: string) => RuleMatch> = {
  heavy_ppt_deliverable: matchHeavyPpt,
  multi_source_report: matchMultiSourceReport,
  multi_module_implementation: matchMultiModuleImplementation,
  critical_multi_step_operation: matchCriticalOperation,
};

/**
 * 评估四条规则。`strong` 为 true 时调用方应把本轮档位申请提到 strong（只升不降，
 * 且不改写 L2 的原始判决）。`category` 仅为将来辅证预留，当前不参与判定。
 */
export function evaluateL3Evidence(input: {
  prompt: string;
  category?: string | null;
}): L3Evidence {
  const text = normalizeTaskText(input.prompt);
  const none: L3Evidence = { strong: false, ruleId: null, matchedRuleIds: [], evidenceCodes: [] };
  if (!text) return none;
  const matchedRuleIds: L3RuleId[] = [];
  const evidenceCodes: string[] = [];
  for (const ruleId of L3_RULE_IDS) {
    const hit = MATCHERS[ruleId](text);
    if (!hit) continue;
    matchedRuleIds.push(ruleId);
    evidenceCodes.push(...hit.codes);
  }
  if (matchedRuleIds.length === 0) return none;
  return { strong: true, ruleId: matchedRuleIds[0], matchedRuleIds, evidenceCodes };
}

/**
 * L3 策略灰度开关（不是恢复 S1 三腿开关）：
 *  - shadow（默认）：旧词表仍然生效，四规则只记 l3RuleId 供对照，不改变档位；
 *  - strict：四规则生效，旧宽词表退出 strong 判定；
 *  - off：纯 L2，L3 不申请 strong。
 *
 * 默认为什么是 shadow：strict 会让旧词表的强升路径（台账 113 轮强档里 46 轮）停产，
 * 而 B2 的 Prompt V3 还没替换，词表命中但四规则不命中的轮会回落 simple/medium 执行。
 * 在 V3 与 Gold 过关、重分布报告经确认之前先保持旧档位，新规则只记账。
 * 切到 strict：设置 COWORK_L3_MODE=strict。
 */
export const L3_MODES = ['strict', 'shadow', 'off'] as const;
export type L3Mode = (typeof L3_MODES)[number];
export const L3_MODE_ENV = 'COWORK_L3_MODE' as const;

export function resolveL3Mode(env: NodeJS.ProcessEnv = process.env): L3Mode {
  const raw = env[L3_MODE_ENV]?.trim().toLowerCase();
  return L3_MODES.find(mode => mode === raw) ?? 'shadow';
}

export type L3Decision = {
  /** 本轮 L3 是否申请 strong（三通道的 longTaskShapeHit 就取这个）。 */
  strong: boolean;
  /** 台账用：四规则的主因；shadow 下即使 strong 来自旧词表也照记新规则的命中。 */
  ruleId: L3RuleId | null;
  /** 台账用：四规则命中的稳定证据码（不含用户原文）；off 模式或未命中为空数组。 */
  evidenceCodes: string[];
  mode: L3Mode;
};

/** 三通道（Engine / Direct / Cron）共用的 L3 入口，B4 的 decideTurnTier 将直接消费它。 */
export function decideL3(
  prompt: string,
  options: { mode?: L3Mode; legacy: (prompt: string) => boolean },
): L3Decision {
  const mode = options.mode ?? resolveL3Mode();
  if (mode === 'off') return { strong: false, ruleId: null, evidenceCodes: [], mode };
  const evidence = evaluateL3Evidence({ prompt });
  if (mode === 'shadow') {
    return { strong: options.legacy(prompt), ruleId: evidence.ruleId, evidenceCodes: evidence.evidenceCodes, mode };
  }
  return { strong: evidence.strong, ruleId: evidence.ruleId, evidenceCodes: evidence.evidenceCodes, mode };
}
