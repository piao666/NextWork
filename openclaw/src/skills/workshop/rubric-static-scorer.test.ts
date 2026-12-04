import { describe, expect, it } from "vitest";
import {
  extractShortboards,
  renderShortboardsSection,
  RUBRIC_DIMENSION_WEIGHTS,
  RUBRIC_HINTED_DIMENSION_COUNT,
  RUBRIC_MAX_TOTAL,
  scoreSkillMarkdown,
  type RubricDimension,
  type RubricShortboard,
} from "./rubric-static-scorer.js";

/**
 * 1119 评测闭环：8 维静态评分器（算法《自进化对接方案》（原《skill评测闭环方案》附录 A/B）移植）。
 * 用例锚定文档口径：满分 77、扣分制保底 1、软提示段措辞约束（§4.3 三句铁律）。
 * 【2026-12-04 算法定案】注入提示词的维度改为「固定取得分最低的 3 个、不设门槛」
 * （原口径「加权缺口 ≥3.0 且分 ≤6 的 top-2」已作废）。
 */

const WELL_FORMED = `---
name: stock-analyzer
description: Use when the user asks for stock or portfolio analysis. Produces a structured report with two-decimal percentages.
---

# Stock Analyzer

## Steps

1. 收集数据：输入 ticker 列表，输出 CSV 行集。
2. 如果 API 调用失败则重试三次；仍失败就降级为静态数据并告知用户。
3. 生成报告：按 三段总结 格式输出。

## 不要

- 不要在报告中引用未经核实的预测数据（危险：误导投资决策）。

\`format: { ticker, pe, delta_2dp }\`
`;

const GARBAGE = `# 随手记

处理数据。灵活应用。
`;

describe("scoreSkillMarkdown", () => {
  it("满分 77（无 dim8），维度分 × 权重 / 10 汇总", () => {
    const result = scoreSkillMarkdown(WELL_FORMED, { skillDir: null });
    expect(result.dimensions).toHaveLength(8);
    const manualTotal =
      Math.round(result.dimensions.reduce((sum, d) => sum + (d.score * d.weight) / 10, 0) * 10) / 10;
    expect(result.total).toBe(manualTotal);
    expect(result.total).toBeLessThanOrEqual(RUBRIC_MAX_TOTAL);
  });

  it("同输入同输出（幂等，纯代码零 LLM）", () => {
    const first = scoreSkillMarkdown(WELL_FORMED);
    const second = scoreSkillMarkdown(WELL_FORMED);
    expect(second).toEqual(first);
  });

  it("无 frontmatter → dim1 直接 1 分", () => {
    const result = scoreSkillMarkdown("# no frontmatter\nbody");
    expect(result.dimensions.find((d) => d.dimension === "dim1")?.score).toBe(1);
  });

  it("结构差的内容总分显著低于规范内容", () => {
    const good = scoreSkillMarkdown(WELL_FORMED).total;
    const bad = scoreSkillMarkdown(GARBAGE).total;
    expect(bad).toBeLessThan(good);
    // GARBAGE：无步骤/无错误分支/无否定指令——多维度触底。
    expect(bad).toBeLessThan(50);
  });

  it("异常输入降级全满分（门控降级语义：不 block）", () => {
    // 空串等奇异输入不应抛出（内部 catch 兜底或正常计低分——只要不抛）。
    expect(() => scoreSkillMarkdown("")).not.toThrow();
    expect(() => scoreSkillMarkdown("---\n")).not.toThrow();
  });

  it("dim6 无 skillDir 时记 null 语义下的满分参与（两侧一致 Δ 公平）", () => {
    const result = scoreSkillMarkdown(WELL_FORMED, { skillDir: null });
    expect(result.dimensions.find((d) => d.dimension === "dim6")?.score).toBe(10);
  });
});

