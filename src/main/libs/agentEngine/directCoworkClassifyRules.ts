/**
 * Step 4 rule layer (0913 review decision ⑤): deterministic classifications
 * intercept BEFORE the model classifier fires. The model stays the only
 * judge for the long tail; rules only take messages whose class is
 * self-evident or recoverable from the routing ledger:
 *
 *  - greeting  → chitchat/simple (self-evident; also skips the whole model
 *    call — the most common trivial message stops paying the 2s+ classify
 *    latency and the timeout-null lottery)
 *  - short-anaphora (「继续/那这个呢/改成这个呢」) → inherit the session's
 *    latest ledger classification. This is the manual's checklist-10 weak
 *    spot (the model over-deliberates anaphora and lands on the timeout
 *    tail, §二#7) and the pin-loss case after app restart: in-memory pin is
 *    gone, but the ledger still holds this session's earlier verdict.
 *    2026-09-16 tier fallback: when no non-null classification exists but
 *    the latest row ran strong (null-fallback upgrade), the anaphora
 *    continues strong — a「继续」must not rerun a long task on flash.
 *
 *  2026-09-16 algorithm-team alignment rule ① (skill/plugin/digital-
 *  employee involvement is ALWAYS complex) originally lived at the engine-
 *  adapter call site as ruleId 'skill-forced'. 2026-09-17 leader decision
 *  retired it: the session's skills/agent context now rides the classifier
 *  prompt as an environment hint (buildSkillContextHint) and the classifier
 *  judges the current request. The 'skill-forced' ruleId stays in the union
 *  only so historical ledger rows keep deserializing.
 *
 * Precision over recall: a rule hit bypasses the timeout/null safety net,
 * so patterns are anchored full-matches with hard length gates. Anything
 * not obviously in-scope falls through to the model. The "known-pit
 * playbook" rules (值班护士 proposal) extend here later — each entry needs
 * real incident data from the ledger first, none invented.
 *
 * Pure module: no fs, no ledger access. Callers gate the ledger read on
 * isExplicitContinuationShaped() (cheap regex, 2026-11-05 B1 起是比旧
 * isShortAnaphoraShaped 更宽的承接白名单) so the file read only happens
 * for continuation-shaped prompts, never on the generic hot path.
 */
import type { DirectComplexity } from './directCoworkClassify';

export type L1RuleId =
  | 'greeting'
  | 'short-anaphora'
  | 'short-anaphora-tier'
  | 'explicit-continuation'
  | 'explicit-continuation-tier'
  // 历史值（2026-09-17 退役）：只为旧台账行反序列化保留，不再产生新行。
  | 'skill-forced';

/**
 * B1 决策结构（v3 §4.2，2026-11-05 P0-B）：L1 层输出「分类 + 档位下限」两件事，
 * 不再像旧 ClassificationRuleHit 那样只有一个伪造的分类。
 *
 * 关键语义（v3 §4.2 规则优先级）：
 *  - greeting：chitchat/simple，tierFloor=null，绝不因之前 strong 升档；
 *  - 明确承接：继承**可核验的档位下限**（台账最新行的有效档位，含 null-fallback
 *    与长任务硬规则升档 —— 0916 的修复载体），同时保留合法的继承分类作维度
 *    上下文（若有）；
 *  - 分类与下限**分离**：前轮 L2 判 simple 但实际档位 strong 的，「继续」拿到
 *    {classification: simple, tierFloor: 'strong'} —— 旧实现只回 simple，
 *    继续轮掉回 flash（B1 §4.1 点名的逻辑漏洞）；
 *  - tier-only 继承（无可继承分类但最新行 strong）：{classification: null,
 *    tierFloor: 'strong'}。旧实现伪造 category='inherited:strong'/complex
 *    —— 那不是十类之一，污染维度统计（它落到 CATEGORY_DIMENSION 的 general
 *    兜底），B2 白名单定案后与「键外 category 判 null」的口径也直接矛盾。
 */
export type L1Decision = {
  ruleId: L1RuleId;
  /** 继承来的合法分类（维度上下文）；tier-only 继承时为 null。 */
  classification: { category: string; complexity: DirectComplexity } | null;
  /** 继承的档位下限：'strong' = 本轮至少强档；null = 无下限。 */
  tierFloor: 'strong' | null;
  /** true = 值来自台账记录（承接族），false = 自明（greeting）。 */
  inherited: boolean;
};

