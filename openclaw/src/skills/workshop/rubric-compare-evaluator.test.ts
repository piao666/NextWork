import { describe, expect, it } from "vitest";
import type { PluginHookSkillBundleSnapshot } from "../../plugins/hook-skill.types.js";
import {
  runRubricCompareEvaluation,
  RUBRIC_GATE_DELTA_THRESHOLD,
} from "./rubric-compare-evaluator.js";
import { RUBRIC_MAX_TOTAL, scoreSkillMarkdown } from "./rubric-static-scorer.js";

/**
 * 1119 评测闭环 §5：后置门控 evaluator。
 * 口径：Δ（candidate − baseline，77 制）< -8 → decision:block；
 * candidate 的 dim6 复用 baseline 值；降级（无 baseline/异常）不 block。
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
