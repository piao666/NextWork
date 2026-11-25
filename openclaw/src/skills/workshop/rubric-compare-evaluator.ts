/**
 * 2026-11-19 技能自进化评测闭环（算法《自进化对接方案》（原《skill评测闭环方案》v2.0） §5）：
 * 后置评测门控——对 proposal 的 candidate 与 baseline 各跑一次 8 维静态评分，
 * Δ（candidate 总分 − baseline 总分，77 分制）< −8 时判「进化无效」：block。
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
 * 注意：本 evaluator 在 evaluate 触发（含 apply 前置评估 trigger="apply"）时
 * 都会跑；Δ ≥ −8 通过时只把分数写进 metrics 留痕，不改变任何行为。
 */
import type {
  PluginHookSkillBundleSnapshot,
  PluginHookSkillProposalEvaluateResult,
} from "../../plugins/hook-skill.types.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { scoreSkillMarkdown } from "./rubric-static-scorer.js";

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
  // create 型提案没有 baseline（磁盘上还不存在技能）——无对比对象，不评。
  if (!candidateText?.trim() || !baselineText?.trim()) {
    return null;
  }
  try {
    const baselineScore = scoreSkillMarkdown(baselineText, {
      // dim6 存在性按 baseline 真实目录评——目录上下文不可得时传 null（评分器
      // 返回 null → 记满分参与总分；对两侧一致，Δ 仍公平）。
      skillDir: null,
    });
    const candidateScore = scoreSkillMarkdown(candidateText, { skillDir: null });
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
  } catch (error) {
    // 门控降级：评分异常不 block。
    log.warn(`rubric compare evaluation failed (gate degraded): ${String(error)}`);
    return null;
  }
}

/** evaluator 标识（outcome 归因用）。 */
export const RUBRIC_COMPARE_EVALUATOR_ID = EVALUATOR_ID;
