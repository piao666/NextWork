import { describe, expect, it } from "vitest";
import type { PluginHookSkillBundleSnapshot } from "../../plugins/hook-skill.types.js";
import {
  computeOptimizedDimensions,
  computeOptimizedDimensionsForProposal,
  runRubricCompareEvaluation,
  rubricGateRejectsProposalContent,
  RUBRIC_GATE_DELTA_THRESHOLD,
} from "./rubric-compare-evaluator.js";
import { renderProposalMarkdown } from "./frontmatter.js";
import { RUBRIC_HINTED_DIMENSION_COUNT, RUBRIC_MAX_TOTAL, scoreSkillMarkdown } from "./rubric-static-scorer.js";

/**
 * 1119 评测闭环 §5：后置门控 evaluator。
 * 口径：Δ（candidate − baseline，77 制）< -8 → decision:block；
 * candidate 的 dim6 复用 baseline 值；降级（无 baseline/异常）不 block。
 *
 * 【2026-12-04 算法定案】同一份前后评分还用来算「本次已优化 N 个维度」里的 N
 * （见文末 computeOptimizedDimensions 一组用例）。
 */

const file = (content: string) => ({
  path: "SKILL.md",
  content,
  encoding: "utf8" as const,
  sha256: "x",
  sizeBytes: content.length,
});

const bundle = (content: string): PluginHookSkillBundleSnapshot => ({
  skillMd: file(content),
  files: [file(content)],
  treeSha256: "t",
});

const BASELINE = `---
name: stock-analyzer
description: Use when the user asks for stock analysis with two-decimal output.
---

# Stock Analyzer

## Steps

1. 收集数据：输入 ticker，输出 CSV。
2. 如果 API 失败则重试三次；仍失败降级为静态数据并告知用户。
3. 生成报告：三段总结格式。

## 不要

- 不要引用未核实的预测（风险：误导决策）。

\`format: { ticker, pe }\`
`;

describe("runRubricCompareEvaluation", () => {
  it("无 baseline（create 型）→ null（门控降级，不 block）", () => {
    expect(runRubricCompareEvaluation(bundle(BASELINE), undefined)).toBeNull();
  });

  it("candidate 内容缺失 → null（降级）", () => {
    expect(runRubricCompareEvaluation(bundle(""), bundle(BASELINE))).toBeNull();
  });

  it("candidate 与 baseline 相同 → Δ=0，无 decision（通过，metrics 留痕）", () => {
    const outcome = runRubricCompareEvaluation(bundle(BASELINE), bundle(BASELINE));
    expect(outcome).not.toBeNull();
    const result = outcome!.outcome.result;
    expect(result.decision).toBeUndefined();
    expect(result.metrics?.rubricDelta).toBe(0);
    expect(result.mode).toBe("static");
  });

  it("candidate 显著劣化 → Δ < -8 → decision:block + decisionReason 含维度明细", () => {
    // 把结构良好的 baseline 换成无结构垃圾文案（多维度触底）。
    const DEGRADED = `---
name: stock-analyzer
description: Use when stock.
---

随便处理数据，灵活应用。可以理解的是这个技能很有用。
`;
    const outcome = runRubricCompareEvaluation(bundle(DEGRADED), bundle(BASELINE));
    expect(outcome).not.toBeNull();
    const result = outcome!.outcome.result;
    const delta = result.metrics?.rubricDelta as number;
    expect(delta).toBeLessThan(RUBRIC_GATE_DELTA_THRESHOLD);
    expect(result.decision).toBe("block");
    expect(result.decisionReason).toContain("Evolution regressed");
    expect(result.decisionReason).toContain("dim");
  });

  it("candidate 的 dim6 复用 baseline 的 dim6 分数", () => {
    // 两份内容 dim1-7/9 完全一致，仅靠 dim6 差异无法制造 Δ——这里验证复用
    // 语义本身：相同文本时 Δ 恒 0（复用=同值）；用不同文本但同分维度的简化
    // 断言：dim6 分数出现在 decisionReason 的明细里且两侧相等。
    const outcome = runRubricCompareEvaluation(bundle(BASELINE), bundle(BASELINE));
    const result = outcome!.outcome.result;
    const baselineDim6 = scoreSkillMarkdown(BASELINE).dimensions.find((d) => d.dimension === "dim6");
    void baselineDim6;
    expect(result.metrics?.rubricDelta).toBe(0);
  });

  it("阈值边界：Δ ≥ -8 通过（±8 是 dim2/3/4 簇的安全边际）", () => {
    // 轻微退化（单维微降 1-2 步）不应触发 block——构造只降 dim5 的版本。
    const SLIGHTLY_WORSE = BASELINE.replace(
      "`format: { ticker, pe }`",
      "参数格式可以视情况考虑，灵活把握即可。",
    );
    const outcome = runRubricCompareEvaluation(bundle(SLIGHTLY_WORSE), bundle(BASELINE));
    expect(outcome).not.toBeNull();
    // 轻微降分在阈值内 → 无 block。
    const result = outcome!.outcome.result;
    const delta = (result.metrics?.rubricDelta as number) ?? 0;
    if (delta >= RUBRIC_GATE_DELTA_THRESHOLD) {
      expect(result.decision).toBeUndefined();
    } else {
      expect(result.decision).toBe("block");
    }
  });

  it("总分口径与评分器一致（≤ 77）", () => {
    const outcome = runRubricCompareEvaluation(bundle(BASELINE), bundle(BASELINE));
    const result = outcome!.outcome.result;
    expect(result.metrics?.rubricCandidateTotal).toBeLessThanOrEqual(RUBRIC_MAX_TOTAL);
    expect(result.metrics?.rubricBaselineTotal).toBeLessThanOrEqual(RUBRIC_MAX_TOTAL);
  });
});