const COMPLEXITIES: readonly DirectComplexity[] = ['simple', 'medium', 'complex', 'reasoning'];

const MAX_ANAPHORA_CHARS = 16;
const MAX_GREETING_CHARS = 12;

// Trailing punctuation tolerated on both rule families.
const TAIL = '[\\s。.，,！!？?~～]*';
// Greetings also tolerate sentence-final particles (谢谢啦/你好呀/在吗哈).
const GREETING_TAIL = '[\\s。.，,！!？?~～啦呀哟呗哈嗯哦]*';

const GREETING_RE = new RegExp(
  '^(你好|您好|hi|hello|嗨|哈喽|在吗|在么|谢谢|多谢|辛苦了|收到|好的|好滴|嗯+|哦+|ok|okay)'
  + GREETING_TAIL
  + '$',
  'i',
);

// "继续" family: explicit continuation commands with nothing else attached.
const ANAPHORA_CONTINUE_RE = new RegExp(
  '^(继续|接着(说|来|讲|写|做|跑)?|再来(一次|一遍)|再(问|说|跑|试|发|看)一(次|遍)|go on|go ahead)'
  + TAIL
  + '$',
  'i',
);

// "那这个呢" family: a pointing word (+ optional noun) turned into a
// question — references history, no standalone substance.
const ANAPHORA_POINTING_RE = new RegExp(
  '^那?(这个|那个|这|那|它|上面(的)?|刚才(的)?|之前(的)?|前(面|一个)?)'
  + '(方案|问题|思路|做法|代码|bug|报错|需求|文件|答案|结果)?'
  + '(呢|怎么样|如何|咋样|对吗|行吗|可以吗)?'
  + TAIL
  + '$',
);

// "改成这个" family: re-do/swap commands referencing the current subject.
const ANAPHORA_CHANGE_RE = new RegExp(
  '^(改成|换成|换|改|修|删)这?个?(呢|吧|试试|看)?' + TAIL + '$',
);

