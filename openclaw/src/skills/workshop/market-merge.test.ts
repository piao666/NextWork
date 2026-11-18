import { describe, expect, it } from "vitest";
import { buildMarketMergePrompt, stripMarkdownFence } from "./market-merge.js";

describe("buildMarketMergePrompt", () => {
  const params = {
    skillKey: "daily-brief",
    localContent: "---\nname: daily-brief\n---\n\n# 本地\n\n自进化加的步骤\n",
    marketContent: "---\nname: daily-brief\n---\n\n# 市场\n\n上游新增的步骤\n",
  };

  it("同时包含本地与市场版本", () => {
    const prompt = buildMarketMergePrompt(params);
    expect(prompt).toContain("自进化加的步骤");
    expect(prompt).toContain("上游新增的步骤");
  });

  it("明确三方融合规则", () => {
    const prompt = buildMarketMergePrompt(params);
    expect(prompt).toContain("本地独有的段");
    expect(prompt).toContain("市场新增的段");
    expect(prompt).toContain("冲突段");
  });

  it("要求只输出 SKILL.md 全文、不要围栏", () => {
    const prompt = buildMarketMergePrompt(params);
    expect(prompt).toContain("只输出融合后的完整 SKILL.md 全文");
    expect(prompt).toContain("不要用 ``` 代码围栏包裹");
  });

  it("带上技能 key", () => {
    expect(buildMarketMergePrompt(params)).toContain("daily-brief");
  });
});

describe("stripMarkdownFence", () => {
  it("剥掉 markdown 围栏", () => {
    expect(stripMarkdownFence("```markdown\n# 标题\n内容\n```")).toBe("# 标题\n内容");
  });

  it("剥掉无语言标记的围栏", () => {
    expect(stripMarkdownFence("```\n# 标题\n```")).toBe("# 标题");
  });

  it("没有围栏时原样返回（去首尾空白）", () => {
    expect(stripMarkdownFence("\n# 标题\n\n")).toBe("# 标题");
  });

  it("围栏外的多余文本保留（只剥完整包住的那种）", () => {
    const input = "```markdown\n# 标题\n```\n\n补充说明";
    expect(stripMarkdownFence(input)).toBe(input.trim());
  });
});
