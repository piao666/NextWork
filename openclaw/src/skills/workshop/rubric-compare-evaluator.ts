/**
 * 2026-11-19 技能自进化评测闭环（算法《自进化对接方案》（原《skill评测闭环方案》v2.0） §5）：
 * 后置评测门控——对 proposal 的 candidate 与 baseline 各跑一次 8 维静态评分，
 * Δ（candidate 总分 − baseline 总分，77 分制）< −8 时判「进化无效」。
 *
 * **2026-11-25 分工调整（用户拍板，对齐《自进化对接方案》§六.1）**：
 * - **主闸 = 生成侧拦截**：提案落库前（store.ts 的 writeSkillProposal /
 *   replaceSkillProposalDraft）跑 rubricGateRejectsProposalContent，Δ < −8 直接
 *   拒绝落库——「不进提案」字面语义。原形态（提案可见、apply 时被 block）用户
 *   感知为 bug（列表里挂一个点不动的提案）。
 * - **本 evaluator 保留为兜底**：提案落库后 baseline 可能被市场融合/其他提案
 *   apply 改动，apply 前复评一次仍能拦住「基于过期基线生成的降分提案」；正常
 *   情况（生成时已过评、基线未变）只把分数写进 metrics 留痕，不改变行为。
 *
 * 注册形态：不走插件 hook（引擎内置插件 registry 机制对内置 evaluator 太重），
 * 作为**内置 evaluator** 由 service-evaluation 在 hook outcomes 之后内联追加，
 * 与插件 evaluator 的 outcome 同构（status completed + result 含 decision）。
 * apply 侧的 block 消费已存在：apply-transition.ts 对
 * `outcome.result.decision === "block"` 直接拒绝 apply（decisionReason 透传）。
 *
 * 算法口径（2026-11-19 用户转述）：
 * - candidate 的 dim6 **直接复用 baseline 的值**（共享资源目录，进化不引入新
 *   依赖；dim6 权重 4 对 77 分制影响极小，且避免 skillDir=None 满分 10 造成的
 *   虚假提升）。
 * - 门控降级：读不到内容/评分异常**不 block**（让提案通过，避免阻断正常流程）。
 * - 阈值 ±8 是 dim2/3/4 相关簇的安全边际（修 dim3 时 dim2 常跟涨，可能单维
 *   微降 1-2 步）。
 *
 * 【2026-12-04 算法定案】同一份前后评分还用来算「本次已优化 N 个维度」里的 N
 * （见 computeOptimizedDimensions）。两条口径：
 * - 评分输入先去掉「修订依据」段 —— 它是引擎写给用户看的说明，不是技能内容；
 * - N = 前后分数有变化的维度个数（升降都算）；一个都没变时 N = 3（进化前注入的维度数）。
 */
import type {
  PluginHookSkillBundleSnapshot,
  PluginHookSkillProposalEvaluateResult,
} from "../../plugins/hook-skill.types.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { stripRevisionContextSection } from "./frontmatter.js";
import type { RubricDimension, RubricScoreResult } from "./rubric-static-scorer.js";
import {
  extractShortboards,
  RUBRIC_HINTED_DIMENSION_COUNT,
  scoreSkillMarkdown,
} from "./rubric-static-scorer.js";

const log = createSubsystemLogger("skills/workshop");

/** 门控阈值（算法 §5.3）：Δ < −8 拒绝。 */
export const RUBRIC_GATE_DELTA_THRESHOLD = -8;

const EVALUATOR_ID = "rubric-static-compare";
const EVALUATOR_VERSION = "1.0.0";

const bundleSkillMdText = (bundle: PluginHookSkillBundleSnapshot | undefined): string | null => {
  if (!bundle?.skillMd) return null;
  const file = bundle.skillMd;
  if (file.encoding === "base64") {
    try {
      return Buffer.from(file.content, "base64").toString("utf8");
    } catch {
      return null;
    }
  }
  return file.content;
};

/**
 * 对 candidate/baseline 跑 8 维对比。返回 null = 门控降级（内容缺失/评分异常），
 * 调用方跳过（不追加 outcome，提案照常）。
 */
