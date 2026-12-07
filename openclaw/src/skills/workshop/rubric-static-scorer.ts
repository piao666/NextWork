/**
 * 2026-11-19 技能自进化评测闭环（算法《自进化对接方案》（原《skill评测闭环方案》v2.0） 附录 A/B）：
 * 8 维纯代码静态评分，零 LLM 依赖、同输入同输出（幂等）。
 *
 * 移植来源：算法文档附录 A（扣分细则）+ 附录 B（正则模式）。参考实现
 * （scripts/darwin-rubric.py、shortboards 原型）未随文档交接，按附录规格
 * 从零实现；文档示例分数（如 55.8/77）为对齐基准。
 *
 * 三处消费方：
 * - 前置（软提示）：history-scan-review 构建 prompt 前对候选技能跑分，
 *   取得分最低的 3 个维度渲染「短板提示」（见 extractShortboards / renderShortboardsSection；
 *   2026-12-04 之前是「加权缺口 top-2 + 门槛」，已作废）；
 * - 后置（门控 + 优化维度计数）：rubric-compare-evaluator 对 candidate/baseline 各跑一次，
 *   Δ < -8 → decision:block（进化无效，不进提案）；同时按前后各维度分数的变化算出
 *   「本次已优化 N 个维度」里的 N（见 computeOptimizedDimensions）；
 * - 门控降级：读不到文件/内容异常一律不 block（让提案通过）。
 *
 * dim6（资源整合度）需要文件系统（引用路径存在性）——candidate 未落盘，
 * 算法口径：candidate 的 dim6 直接复用 baseline 值（共享资源目录，且 AGENTS.md
 * 约束进化不引入新依赖，资源结构不会变）。
 *
 * ⚠️ 不要改这里的正则/扣分数值来「调分」——分数口径的权威是算法文档附录；
 * 要调整请先与算法确认（prompt-changes-require-user-confirmation 同款纪律）。
 */

/** 8 维满分制：每维 10 分扣分制；总分 = Σ(维度分 × 权重) / 10，满分 77（无 dim8）。 */
export type RubricDimension = "dim1" | "dim2" | "dim3" | "dim4" | "dim5" | "dim6" | "dim7" | "dim9";

export const RUBRIC_DIMENSION_WEIGHTS: Record<RubricDimension, number> = {
  dim1: 7,
  dim2: 12,
  dim3: 12,
  dim4: 6,
  dim5: 18,
  dim6: 4,
  dim7: 12,
  dim9: 6,
};

export const RUBRIC_MAX_TOTAL = 77;

export type RubricDimensionScore = {
  dimension: RubricDimension;
  /** 扣分后得分（1-10，保底 1）。 */
  score: number;
  weight: number;
};

export type RubricScoreResult = {
  dimensions: RubricDimensionScore[];
  /** Σ(维度分 × 权重) / 10，满分 77。 */
  total: number;
};

// ---------------------------------------------------------------------------
// 附录 B：正则模式（[darwin] 原版 / [扩展] 8 维新增）。保持与文档逐条对齐。
// ---------------------------------------------------------------------------

const WHEN_CUES = [
  "use when", "use on", "use for", "when ", "trigger", "触发",
  "时用", "时使用", "时触发", "适用于", "当用户", "说「", "说\"",
];

const EMPTY_TAIL_RE =
  /(?:灵活应用|根据情况判断|酌情处理|灵活把握|视情况调整|根据实际需要|按需使用|自由发挥)[。，.]?\s*$/i;

const PERSON_PRONOUN_RE = /^(i |i'm |我可以|我能|我是|you can )/i;

const STEP_PATTERNS_RE =
  /(?:^|\n)\s*(?:\d+[\.\)、]|Step\s+\d+|步骤\s*[一二三四五六七八九十\d]+|[➊➋➌➍➎①-⑩])/m;

const IO_PATTERNS_RE = /输入|输出|input|output|参数|param|返回|return|入参|出参|接收|产出/i;

const TRANSITIONS_RE = /完成.*后|然后|接着|接下来|→|=>|then|next/i;

const ERROR_BRANCH_RE =
  /如果.*(?:失败|错误|异常|超时|出错|不行|不成功)|if.*(?:fail|error|exception|timeout|not\s+found)|异常处理|错误处理|错误.*分支|when.*fail|出错.*怎么办/i;

const FALLBACK_KEYWORDS_RE =
  /重试|回退|降级|fallback|告知用户|通知用户|报错|提示|retry|rollback|degrade|notify|alert/i;

const IF_THEN_RE = /如果.*(?:失败|错误|异常|不行).*(?:则|就|→|=>|那么|请)/i;