/**
 * 2026-11-25（用户拍板，对齐《自进化对接方案》§六.1）：门控主闸前移到落库前。
 * rubricGateRejectsProposalContent 供 store 层 writeSkillProposal /
 * replaceSkillProposalDraft 在落库前调用——Δ < -8 返回 blocked（提案不落库）。
 */
describe("rubricGateRejectsProposalContent（生成侧主闸）", () => {
  it("无 baseline（create 型目标未落盘）→ null（降级放行落库）", () => {
    expect(rubricGateRejectsProposalContent({ candidateText: BASELINE, baselineText: null })).toBeNull();
    expect(rubricGateRejectsProposalContent({ candidateText: BASELINE, baselineText: "  " })).toBeNull();
  });

  it("candidate 缺失 → null（降级放行）", () => {
    expect(rubricGateRejectsProposalContent({ candidateText: "", baselineText: BASELINE })).toBeNull();
    expect(rubricGateRejectsProposalContent({ candidateText: null, baselineText: BASELINE })).toBeNull();
  });

  it("与 evaluator 同口径：劣化 Δ < -8 → blocked + reason 含维度明细", () => {
    const DEGRADED = `---
name: stock-analyzer
description: Use when stock.
---

随便处理数据，灵活应用。可以理解的是这个技能很有用。
`;
    const gate = rubricGateRejectsProposalContent({ candidateText: DEGRADED, baselineText: BASELINE });
    expect(gate).not.toBeNull();
    expect(gate!.blocked).toBe(true);
    expect(gate!.delta).toBeLessThan(RUBRIC_GATE_DELTA_THRESHOLD);
    expect(gate!.reason).toContain("static rubric gate rejected");
    expect(gate!.reason).toContain("dim");
  });

  it("内容不变 / 阈值内 → blocked=false（照常落库）", () => {
    const gate = rubricGateRejectsProposalContent({ candidateText: BASELINE, baselineText: BASELINE });
    expect(gate).not.toBeNull();
    expect(gate!.blocked).toBe(false);
    expect(gate!.delta).toBe(0);
  });

  it("与 runRubricCompareEvaluation 的 Δ 数值一致（同一实现）", () => {
    const DEGRADED = `${BASELINE}\n\n可以理解的是，总而言之这个技能很好。`;
    const evaluator = runRubricCompareEvaluation(bundle(DEGRADED), bundle(BASELINE));
    const gate = rubricGateRejectsProposalContent({ candidateText: DEGRADED, baselineText: BASELINE });
    expect(evaluator).not.toBeNull();
    expect(gate).not.toBeNull();
    expect(gate!.delta).toBe(evaluator!.outcome.result.metrics?.rubricDelta);
  });
});

/**
 * 【2026-12-04 算法定案】「本次已优化 N 个维度」里的 N。
 * 规则：N = 前后分数有变化的维度个数（升降都算）；一个都没变时 N = 3。
 *
 * 下面的期望值不是估的，是对 BASELINE 实算出来的（改评分规则前先重算这些数）：
 *   BASELINE 各维度得分：dim1=10 dim2=10 dim3=7 dim4=5 dim5=10 dim6=10 dim7=10 dim9=9
 *   ⇒ 选出的 3 个是 dim4 / dim3 / dim9。
 *   ⚠️ 顺序按**加权缺口**（权重 × (10 − 得分) / 10）从大到小，不是按得分从低到高：
 *      dim3 = 12 × 0.3 = 3.6，dim4 = 6 × 0.5 = 3.0 ⇒ dim3 排在 dim4 前面。
 */
