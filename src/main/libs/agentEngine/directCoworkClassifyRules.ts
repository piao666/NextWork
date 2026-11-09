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
 * isShortAnaphoraShaped() (cheap regex) so the file read only happens for
 * anaphora-shaped prompts, never on the generic hot path.
 */
import type { DirectComplexity } from './directCoworkClassify';
import { VALID_COMPLEXITIES } from './directCoworkClassifyContract';

export type ClassificationRuleId = 'greeting' | 'short-anaphora' | 'short-anaphora-tier' | 'skill-forced';

export type ClassificationRuleHit = {
  ruleId: ClassificationRuleId;
  /** 合法的 category/complexity；null = 规则只带档位下限、没有可继承的合法分类
   * （B1：不再伪造 'inherited:strong' 这种不在十类里的 category）。 */
  classification: { category: string; complexity: DirectComplexity } | null;
  /** B1：继承的是强档下限，不改写 L2 的 complexity。消费端与分类结论取并集。 */
  tierFloor: 'strong' | null;
  /** true when the values came from the ledger record (anaphora), false
   * when self-evident (greeting). */
  inherited: boolean;
  /** B5 补口（台账三字段方案缺陷 3）：继承的分类来自最近一轮（latest-turn）还是
   *  更早的某轮（previous-valid-classification）——值由调用方从台账判定结果透传。
   *  非 anaphora 命中（greeting / 无继承的 short-anaphora-tier）恒 null。
   *  台账字段 l1HistorySource 从这里带出。 */
  historySource: 'latest-turn' | 'previous-valid-classification' | null;
};

const COMPLEXITIES: readonly DirectComplexity[] = VALID_COMPLEXITIES;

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

// ── 2026-11-04 霍佳彤裁决（已被终裁⑤=B 取代）──────────────────────────
// 旧方向「把 long-task 判据并入分类器 prompt、删除本地硬规则」已被用户终裁取代：
// L3 方向定为 B —— L2 分类器主判 + 四条严格高置信保护规则，不再整体移入 prompt。
// 原注释「方案落地前本规则一字不动」随之作废；改法见《意图路由修复说明》B3。
// 仍然成立的事实（读台账时别误判）：现行本地词表与分类判决**取并集**（0928
// 补丁，见 openclawRuntimeAdapter longTaskShapeHit 处注释），LLM 判 simple/
// medium 时词表命中即推翻 —— 113 个强档轮里 46 轮（41%）由此产生，这正是
// B3 要收窄词表的依据。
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

const MAX_LIGHT_INTERACTION_CHARS = 20;

// 疑问形态：问号，或常见疑问词。刻意不含「呢」以外的语气词之外的东西 —— 判据
// 越宽，误否决继承的面越大。
const LIGHT_QUESTION_RE = /[?？]|吗|呢|多少|几|什么|怎么|如何|为什么|哪个|哪一|是不是|有没有/;

/**
 * 轻量交互形态（2026-10-03）：一句短问，既无任务动词也无交付物名词。
 *
 * 用途只有一个 —— **否决「分类器失败时继承上一轮 strong 档位」那一臂**
 * （见 openclawRuntimeAdapter 的 nullTierFallback 表达式）。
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
 * B1：继承 strong 下限的新鲜度上限。台账实测相邻两轮间隔 P75≈16 分钟、P90≈115
 * 分钟（本机 15 对样本，偏小），用户常在长任务中途离开再回来续做，所以不取 30 分钟；
 * 超过 60 分钟再发「继续」，更可能是新话题。样本小，灰度期按真实间隔再调。
 */
export const INHERITED_TIER_MAX_AGE_MS = 60 * 60 * 1000;

/**
 * B1：是否保留前一轮的 strong 下限。两道门，任一不过就不继承（分类仍照常继承）：
 *  ① 最新台账行已过时（> INHERITED_TIER_MAX_AGE_MS）；
 *  ② 前一轮的「当前请求」本身是轻交互 —— 「今天星期几」之后再说「继续」，
 *     继承的不会是那条重活。
 * 缺少时间戳 / 前轮原文 / nowMs 时对应的门不生效，保持旧行为。
 */