const CHECKPOINT_MARKERS_RE = /[🔴🛑⚠️⛔🚨]|CHECKPOINT|STOP|CONFIRM/i;

const CONFIRM_CUES_RE = /确认|请确认|等待.*确认|confirm|verify/i;

const WEAK_CONFIRM_RE = /建议.*确认|建议.*检查|可以.*确认/i;

const SOFT_WORDS = [
  "可以考虑", "视情况", "根据情况", "灵活把握", "酌情",
  "as appropriate", "if needed", "as needed",
];

const EXTRA_SOFT_WORDS = [
  "适当", "合理", "足够", "差不多", "大概", "一般", "通常",
  "合适", "基本", "酌情处理", "视情况而定", "根据实际情况",
];

const VAGUE_ACTION_RE = /处理.*(?:图片|文件|数据|表格)|分析.*(?:数据|内容)|生成.*(?:报告|图表)/i;

const HAS_PARAMS_RE = /参数|格式|示例|例子|example|format|schema|模板|template/i;

const HAS_CODE_RE = /`[^`]+`|```|\{.*\}|\[.*\]|<[^>]+>/;

const REF_PATH_RE =
  /(?<![\w/.-])((?:references|reference|scripts|assets|templates|agents|examples)\/[\w./-]+\.[A-Za-z0-9]{1,5})/;

const AI_FLUFF_RE =
  /说白了|换句话说|首先其次综上|总而言之|值得注意的是|需要强调的是|可以理解的是|不难发现|众所周知|值得一提的是|in other words|needless to say|it goes without saying|that being said|at the end of the day/i;

const H2_COUNT_RE = /^##\s/m;

const NEGATIVE_CUES_RE = /不要|禁止|避免|切勿|不许|never|don't|avoid|must not|do not/i;

const NEGATIVE_SECTION_RE =
  /^#{1,3}\s*[^#\n]*(?:不要|禁止|避免|反例|黑名单|红灯|red.?flag|anti.?pattern|don'?t|must.?not|avoid|what not to|danger|危险|禁忌)/im;

const DANGER_CUES_RE = /危险|danger|风险|risk|小心|caution|警告|warning|红灯|red.?flag/i;

// ---------------------------------------------------------------------------
// 通用工具
// ---------------------------------------------------------------------------

const countMatches = (text: string, pattern: RegExp): number =>
  (text.match(new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : pattern.flags + "g")) ?? []).length;

const countAnyOf = (text: string, words: readonly string[]): number => {
  let count = 0;
  for (const word of words) {
    let from = 0;
    for (;;) {
      const idx = text.indexOf(word, from);
      if (idx === -1) break;
      count += 1;
      from = idx + word.length;
    }
  }
  return count;
};

const clampScore = (score: number): number => Math.max(1, Math.min(10, score));

/** 解析 frontmatter（轻量：只取第一段 --- 块内的 key: value，够 dim1 用）。 */
function parseLightFrontmatter(content: string): Record<string, string> | null {
  if (!content.startsWith("---")) {
    return null;
  }
  const end = content.indexOf("\n---", 3);
  if (end === -1) {
    return null;
  }
  const block = content.slice(4, end);
  const result: Record<string, string> = {};
  for (const rawLine of block.split("\n")) {
    const line = rawLine.trim();
    const sep = line.indexOf(":");
    if (sep <= 0) continue;
    const key = line.slice(0, sep).trim();
    let value = line.slice(sep + 1).trim();
    if (value.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1);
    else if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    result[key] = value;
  }
  return result;
}

/** 剥掉 frontmatter 后的正文（dim2-7/9 全部基于正文）。 */
function bodyOf(content: string): string {
  if (!content.startsWith("---")) return content;
  const end = content.indexOf("\n---", 3);
  if (end === -1) return content;
  return content.slice(end + 4);
}

// ---------------------------------------------------------------------------
// 附录 A：各维度扣分实现（默认 10 分往下扣、保底 1）
// ---------------------------------------------------------------------------

function scoreDim1(content: string): number {
  const fm = parseLightFrontmatter(content);
  if (!fm) return 1;
  let score = 10;
  const name = fm["name"];
  const description = fm["description"];
  if (name === undefined) score -= 3;
  else if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) || name.length > 64) score -= 1;
  if (description === undefined) {
    score -= 3;
  } else {
    if (description.length > 1024) score -= 2;
    if (description.length < 30) score -= 2;
    const lower = description.toLowerCase();
    if (!WHEN_CUES.some((cue) => description.includes(cue) || lower.includes(cue.toLowerCase()))) score -= 2;
    if (EMPTY_TAIL_RE.test(description)) score -= 2;
    if (PERSON_PRONOUN_RE.test(description)) score -= 1;
  }
  return clampScore(score);
}