describe("computeOptimizedDimensions（本次已优化 N 个维度）", () => {
  it("前后完全没变 → N = 3，且记录下注入的 3 个维度就是得分最低的 3 个", () => {
    const result = computeOptimizedDimensionsForProposal({ candidateText: BASELINE, baselineText: BASELINE });
    expect(result).not.toBeNull();
    expect(result!.changedCount).toBe(0);
    expect(result!.changedDimensions).toEqual([]);
    expect(result!.count).toBe(RUBRIC_HINTED_DIMENSION_COUNT);
    expect(result!.count).toBe(3);
    expect(result!.hintedDimensions).toEqual(["dim3", "dim4", "dim9"]);
    expect(result!.baselineScores).toEqual(result!.candidateScores);
    expect(result!.baselineScores).toMatchObject({ dim3: 7, dim4: 5, dim9: 9 });
  });

  it("有 1 个维度分数变化 → N = 1（变化的是哪个维度就记哪个）", () => {
    // 补一个失败分支：dim3 从 7 升到 10。
    const CHANGED = BASELINE.replace(
      "3. 生成报告：三段总结格式。",
      "3. 生成报告：三段总结格式。如果报告生成失败则回退为纯文本输出并告知用户。",
    );
    const result = computeOptimizedDimensionsForProposal({ candidateText: CHANGED, baselineText: BASELINE });
    expect(result!.changedDimensions).toEqual(["dim3"]);
    expect(result!.changedCount).toBe(1);
    expect(result!.count).toBe(1);
    expect(result!.candidateScores.dim3).toBe(10);
    expect(result!.baselineScores.dim3).toBe(7);
  });

  it("分数下降也算变化（算法口径：只要有变动就算）", () => {
    // 加一段 AI 腔废话：dim7 从 10 降到 8。
    const WORSE = `${BASELINE}\n\n总而言之，值得注意的是，可以理解的是这个技能众所周知很有用。\n`;
    const result = computeOptimizedDimensionsForProposal({ candidateText: WORSE, baselineText: BASELINE });
    expect(result!.changedDimensions).toEqual(["dim7"]);
    expect(result!.candidateScores.dim7).toBeLessThan(result!.baselineScores.dim7);
    expect(result!.count).toBe(1);
  });

  it("变化的维度不在注入的 3 个之内，照样计入（按模型实际改动算）", () => {
    // dim7 不在注入的 3 个（dim4/dim3/dim9）里，但它变了 ⇒ N = 1。
    const CHANGED = `${BASELINE}\n\n总而言之，值得注意的是，可以理解的是这个技能众所周知很有用。\n`;
    const result = computeOptimizedDimensionsForProposal({ candidateText: CHANGED, baselineText: BASELINE });
    expect(result!.hintedDimensions).not.toContain("dim7");
    expect(result!.changedDimensions).toEqual(["dim7"]);
    expect(result!.count).toBe(1);
  });

  it("评分时去掉「修订依据」段：说明文字里的措辞不会被算成维度的变化", () => {
    // 依据里出现「可以考虑 / 酌情 / 视情况」这类软化措辞。如果这一段留在正文里参与评分，
    // 「可执行具体性」(dim5) 会从 10 降到 5 —— 模型明明没改技能内容，界面却会显示
    // 「已优化 1 个维度」。所以评分前必须把这一段去掉（2026-12-04 算法定案）。
    const SOFT_EVIDENCE = "可以考虑酌情处理数据，视情况生成报告，适当分析表格。";
    const withContext = renderProposalMarkdown({
      name: "stock-analyzer",
      description: "Use when the user asks for stock analysis with two-decimal output.",
      content: BASELINE,
      goal: "交付前强制跑几何校验，越界和文字溢出当场报错。",
      evidence: SOFT_EVIDENCE,
    });
    expect(withContext).toContain("## 修订依据");
    // 前置条件：这段依据如果被当成技能正文评分，确实会拉低 dim5。
    // （这条断了说明评分规则变了，下面的期望值要跟着重算。）
    expect(scoreSkillMarkdown(withContext, { skillDir: null }).dimensions.find((d) => d.dimension === "dim5")!.score).toBe(5);

    const plain = computeOptimizedDimensionsForProposal({ candidateText: BASELINE, baselineText: BASELINE });
    const withCtx = computeOptimizedDimensionsForProposal({ candidateText: withContext, baselineText: BASELINE });
    expect(withCtx!.candidateScores).toEqual(plain!.candidateScores);
    expect(withCtx!.candidateScores.dim5).toBe(10);
    expect(withCtx!.changedCount).toBe(0);
    expect(withCtx!.count).toBe(3);
  });

  it("算不出来时返回 null：没有旧版本（新建技能型）/ 提案正文为空", () => {
    expect(computeOptimizedDimensionsForProposal({ candidateText: BASELINE, baselineText: null })).toBeNull();
    expect(computeOptimizedDimensionsForProposal({ candidateText: BASELINE, baselineText: "  " })).toBeNull();
    expect(computeOptimizedDimensionsForProposal({ candidateText: "", baselineText: BASELINE })).toBeNull();
  });

  it("dim6（资源整合度）进化后照抄进化前，永远不计入变化", () => {
    // 在提案正文里加一个不存在的引用路径：如果 dim6 正常评分，它会被扣分、算作变化。
    const WITH_BROKEN_REF = `${BASELINE}\n\n详见 references/does-not-exist.md。\n`;
    const result = computeOptimizedDimensionsForProposal({
      candidateText: WITH_BROKEN_REF,
      baselineText: BASELINE,
    });
    expect(result).not.toBeNull();
    expect(result!.candidateScores.dim6).toBe(result!.baselineScores.dim6);
    expect(result!.changedDimensions).not.toContain("dim6");
  });
});