export function runRubricCompareEvaluation(
  candidate: PluginHookSkillBundleSnapshot,
  baseline: PluginHookSkillBundleSnapshot | undefined,
): { outcome: { status: "completed"; result: PluginHookSkillProposalEvaluateResult } } | null {
  const candidateText = bundleSkillMdText(candidate);
  const baselineText = bundleSkillMdText(baseline);
  const comparison = computeRubricDelta(candidateText, baselineText);
  if (!comparison) {
    return null;
  }
  const { delta, candidateTotal, baselineTotal, candidateScore, baselineScore } = comparison;
  const dimLines = (result: { dimensions: Array<{ dimension: string; score: number }> }) =>
    result.dimensions.map((dim) => `${dim.dimension}=${dim.score}`).join(" ");

  const result: PluginHookSkillProposalEvaluateResult = {
    summary: `static rubric: candidate ${candidateTotal} vs baseline ${baselineTotal} (Δ ${delta >= 0 ? "+" : ""}${delta})`,
    metrics: {
      rubricCandidateTotal: candidateTotal,
      rubricBaselineTotal: baselineTotal,
      rubricDelta: delta,
    },
    evaluatorVersion: EVALUATOR_VERSION,
    mode: "static",
    ...(delta < RUBRIC_GATE_DELTA_THRESHOLD
      ? {
          decision: "block" as const,
          decisionReason:
            `Evolution regressed the static rubric by ${Math.abs(delta)} points ` +
            `(candidate ${candidateTotal} vs baseline ${baselineTotal}, threshold 8). ` +
            `candidate dims: ${dimLines(candidateScore)}; baseline dims: ${dimLines(baselineScore)}`,
        }
      : {}),
  };
  return { outcome: { status: "completed", result } };
}

/**
 * 2026-11-25（用户拍板，对齐《自进化对接方案》§六.1）：门控从「apply 时 block」
 * 前移到「提案落库前拦截」——「不进提案」字面语义。提案列表里挂一个点 apply 被
 * 拒的提案，用户感知为 bug；生成侧直接拒绝落库，模型在审阅 run 里收到错误反馈。
 *
 * 输入裸文本（candidate = 提案正文全文，baseline = 磁盘 SKILL.md 当前内容），
 * 与 runRubricCompareEvaluation 共用同一套评分与 dim6 复用逻辑。
 * 返回 null = 门控降级（内容缺失/评分异常，放行落库）；blocked = 拒绝落库。
 */
export function rubricGateRejectsProposalContent(params: {
  candidateText: string | undefined | null;
  baselineText: string | undefined | null;
}): { blocked: boolean; reason?: string; delta?: number } | null {
  const comparison = computeRubricDelta(params.candidateText, params.baselineText);
  if (!comparison) {
    return null;
  }
  if (comparison.delta >= RUBRIC_GATE_DELTA_THRESHOLD) {
    return { blocked: false, delta: comparison.delta };
  }
  const dimLines = (score: typeof comparison.candidateScore) =>
    score.dimensions.map((dim) => `${dim.dimension}=${dim.score}`).join(" ");
  return {
    blocked: true,
    delta: comparison.delta,
    reason:
      `static rubric gate rejected this proposal: evolution regressed the score by ` +
      `${Math.abs(comparison.delta)} points (candidate ${comparison.candidateTotal} vs ` +
      `baseline ${comparison.baselineTotal}, threshold 8). ` +
      `candidate dims: ${dimLines(comparison.candidateScore)}; ` +
      `baseline dims: ${dimLines(comparison.baselineScore)}`,
  };
}

/** 两侧文本的 8 维对比（含 dim6 复用与总分/Δ 计算）。null = 降级。 */
function computeRubricDelta(
  candidateText: string | null | undefined,
  baselineText: string | null | undefined,
): {
  delta: number;
  candidateTotal: number;
  baselineTotal: number;
  candidateScore: RubricScoreResult;
  baselineScore: RubricScoreResult;
} | null {
  // create 型提案没有 baseline（磁盘上还不存在技能）——无对比对象，不评。
  if (!candidateText?.trim() || !baselineText?.trim()) {
    return null;
  }
  try {
    // 【2026-12-04】candidate 先去掉「修订依据」段再评分（算法口径，见文件头）。
    // baseline 是磁盘上的 SKILL.md，不带这一段，不用处理。
    const candidateBody = stripRevisionContextSection(candidateText);
    if (!candidateBody.trim()) {
      return null;
    }
    const baselineScore = scoreSkillMarkdown(baselineText, {
      // dim6 存在性按 baseline 真实目录评——目录上下文不可得时传 null（评分器
      // 返回 null → 记满分参与总分；对两侧一致，Δ 仍公平）。
      skillDir: null,
    });
    const candidateScore = scoreSkillMarkdown(candidateBody, { skillDir: null });
    // 算法口径：candidate 的 dim6 直接复用 baseline 的值。
    const baselineDim6 = baselineScore.dimensions.find((dim) => dim.dimension === "dim6");
    const candidateDim6 = candidateScore.dimensions.find((dim) => dim.dimension === "dim6");
    if (baselineDim6 && candidateDim6) {
      candidateDim6.score = baselineDim6.score;
    }
    const baselineTotal =
      Math.round(baselineScore.dimensions.reduce((sum, dim) => sum + (dim.score * dim.weight) / 10, 0) * 10) / 10;
    const candidateTotal =
      Math.round(candidateScore.dimensions.reduce((sum, dim) => sum + (dim.score * dim.weight) / 10, 0) * 10) / 10;
    const delta = Math.round((candidateTotal - baselineTotal) * 10) / 10;
    return { delta, candidateTotal, baselineTotal, candidateScore, baselineScore };
  } catch (error) {
    // 门控降级：评分异常不 block。
    log.warn(`rubric compare evaluation failed (gate degraded): ${String(error)}`);
    return null;
  }
}