// ── 2026-11-04 霍佳彤裁决（先记录，不动码）────────────────────────────────
// 「41% 被 L3 词表推翻」的处理方向定案为：把这套 long-task 判据**改为提示词
// 并入意图识别（分类器 prompt）**，而不是留在本地兜底——保底命中 41% 已经不是
// 保底，是并行第二判官（意见原文：「保底命中 41% 不正常，这都不是保底了，成了
// 另一个路径」）。具体改法由高静、梦飞再出方案，方案落地前本规则**一字不动**。
// ── 2026-11-05 P0-B 状态更新（B1/B4 落地，B3 仍未裁决）────────────────────
// 上面的「一字不动」针对 isLongTaskShaped 判定本体 —— 它至今未动，仍作为
// decideTurnTier 的 L3 输入（过渡口径，见 turnTierDecision.ts 文件头）。
// B1（L1 继承改 tierFloor）/B4（三通道合并表）已按 v3 §四/§七落地，但那不
// 等于 B3 终裁：「四条本地高置信规则 vs 判据全并入 prompt」仍待霍佳彤拍板
// （冲突清单 C1），拍板前别把本段注释当成已执行的裁决。
// 现状语义（改动前口径，读台账时别误判）：本地词表与分类判决**取并集**（0928
// 补丁，见 openclawRuntimeAdapter longTaskShapeHit 处注释），LLM 判 simple/
// medium 时词表命中即推翻 —— 113 个强档轮里 46 轮（41%）由此产生。
// ────────────────────────────────────────────────────────────────────
// Long-task shape gate for the null fallback (0913 §九): when the classifier
// returns null (timeout — an absence, not a verdict), a message that LOOKS
// like a long deliverable task takes the conservative strong tier for the
// turn. Four PPT sessions (§八) all classified null and ran flash — one died
// at 58 steps; long-null-flash is the worst combination in the system.
// Same precision-over-recall contract as the rule layer: a false upgrade
// costs latency/money, a missed one reruns the flash-tier failure mode.
// Gate = (length≥12 AND (task verb | deliverable noun)) OR (task verb AND
// deliverable noun). The second arm (2026-09-16 live incident
// 「帮我生成一个ppt文件」= 11 chars) keeps explicit short commands inside:
// null+flash on a real task is the §八 failure mode, and a verb+noun pair
// ("生成…文件"/"制作ppt") is an explicit command shape — bare questions that
// merely mention a topic ("这个ppt不错") carry a noun without a task verb and
// still miss.
const MIN_LONG_TASK_CHARS = 12;
const LONG_TASK_VERBS = [
  '生成', '制作', '创建', '编写', '撰写', '翻译', '总结', '分析',
  '重构', '设计', '绘制', '开发', '搭建', '整理', '排版', '规划', '导出',
  // 2026-09-21 live miss: 「给我产出一个pdf文件」 (11 chars) classified null
  // and then missed this gate — "产出" was absent (only "导出" was listed) and
  // the length arm needs 12 chars, so the turn ran flash while the sibling ppt
  // turn in the SAME session upgraded to strong. The make-a-thing family below
  // is the same short explicit-command shape; the noun arm still gates them, so
  // a bare mention ("产出的数据不错") stays out.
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

/** True when a null classify verdict should conservatively take the strong
 * tier (long deliverable task shape). Never a pin — the next successful
 * classification overrides it. */
export function isLongTaskShaped(prompt: string): boolean {
  const text = prompt?.trim() ?? '';
  if (!text) return false;
  const hitVerb = LONG_TASK_VERB_RE.test(text);
  const hitNoun = LONG_TASK_NOUN_RE.test(text);
  if (text.length >= MIN_LONG_TASK_CHARS) return hitVerb || hitNoun;
  return hitVerb && hitNoun;
}

/** Cheap pre-gate for the ledger read: only anaphora-shaped prompts pay
 * the file lookup. Exposed for callers; matchClassificationRules re-checks. */
export function isShortAnaphoraShaped(prompt: string): boolean {
  const text = prompt.trim();
  if (!text || text.length > MAX_ANAPHORA_CHARS) return false;
  return ANAPHORA_CONTINUE_RE.test(text) || ANAPHORA_POINTING_RE.test(text) || ANAPHORA_CHANGE_RE.test(text);
}

// ── B1 明确承接白名单（v3 §4.2，2026-11-05 P0-B）─────────────────────────
// 为什么比 isShortAnaphoraShaped 宽：B1 拆掉「分类器失败 × 无条件继承最新
// strong」那条臂（0923 修复的旧形态）之后，自然延续说法必须由白名单接住，
// 否则 0923 事故（生图会话第一轮 strong、第二轮「按刚才的方式再来一张」
// 掉 flash，相邻两轮档位跳变）复发。事故原句不在旧指代族里 —— 这族就是为
// 接住它和 v3 §4.2 的示例句（「照刚才的方法再来一份」「接着上面的任务」
// 「继续完成上一份报告」「把上一份再补齐引用」）而存在。
// 契约同旧族：锚定全匹配 + 长度门（≤20 字）。带实质新要求的句子必须不命中
// ——「继续之前先说明你的思路」（继续后接的不是任务动词）、「请继续按照
// 刚才的架构推导，并给出反例」（锚定 + 复句不闭合）、「帮我继续重构这段
// 代码」（请求框架开头，内容自带实质）都要交分类器判，不是免检继承。
const MAX_EXPLICIT_CONTINUATION_CHARS = 20;

// 裸承接：旧短指代族的超集（「再来一张/一份」这类无量词延续 + 「继续完成」
// 短动词组合）。
const CONTINUATION_BARE_RE = new RegExp(
  '^(继续(完成|做完|写完|跑完|接着)?'
  + '|接着(说|来|讲|写|做|跑|干)?'
  + '|再来(一次|一遍|一张|一份|一个|一轮|几[张份个轮])?'
  + '|再(问|说|跑|试|发|看|写|做|生成|出)一(次|遍|张|份|个)'
  + '|go on|go ahead)'
  + TAIL
  + '$',
  'i',
);

// 回指承接：「照刚才的方法再来一份」「按刚才的方式再来一张」（0923 原句族）。
const CONTINUATION_REFERENCE_RE = new RegExp(
  '^[按照]?刚才(的)?(方式|方法|做法|思路|模板|格式|样式)?'
  + '再来?(一|几)?(次|遍|张|份|个|轮)?'
  + TAIL
  + '$',
);

// 接续上文任务：「继续完成上一份报告」（继续 + ≤4 字动词 + 回指对象）。
const CONTINUATION_CARRYON_RE = new RegExp(
  '^继续.{0,4}(上一份|上一版|上一张|上一条|刚才(的|那)?|上面(的|这)?|剩下的?|剩余的)',
);

// 接续上文任务（动词框架）：「接着上面的任务」。
const CONTINUATION_CARRYON_TASK_RE = new RegExp(
  '^接着(上面|刚才|上一个|之前)?的?(任务|报告|文档|内容|进度|活儿?|工作|事)'
  + TAIL
  + '$',
);

// 补齐指令：「把上一份再补齐引用」（v3 §4.2 示例）。
const CONTINUATION_AMEND_RE = new RegExp(
  '^把(上一份|上一版|上一张|上一条|刚才(那)?份|上面这份)(再)?'
  + '(补齐|补全|完善|修改|改好|检查|核对|过一遍)',
);

/**
 * B1 明确承接形态（v3 §4.2）：比 isShortAnaphoraShaped 更宽的承接白名单。
 * 只用于一件事 —— 判定「这句话是否在承接上一轮任务」，从而允许 L1 从台账
 * 带入档位下限（tierFloor）。非承接句（新话题、带新要求的复句）一律 false，
 * 交 L2/L3 独立判断 —— 「非明确承接」即使前轮 strong 也不继承（v3 §4.2）。
 *
 * 精度优先：误命中 = 免检继承了上一轮 strong（重活变贵、轻问变贵）；漏命中 =
 * 分类器正常时自己会判对，只有「分类器也失败」那一轮才掉基线（与旧实现
 * 豁免句式白名单前的风险同构，不是新风险）。
 */
export function isExplicitContinuationShaped(prompt: string): boolean {
  const text = prompt?.trim() ?? '';
  if (!text || text.length > MAX_EXPLICIT_CONTINUATION_CHARS) return false;
  return isShortAnaphoraShaped(text)
    || CONTINUATION_BARE_RE.test(text)
    || CONTINUATION_REFERENCE_RE.test(text)
    || CONTINUATION_CARRYON_RE.test(text)
    || CONTINUATION_CARRYON_TASK_RE.test(text)
    || CONTINUATION_AMEND_RE.test(text);
}

const MAX_LIGHT_INTERACTION_CHARS = 20;

// 疑问形态：问号，或常见疑问词。刻意不含「呢」以外的语气词之外的东西 —— 判据
// 越宽，误否决继承的面越大。
const LIGHT_QUESTION_RE = /[?？]|吗|呢|多少|几|什么|怎么|如何|为什么|哪个|哪一|是不是|有没有/;

/**
 * 轻量交互形态（2026-10-03）：一句短问，既无任务动词也无交付物名词。
 *
 * 原用途 —— **否决「分类器失败时继承上一轮 strong 档位」那一臂**（见
 * openclawRuntimeAdapter 旧 nullTierFallback 表达式）。
 *
 * 2026-11-05 B1 起该臂已整体拆除（分类器失败 × 非明确承接 → 不继承，结构性
 * 解决同一报障），本函数在 Engine/Direct 的调用点随之消失 —— 但**函数与测试
 * 保留**：v3 §6.4#6 明令「独立保留轻交互保护，不可误删其依赖」，B3 裁决若
 * 恢复任何继承/L3 设计，它仍是交叉防护的现成判据。
 *
 * 用户 2026-10-03 报障形态：同一会话跑完复杂任务后顺手问「今天礼拜几？」，
 * 分类器超时 → `nullInheritedTier = 'strong'` → 用强档模型答一句话。
 * ⚠️ 这**不是**升档残留 —— 升档每轮从基线重算、从不写回会话
 * （openclawRuntimeAdapter:7091-7111，0914 评审#4「mixed sessions must flip
 * tiers per message」）。是**继承跨话题传播**：2026-09-23 为修「生图相邻两轮
 * 档位跳变」引入的继承，注释只堵了「话题真切换时分类器成功即覆盖」，
 * 漏了「话题切换 × 分类器失败」这个交叉。
 *
 * 与 isLongTaskShaped 对称：那个是「长得像重活 → 保守升」，这个是
 * 「长得像轻问 → 保守不继承」。两者都是本地确定性判定，0ms、不依赖模型。
 *
 * 判据（四道，全过才 true）：
 *   ① 非空且 ≤ MAX_LIGHT_INTERACTION_CHARS；
 *   ② **不是短指代** —— 「继续 / 那这个呢」引用的是上一轮的真实任务，判成
 *      轻交互会让它掉回 flash，正好复发 0916 事故。调用方本就有
 *      `tierClassifyRuleHit` 短路（指代命中规则层后该分支整个为 false），
 *      这里是防御性冗余；
 *   ③ **无交付物名词** —— 「这份报告怎么样才能做好？」是任务不是寒暄；
 *   ④ 有疑问形态（问号 / 疑问词）或本身就是寒暄。
 *
 * Precision over recall（同规则层契约）：误判只让某个重活在**分类器失败时**
 * 降回基线一轮，分类器正常时照常覆盖；漏判就是维持现状。
 */
export function isLightInteractionShaped(prompt: string): boolean {
  const text = prompt?.trim() ?? '';
  if (!text || text.length > MAX_LIGHT_INTERACTION_CHARS) return false;
  if (isShortAnaphoraShaped(text)) return false;
  if (LONG_TASK_NOUN_RE.test(text)) return false;
  return LIGHT_QUESTION_RE.test(text) || isGreeting(text);
}

function isGreeting(prompt: string): boolean {
  const text = prompt.trim();
  return text.length <= MAX_GREETING_CHARS && GREETING_RE.test(text);
}

/**
 * Evaluate the rule layer. Returns null on any miss — the caller then runs
 * the model classifier as before. Continuation hits (旧 short-anaphora 族 +
 * B1 宽承接族) produce an L1Decision: the ledger's latest **valid
 * classification** (when one exists) rides along as dimension context, and
 * the session's latest **effective tier** (null-fallback / hard-rule
 * upgrades included, 2026-09-16 的 0916 修复语义) becomes the tierFloor.
 * Without either there is nothing to inherit, so the model keeps the case.
 *
 * B1（v3 §4.2，2026-11-05）与旧口径的三处行为差（测试已锁）：
 *  1. 分类为 null 的 tier-only 继承不再伪造 'inherited:strong'/complex ——
 *     输出 {classification: null, tierFloor: 'strong'}，档位由 tierFloor 表达；
 *  2. 继承到 simple/medium 分类但最新行实际 strong 时（前轮被 L3/兜底升档），
 *     tierFloor='strong' 跟上 —— 旧实现只回 simple，「继续」掉回 flash；
 *  3. 台账 tier 非 strong（default/null）时，宽承接族也只继承分类不带下限。
 */
export function matchClassificationRules(input: {
  prompt: string;
  inheritedClassification: { category: string; complexity: string } | null;
  /** Latest ledger row's effective tier, null-fallback upgrades included
   * (2026-09-16): an explicit continuation on a session whose last turn ran
   * strong continues strong — the previous classify timing out must not
   * demote the long task the user is explicitly continuing (0916 live
   * incident: nullFallback→strong, then「继续」inherited nothing and reran
   * flash). B1 起该语义由 tierFloor 承载，且只对**明确承接形态**生效。 */
  inheritedTier?: 'strong' | 'default' | null;
}): L1Decision | null {
  const text = input.prompt?.trim() ?? '';
  if (!text) return null;

  if (isGreeting(text)) {
    return {
      ruleId: 'greeting',
      classification: { category: 'chitchat', complexity: 'simple' },
      tierFloor: null,
      inherited: false,
    };
  }

  const narrow = isShortAnaphoraShaped(text);
  if (!narrow && !isExplicitContinuationShaped(text)) return null;

  const inherited = input.inheritedClassification;
  if (inherited) {
    const complexity = COMPLEXITIES.find(c => c === inherited.complexity);
    if (complexity && typeof inherited.category === 'string' && inherited.category) {
      return {
        ruleId: narrow ? 'short-anaphora' : 'explicit-continuation',
        classification: { category: inherited.category, complexity },
        // 档位下限独立于继承分类：上一行台账的**有效档位**是 strong 就带下限
        //（哪怕继承到的分类是 simple —— 那正是前轮被硬规则升档的痕迹）。
        tierFloor: input.inheritedTier === 'strong' ? 'strong' : null,
        inherited: true,
      };
    }
  }
  // Tier-only inheritance: no non-null classification to carry, but the
  // session's latest turn ran strong. B1 起分类留 null（不再伪造假 category），
  // 档位由 tierFloor 表达；ruleId 保留历史命名以便台账统计连续。
  if (input.inheritedTier === 'strong') {
    return {
      ruleId: narrow ? 'short-anaphora-tier' : 'explicit-continuation-tier',
      classification: null,
      tierFloor: 'strong',
      inherited: true,
    };
  }

  return null;
}