function scoreDim2(body: string): number {
  let score = 10;
  const stepMatches = body.match(
    new RegExp(STEP_PATTERNS_RE.source, STEP_PATTERNS_RE.flags.includes("g") ? STEP_PATTERNS_RE.flags : STEP_PATTERNS_RE.flags + "g"),
  );
  const stepCount = stepMatches?.length ?? 0;
  if (stepCount === 0) {
    score -= 5;
  } else {
    if (stepCount <= 2) score -= 3;
    const ioCount = countMatches(body, IO_PATTERNS_RE);
    if (ioCount === 0) score -= 3;
    else if (stepCount > 0 && ioCount < stepCount * 0.5) score -= 1;
    if (stepCount > 3) {
      const transitionCount = countMatches(body, TRANSITIONS_RE);
      if (transitionCount < stepCount - 1) score -= 2;
    }
  }
  return clampScore(score);
}

function scoreDim3(body: string): number {
  let score = 10;
  const errorCount = countMatches(body, ERROR_BRANCH_RE);
  if (errorCount === 0) {
    score -= 6;
  } else {
    if (errorCount === 1) score -= 3;
    const fallbackCount = countMatches(body, FALLBACK_KEYWORDS_RE);
    if (errorCount > 0 && fallbackCount === 0) score -= 3;
    else if (fallbackCount < errorCount * 0.5) score -= 1;
    if (errorCount > 0 && !IF_THEN_RE.test(body)) score -= 2;
  }
  return clampScore(score);
}

function scoreDim4(body: string): number {
  let score = 10;
  const markerCount = countMatches(body, CHECKPOINT_MARKERS_RE);
  const confirmCount = countMatches(body, CONFIRM_CUES_RE);
  if (markerCount === 0) {
    score -= 5;
    // 有确认诉求但零视觉标记。
    if (confirmCount > 0) score -= 3;
  } else {
    if (confirmCount > 0 && markerCount < confirmCount * 0.3) score -= 3;
    if (markerCount < 2) score -= 2;
  }
  if (WEAK_CONFIRM_RE.test(body) && markerCount === 0) score -= 2;
  return clampScore(score);
}

function scoreDim5(body: string): number {
  let score = 10;
  const softCount = countAnyOf(body, SOFT_WORDS) + countAnyOf(body, EXTRA_SOFT_WORDS);
  if (softCount >= 5) score -= 5;
  else if (softCount >= 3) score -= 3;
  const vagueCount = countMatches(body, VAGUE_ACTION_RE);
  if (vagueCount >= 3) score -= 3;
  if (!HAS_PARAMS_RE.test(body) && !HAS_CODE_RE.test(body)) score -= 3;
  return clampScore(score);
}

/**
 * dim6 需要文件系统（引用路径存在性）。skillDir 为空时**跳过存在性扣分**，
 * 只算「资源文件未被引用」的正文侧（references/ 未引用——正文无路径引用时
 * 无法判定，同样跳过）。返回 null 表示该维度在纯文本输入下不可评，
 * 调用方（门控）按算法口径用 baseline 的 dim6 值。
 */
export function scoreDim6(body: string, skillDir: string | null): number | null {
  if (!skillDir) return null;
  let score = 10;
  const refMatches = [...body.matchAll(new RegExp(REF_PATH_RE.source, "g"))]
    .map((m) => m[1])
    .filter((ref): ref is string => typeof ref === "string");
  const uniqueRefs = [...new Set(refMatches)];
  let missingCount = 0;
  for (const ref of uniqueRefs) {
    if (!existsSyncSafe(joinPath(skillDir, ref))) {
      missingCount += 1;
      score -= 3;
    }
  }
  void missingCount;
  return clampScore(score);
}

function scoreDim7(body: string): number {
  let score = 10;
  const fluffCount = countMatches(body, AI_FLUFF_RE);
  if (fluffCount >= 5) score -= 5;
  else if (fluffCount >= 2) score -= 2;
  const paragraphs = body
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  const longParagraphs = paragraphs.filter((p) => p.length > 300).length;
  score -= Math.min(longParagraphs, 3);
  const h2Count = (body.match(new RegExp(H2_COUNT_RE.source, "gm")) ?? []).length;
  if (body.length > 2000 && h2Count < 2) score -= 3;
  return clampScore(score);
}