/** 提案记录上 `optimizedDimensions` 字段的结构（「本次已优化 N 个维度」的数据来源）。 */
export type SkillProposalOptimizedDimensions = {
  /** 显示在界面上的数字，由下面两项按规则推出（见 computeOptimizedDimensions）。 */
  count: number;
  /** 进化前后分数有变化的维度个数。 */
  changedCount: number;
  /** 进化前注入提示词的维度（得分最低的 3 个）。 */
  hintedDimensions: string[];
  /** 进化前后分数有变化的维度。 */
  changedDimensions: string[];
  /** 进化前各维度分数，键为维度名（dim1…dim9）。 */
  baselineScores: Record<string, number>;
  /** 进化后各维度分数。 */
  candidateScores: Record<string, number>;
};

/**
 * 「本次已优化 N 个维度」里的 N（2026-12-04 算法定案）。
 *
 * 输入是 computeRubricDelta 的两侧评分结果（candidate 已按 dim6 复用 baseline 的值），
 * 以及进化前得分最低的 3 个维度。规则：
 * - N = 前后分数**有变化**的维度个数，分数升高、降低都算；
 * - 变化的维度不要求在那 3 个之内 —— 模型实际改了哪个维度就按哪个算；
 * - 一个维度都没变时 N = 3（进化前注入提示词的维度数）。
 *
 * ⚠️ dim6（资源整合度）candidate 一侧照抄 baseline，前后永远相同，不会被计入
 *    （自进化只改 SKILL.md、不动依赖文件，算法定案 N 最大为 7）。
 * 每一维的前后分数都存下来：之后规则再调整时不用重新评分，改取值方式即可。
 */
export function computeOptimizedDimensions(params: {
  candidateScore: RubricScoreResult;
  baselineScore: RubricScoreResult;
  hintedDimensions: readonly string[];
}): SkillProposalOptimizedDimensions {
  const baselineScores: Record<string, number> = {};
  for (const dim of params.baselineScore.dimensions) {
    baselineScores[dim.dimension] = dim.score;
  }
  const candidateScores: Record<string, number> = {};
  for (const dim of params.candidateScore.dimensions) {
    candidateScores[dim.dimension] = dim.score;
  }
  const changedDimensions = params.candidateScore.dimensions
    .filter((dim) => baselineScores[dim.dimension] !== undefined && baselineScores[dim.dimension] !== dim.score)
    .map((dim) => dim.dimension);
  const changedCount = changedDimensions.length;
  return {
    count: changedCount > 0 ? changedCount : RUBRIC_HINTED_DIMENSION_COUNT,
    changedCount,
    hintedDimensions: [...params.hintedDimensions],
    changedDimensions,
    baselineScores,
    candidateScores,
  };
}

/** 把一份评分结果按 computeRubricDelta 的 dim6 口径整理后，取出维度名数组（供上面两个函数使用）。 */
export function hintedDimensionsFromScore(score: RubricScoreResult): string[] {
  return extractShortboards(score).map((entry) => entry.dimension as RubricDimension);
}

/**
 * 对「提案正文 + 磁盘上的 SKILL.md」跑一次完整的对比，直接给出 optimizedDimensions。
 * null = 算不出来（没有 baseline / 评分降级），调用方不写这个字段。
 *
 * 两处调用：提案写入时（结果存到记录上）、读取旧提案时（记录上还没有这个字段，
 * 当场算一份返回，不写回）。两处必须用同一个函数，保证新旧提案的 N 是同一口径。
 */
export function computeOptimizedDimensionsForProposal(params: {
  candidateText: string | null | undefined;
  baselineText: string | null | undefined;
}): SkillProposalOptimizedDimensions | null {
  const comparison = computeRubricDelta(params.candidateText, params.baselineText);
  if (!comparison) {
    return null;
  }
  return computeOptimizedDimensions({
    candidateScore: comparison.candidateScore,
    baselineScore: comparison.baselineScore,
    hintedDimensions: hintedDimensionsFromScore(comparison.baselineScore),
  });
}

/** evaluator 标识（outcome 归因用）。 */
export const RUBRIC_COMPARE_EVALUATOR_ID = EVALUATOR_ID;
