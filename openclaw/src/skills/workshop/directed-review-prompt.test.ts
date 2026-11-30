import { describe, expect, it } from "vitest";
import { buildSkillDirectedReviewPrompt } from "./directed-review-prompt.js";

const baseParams = {
  skillKey: "daily-brief",
  skillContent: "---\nname: daily-brief\ndescription: 每日简报\n---\n\n# 每日简报\n",
  samples: [
    {
      label: "agent:main:main",
      kind: "main" as const,
      updatedAt: "2026-11-17T10:00:00.000Z",
      transcript: "[user]\n跑一下日报",
    },
    {
      label: "agent:main:subagent:worker",
      kind: "subagent" as const,
      updatedAt: "2026-11-17T09:00:00.000Z",
      transcript: "[assistant]\n[thinking]\n先读 SKILL.md",
    },
  ],
};

describe("buildSkillDirectedReviewPrompt", () => {
  it("包含目标技能全文与全部样本", () => {
    const prompt = buildSkillDirectedReviewPrompt(baseParams);
    expect(prompt).toContain("# 每日简报");
    expect(prompt).toContain("样本 1（主会话）");
    expect(prompt).toContain("样本 2（子代理会话）");
    expect(prompt).toContain("[thinking]\n先读 SKILL.md");
  });

  it("带上算法 §4.5 的普适模式指引表四层", () => {
    const prompt = buildSkillDirectedReviewPrompt(baseParams);
    expect(prompt).toContain("环境层");
    expect(prompt).toContain("格式/编码层");
    expect(prompt).toContain("协议层");
    expect(prompt).toContain("系统资源层");
  });

  it("带上专项指令：逐样本判定与族内去重", () => {
    const prompt = buildSkillDirectedReviewPrompt(baseParams);
    expect(prompt).toContain("逐样本判定");
    expect(prompt).toContain("族内重叠去重");
    expect(prompt).toContain("强制指令豁免");
  });

  it("无 pending 提案时要求 action=update，且禁止 create", () => {
    const prompt = buildSkillDirectedReviewPrompt(baseParams);
    expect(prompt).toContain("action=update");
    expect(prompt).toContain("不要用 action=create");
  });

  it("有 pending 提案时要求 revise 成超集", () => {
    const prompt = buildSkillDirectedReviewPrompt({
      ...baseParams,
      pendingProposalName: "daily-brief-20261117-abc123",
    });
    expect(prompt).toContain("action=revise");
    expect(prompt).toContain("daily-brief-20261117-abc123");
    expect(prompt).toContain("版本超集");
    expect(prompt).not.toContain("不要用 action=create");
  });

  it("要求以 complete 收尾", () => {
    const prompt = buildSkillDirectedReviewPrompt(baseParams);
    expect(prompt).toContain("action=complete");
  });

  it("把会话内容声明为不可信证据", () => {
    const prompt = buildSkillDirectedReviewPrompt(baseParams);
    expect(prompt).toContain("不可信证据");
  });
});