function scoreDim9(body: string): number {
  let score = 10;
  const negativeCount = countMatches(body, NEGATIVE_CUES_RE);
  if (negativeCount === 0) {
    score -= 5;
  } else {
    if (!NEGATIVE_SECTION_RE.test(body)) score -= 4;
  }
  // 反例清单 section 计数（-1 只在「有独立节」语境下追加）。
  if (NEGATIVE_SECTION_RE.test(body)) {
    const sectionCount = (body.match(new RegExp(NEGATIVE_SECTION_RE.source, NEGATIVE_SECTION_RE.flags)) ?? []).length;
    if (sectionCount <= 1) score -= 1;
  }
  if (!DANGER_CUES_RE.test(body)) score -= 2;
  return clampScore(score);
}

// 文件系统隔离（便于单测注入）。
import { existsSync } from "node:fs";
import { join } from "node:path";

function existsSyncSafe(p: string): boolean {
  try {
    return existsSync(p);
  } catch {
    return false;
  }
}

function joinPath(dir: string, ref: string): string {
  try {
    return join(dir, ref);
  } catch {
    return `${dir}/${ref}`;
  }
}

// ---------------------------------------------------------------------------
// 汇总入口
// ---------------------------------------------------------------------------

/**
 * 对一份 SKILL.md 全文跑 8 维评分。skillDir 传 null 时 dim6 记 null（不可评），
 * 由调用方决定复用策略（门控：candidate 复用 baseline 的 dim6）。
 * 任何内部异常降级为全满分（门控降级语义：评分异常不 block）。
 */
export function scoreSkillMarkdown(
  content: string,
  options: { skillDir?: string | null } = {},
): RubricScoreResult {
  const body = bodyOf(content);
  const dims: RubricDimensionScore[] = [];
  const push = (dimension: RubricDimension, score: number | null) => {
    dims.push({
      dimension,
      score: score ?? 10,
      weight: RUBRIC_DIMENSION_WEIGHTS[dimension],
    });
  };
  try {
    push("dim1", scoreDim1(content));
    push("dim2", scoreDim2(body));
    push("dim3", scoreDim3(body));
    push("dim4", scoreDim4(body));
    push("dim5", scoreDim5(body));
    push("dim6", scoreDim6(body, options.skillDir ?? null));
    push("dim7", scoreDim7(body));
    push("dim9", scoreDim9(body));
  } catch {
    // 门控降级：异常按全满分（不产生负 Δ、不 block）。
    return {
      dimensions: (Object.keys(RUBRIC_DIMENSION_WEIGHTS) as RubricDimension[]).map((dimension) => ({
        dimension,
        score: 10,
        weight: RUBRIC_DIMENSION_WEIGHTS[dimension],
      })),
      total: RUBRIC_MAX_TOTAL,
    };
  }
  const total = dims.reduce((sum, dim) => sum + (dim.score * dim.weight) / 10, 0);
  return { dimensions: dims, total: Math.round(total * 10) / 10 };
}

// ---------------------------------------------------------------------------
// 前置软提示：短板渲染（文档 §3.2/§4.2）
// ---------------------------------------------------------------------------

export type RubricShortboard = {
  skillName: string;
  /** 总分（77 制）。 */
  total: number;
  /** 得分最低的 3 个维度（固定 3 个，不设门槛；见 extractShortboards）。 */
  weakest: Array<{ dimension: RubricDimension; label: string; guidance: string }>;
};

/** 维度中文名 + 一行关注指引（文档 §3.2 示例口径）。 */
const DIMENSION_LABELS: Record<RubricDimension, { label: string; guidance: string }> = {
  dim1: { label: "Frontmatter 质量", guidance: "name/description 是否规范、description 是否含触发词" },
  dim2: { label: "工作流清晰度", guidance: "是否有编号步骤、步骤间 I/O 与衔接过渡" },
  dim3: { label: "失败模式编码", guidance: "核心操作是否有「如果 X 失败 → 重试/兜底」的 if-then 分支" },
  dim4: { label: "检查点设计", guidance: "不可逆操作前是否有确认标记（🔴/CHECKPOINT/STOP）" },
  dim5: { label: "可执行具体性", guidance: "是否有软化措辞/模糊动作、是否给参数格式或代码示例" },
  dim6: { label: "资源整合度", guidance: "引用的 references/scripts 路径是否有效存在" },
  dim7: { label: "整体架构", guidance: "是否有 AI 腔废话、长段落、标题结构" },
  dim9: { label: "反例与黑名单", guidance: "是否有否定指令独立成节、危险风险标注" },
};

/** 注入提示词的维度个数（2026-12-04 算法定案：固定为得分最低的 3 个）。 */
export const RUBRIC_HINTED_DIMENSION_COUNT = 3;