export function resolveInheritedTierFloor(input: {
  inheritedTier?: 'strong' | 'default' | null;
  latestTs?: string | null;
  latestPrompt?: string | null;
  nowMs?: number;
}): 'strong' | null {
  if (input.inheritedTier !== 'strong') return null;
  if (input.latestTs && typeof input.nowMs === 'number') {
    const age = input.nowMs - Date.parse(input.latestTs);
    if (Number.isFinite(age) && age > INHERITED_TIER_MAX_AGE_MS) return null;
  }
  if (input.latestPrompt && isLightInteractionShaped(input.latestPrompt)) return null;
  return 'strong';
}

/**
 * Evaluate the rule layer. Returns null on any miss — the caller then runs
 * the model classifier as before. Anaphora hits require a valid
 * inheritedClassification (from the session's latest ledger record); without
 * one the tier fallback applies (inheritedTier === 'strong', 2026-09-16),
 * and without either there is nothing to inherit, so the model keeps the
 * case.
 */
export function matchClassificationRules(input: {
  prompt: string;
  inheritedClassification: { category: string; complexity: string } | null;
  /** Latest ledger row's effective tier, null-fallback upgrades included
   * (2026-09-16): an anaphora turn on a session whose last turn ran strong
   * continues strong — the previous classify timing out must not demote the
   * long task the user is explicitly continuing (0916 live incident:
   * nullFallback→strong, then「继续」inherited nothing and reran flash). */
  inheritedTier?: 'strong' | 'default' | null;
  /** B1：最新台账行的时间戳（ISO）与「当前请求」原文，加 `nowMs` 一起用来判断
   * 「继承的 strong 下限是否仍然新鲜」。三者都缺省 = 不做新鲜度判断（旧调用行为不变）。 */
  latestTs?: string | null;
  latestPrompt?: string | null;
  nowMs?: number;
  /** B5 补口（台账三字段方案缺陷 3）：inheritedClassification 的台账来源
   *  （latest-turn / previous-valid-classification），anaphora 命中时透传进
   *  ClassificationRuleHit.historySource → 台账 l1HistorySource。缺省透传 null。 */
  inheritedClassificationSource?: 'latest-turn' | 'previous-valid-classification' | null;
}): ClassificationRuleHit | null {
  const text = input.prompt?.trim() ?? '';
  if (!text) return null;

  if (isGreeting(text)) {
    return {
      ruleId: 'greeting',
      classification: { category: 'chitchat', complexity: 'simple' },
      tierFloor: null,
      inherited: false,
      historySource: null,
    };
  }

  if (isShortAnaphoraShaped(text)) {
    // B1：档位下限与分类分开带。上一轮 L2 判 simple 却被 L3 强升时，「继续」
    // 要保住 strong（tierFloor），同时保留真实的 category/simple 给维度统计，
    // 不能把 complexity 改写成 complex。
    const tierFloor = resolveInheritedTierFloor(input);
    const inherited = input.inheritedClassification;
    if (inherited) {
      const complexity = COMPLEXITIES.find(c => c === inherited.complexity);
      if (complexity && typeof inherited.category === 'string' && inherited.category) {
        return {
          ruleId: 'short-anaphora',
          classification: { category: inherited.category, complexity },
          tierFloor,
          inherited: true,
          historySource: input.inheritedClassificationSource ?? null,
        };
      }
    }
    // Tier-only inheritance: no valid classification to carry, but the
    // session's latest turn ran strong. 只带档位下限，classification 为 null
    // （不是 L2 失败，消费端不得记 nullReason）；ruleId 保留来源。
    if (tierFloor) {
      return { ruleId: 'short-anaphora-tier', classification: null, tierFloor, inherited: true, historySource: null };
    }
  }

  return null;
}