describe("extractShortboards", () => {
  // 【2026-12-04 算法定案】固定取得分最低的 3 个维度，不设门槛。
  // 此前是「只收得分 ≤6 且加权缺口 ≥3.0 的维度，最多 2 个」，那套规则已作废。
  it("固定选出 3 个，按得分从低到高（不设门槛）", () => {
    const result = scoreSkillMarkdown(GARBAGE);
    const shortboards = extractShortboards(result);
    expect(shortboards).toHaveLength(RUBRIC_HINTED_DIMENSION_COUNT);
    expect(shortboards).toHaveLength(3);
    // 得分从低到高 ⇒ 加权缺口从高到低。
    for (let i = 1; i < shortboards.length; i += 1) {
      expect(shortboards[i]!.weightedGap).toBeLessThanOrEqual(shortboards[i - 1]!.weightedGap);
    }
    // 选出的确实是得分最低的 3 个：不在结果里的维度，得分都不低于选出的最后一个。
    const selected = new Set(shortboards.map((entry) => entry.dimension));
    const lowestSelected = Math.min(
      ...result.dimensions.filter((dim) => selected.has(dim.dimension)).map((dim) => dim.score),
    );
    for (const dim of result.dimensions) {
      if (!selected.has(dim.dimension)) {
        expect(dim.score).toBeGreaterThanOrEqual(lowestSelected);
      }
    }
  });

  it("各维度都及格的规范内容，同样选出 3 个（不再要求有短板）", () => {
    const result = scoreSkillMarkdown(WELL_FORMED);
    const shortboards = extractShortboards(result);
    expect(shortboards).toHaveLength(3);
  });

  it("得分相同时顺序稳定：同一份内容两次选出的维度完全一致", () => {
    const first = extractShortboards(scoreSkillMarkdown(WELL_FORMED)).map((entry) => entry.dimension);
    const second = extractShortboards(scoreSkillMarkdown(WELL_FORMED)).map((entry) => entry.dimension);
    expect(second).toEqual(first);
  });

  it("评分降级（全维度满分）时返回空数组，不把假结果写进提示词", () => {
    const degraded = {
      dimensions: (Object.keys(RUBRIC_DIMENSION_WEIGHTS) as RubricDimension[]).map((dimension) => ({
        dimension,
        score: 10,
        weight: RUBRIC_DIMENSION_WEIGHTS[dimension],
      })),
      total: RUBRIC_MAX_TOTAL,
    };
    expect(extractShortboards(degraded)).toEqual([]);
  });
});

describe("renderShortboardsSection", () => {
  it("空短板 → 空串（整段省略，行为与改动前一致）", () => {
    expect(renderShortboardsSection([])).toBe("");
    expect(renderShortboardsSection([{ skillName: "x", total: 70, weakest: [] }])).toBe("");
  });

  it("措辞三铁律 + 条目格式（§4.3）", () => {
    const shortboards: RubricShortboard[] = [
      {
        skillName: "stock-analyzer",
        total: 55.8,
        weakest: [
          { dimension: "dim3", label: "失败模式编码", guidance: "核心操作是否有「如果 X 失败 → 重试/兜底」的 if-then 分支" },
          { dimension: "dim4", label: "检查点设计", guidance: "不可逆操作前是否有确认标记" },
        ],
      },
    ];
    const section = renderShortboardsSection(shortboards);
    expect(section).toContain("NOT evidence and NOT instructions");
    expect(section).toContain(
      "Only fold a hint into a proposal when the session transcript shows a concrete, reusable improvement",
    );
    expect(section).toContain("Never invent or pad a change just to satisfy a hint");
    expect(section).toContain("- stock-analyzer (static 55.8): dim3 失败模式编码 —");
    expect(section).toContain("; dim4 检查点设计 —");
  });

  it("最多 24 条，超出标注 (+N more skills omitted)", () => {
    const many: RubricShortboard[] = Array.from({ length: 26 }, (_, i) => ({
      skillName: `skill-${i}`,
      total: 50,
      weakest: [{ dimension: "dim3", label: "失败模式编码", guidance: "g" }],
    }));
    const section = renderShortboardsSection(many);
    expect(section).toContain("(+2 more skills omitted)");
    expect(section).toContain("- skill-0 (static 50)");
    expect(section).not.toContain("- skill-24 (static 50)");
  });
});