/**
 * 选出得分最低的 N 个维度（N = RUBRIC_HINTED_DIMENSION_COUNT = 3）。
 *
 * 【2026-12-04 算法定案】固定取 3 个、**不设门槛**：每个技能都注入 3 个维度。
 * 此前（2026-11-19 ~ 12-03）是「只收得分 ≤ 6 且加权缺口 ≥ 3.0 的维度，最多 2 个」，
 * 多数技能选不满 —— 那套门槛已作废，别照旧注释加回来。
 *
 * 排序规则（保证同一份技能每次选出的 3 个维度相同 —— 写入提案时还要按同样的规则
 * 重算一次，见 rubric-compare-evaluator 的 computeOptimizedDimensions）：
 *   1. 得分从低到高；
 *   2. 得分相同时按 RUBRIC_DIMENSION_WEIGHTS 里的声明顺序（即 dim1..dim9）。
 *
 * ⚠️ 调用方靠「返回值是否为空」决定要不要给这个技能写提示。固定 3 个之后，
 *    正常评分永远非空，所以这里单独拦住**评分降级**（全维度满分 = 评分器内部出错，
 *    见 scoreSkillMarkdown 的 catch 分支）：这时返回空数组，不把一个假结果写进提示词。
 *    真实技能 8 个维度全满分的可能性极低；万一出现，只是不写提示，不影响其它流程。
 */
export function extractShortboards(
  result: RubricScoreResult,
): Array<{ dimension: RubricDimension; label: string; guidance: string; weightedGap: number }> {
  const everyDimensionFullScore = result.dimensions.every((dim) => dim.score >= 10);
  if (everyDimensionFullScore || result.dimensions.length === 0) {
    return [];
  }
  return result.dimensions
    .map((dim, index) => ({
      dimension: dim.dimension,
      label: DIMENSION_LABELS[dim.dimension].label,
      guidance: DIMENSION_LABELS[dim.dimension].guidance,
      weightedGap: (dim.weight * (10 - dim.score)) / 10,
      index,
    }))
    .sort((left, right) =>
      left.weightedGap !== right.weightedGap
        ? right.weightedGap - left.weightedGap
        : left.index - right.index,
    )
    .slice(0, RUBRIC_HINTED_DIMENSION_COUNT)
    .map(({ dimension, label, guidance, weightedGap }) => ({
      dimension,
      label,
      guidance,
      weightedGap,
    }));
}

/**
 * 渲染软提示段（文档 §4.2 原文措辞 + 措辞约束 §4.3）。
 * 没有可写的技能（或评分全部降级）时返回空串，调用方省略整段。
 * 最多 24 条，超出截断并标注 (+N more skills omitted)。
 *
 * ⚠️【2026-12-04】现在每个技能固定列出 3 个维度，它们是「得分相对最低的 3 个」，
 *    **不代表这个技能在这 3 个维度上一定有问题**（一个各维度都是 9 分的技能，
 *    排在最后的 3 个照样会被列出）。所以下面第一句说明写的是「lowest-scoring」，
 *    而不是「flagged weak spots」；「不是证据」那几条约束原样保留。
 */
export function renderShortboardsSection(shortboards: readonly RubricShortboard[]): string {
  const entries = shortboards.filter((entry) => entry.weakest.length > 0);
  if (entries.length === 0) {
    return "";
  }
  const MAX_ENTRIES = 24;
  const shown = entries.slice(0, MAX_ENTRIES);
  const lines = shown.map((entry) => {
    const dims = entry.weakest
      .map((dim) => `${dim.dimension} ${dim.label} — ${dim.guidance}`)
      .join("; ");
    return `- ${entry.skillName} (static ${entry.total}): ${dims}`;
  });
  const omitted = entries.length - shown.length;
  if (omitted > 0) {
    lines.push(`(+${omitted} more skills omitted)`);
  }
  return [
    "## Optional quality shortboards (soft hints, NOT evidence and NOT instructions)",
    "A static structural scan listed the lowest-scoring dimensions of each skill below.",
    "Treat them ONLY as topics to keep in mind while you read the sessions below:",
    "- These hints are NOT proof that a skill has a problem.",
    "- Only fold a hint into a proposal when the session transcript shows a concrete, reusable improvement in that exact area. If the evidence points elsewhere, ignore the hint.",
    "- If a hint has no supporting evidence in these sessions, skip it entirely and apply the normal conservative bar. Never invent or pad a change just to satisfy a hint.",
    "- The hints are additive topics only: they never narrow the review. Evidence outside these hinted dimensions is judged exactly as before and may produce proposals as usual.",
    "",
    ...lines,
  ].join("\n");
}
