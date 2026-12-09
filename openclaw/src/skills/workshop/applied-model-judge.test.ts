import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  APPLIED_JUDGE_MAX_REPLY_CHARS,
  APPLIED_JUDGE_MAX_SKILL_CHARS,
  APPLIED_JUDGE_OUTPUT_TOOL_CHARS,
  appliedVerdictToStatus,
  buildAppliedJudgePrompt,
  extractReplyText,
  extractToolCalls,
  parseAppliedVerdicts,
  renderToolSteps,
  resolveSkillReadAnchorOrdinal,
  sliceToolStepsAfterAnchor,
  summarizeToolArguments,
  type AppliedJudgeSkill,
  type AppliedJudgeToolCall,
  type AppliedJudgeToolStep,
} from "./applied-model-judge.js";

describe("extractToolCalls", () => {
  it("按出现顺序抽取 toolCall 块，跳过对话文本与 thinking", () => {
    const calls = extractToolCalls([
      { role: "user", content: "请生成报告" },
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "internal" },
          { type: "text", text: "我先读技能" },
          { type: "toolCall", name: "read", arguments: { path: "/w/skills/a/SKILL.md" } },
        ],
      },
      { role: "toolResult", content: [{ type: "text", text: "ok" }] },
      {
        role: "assistant",
        content: [{ type: "toolCall", name: "write", arguments: { path: "r.md" } }],
      },
    ]);
    expect(calls.map((call) => call.toolName)).toEqual(["read", "write"]);
    expect(calls.map((call) => call.ordinal)).toEqual([1, 2]);
  });

  it("容忍畸形消息与非数组内容", () => {
    expect(extractToolCalls([null, 42, { role: "assistant", content: "text" }])).toEqual([]);
  });

  it("工具名缺失时记 unknown", () => {
    const calls = extractToolCalls([
      { role: "assistant", content: [{ type: "toolCall", arguments: {} }] },
    ]);
    expect(calls[0]?.toolName).toBe("unknown");
  });
});

describe("resolveSkillReadAnchorOrdinal", () => {
  const calls = extractToolCalls([
    {
      role: "assistant",
      content: [{ type: "toolCall", name: "read", arguments: { path: "/w/skills/a/SKILL.md" } }],
    },
    {
      role: "assistant",
      content: [{ type: "toolCall", name: "read", arguments: { path: "/w/skills/b/SKILL.md" } }],
    },
    {
      role: "assistant",
      content: [{ type: "toolCall", name: "read", arguments: { path: "/w/skills/a/SKILL.md" } }],
    },
  ]);

  it("取第一个 read 的序号（重读不覆盖）", () => {
    expect(resolveSkillReadAnchorOrdinal(calls, "/w/skills/a/SKILL.md")).toBe(1);
  });

  it("不同技能各自锚点", () => {
    expect(resolveSkillReadAnchorOrdinal(calls, "/w/skills/b/SKILL.md")).toBe(2);
  });

  it("没读过返回 undefined", () => {
    expect(resolveSkillReadAnchorOrdinal(calls, "/w/skills/c/SKILL.md")).toBeUndefined();
  });

  it("缺少 skillFile 或 path 参数时返回 undefined", () => {
    expect(resolveSkillReadAnchorOrdinal(calls, undefined)).toBeUndefined();
    expect(
      resolveSkillReadAnchorOrdinal(
        [{ ordinal: 1, toolName: "read", args: { notPath: "x" } }],
        "/w/x/SKILL.md",
      ),
    ).toBeUndefined();
  });

  it("非 read 工具不参与锚点匹配", () => {
    expect(
      resolveSkillReadAnchorOrdinal(
        [{ ordinal: 1, toolName: "write", args: { path: "/w/skills/a/SKILL.md" } }],
        "/w/skills/a/SKILL.md",
      ),
    ).toBeUndefined();
  });
});

/**
 * 【2026-12-07 回归】锚点比对口径与记账侧对齐。
 *
 * 现象（Win 测试机）：技能被 read 之后记账成功，判定却因 `noReadAnchor` 跳过，
 * 使用记录永久停在未判定，工坊「已审阅」数不再增长。
 *
 * 成因：同一个技能文件有两条等价路径 —— 技能根目录下的真实路径，以及工作区里的
 * 链接路径（产品把 `<workspace>/skills` 链到技能根目录）。记账侧两种都认，判定侧
 * 此前只做字符串全等。这里用真实目录 + 链接复现同一结构。
 */
describe("resolveSkillReadAnchorOrdinal（链接路径 / ~ 路径 / 盘符大小写）", () => {
  let tmpRoot = "";
  let realSkillFile = "";
  let linkedSkillFile = "";

  beforeEach(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), "applied-judge-anchor-"));
    const skillsRoot = join(tmpRoot, "SKILLs");
    const skillDir = join(skillsRoot, "demo-skill");
    mkdirSync(skillDir, { recursive: true });
    realSkillFile = join(skillDir, "SKILL.md");
    writeFileSync(realSkillFile, "# demo\n");
    const workspaceSkills = join(tmpRoot, "workspace-main", "skills");
    mkdirSync(dirname(workspaceSkills), { recursive: true });
    symlinkSync(skillsRoot, workspaceSkills, process.platform === "win32" ? "junction" : "dir");
    linkedSkillFile = join(workspaceSkills, "demo-skill", "SKILL.md");
  });

  afterEach(() => {
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  const readCall = (path: string): AppliedJudgeToolCall => ({ ordinal: 1, toolName: "read", args: { path } });

  it("登记真实路径、模型读链接路径 ⇒ 能找到锚点", () => {
    expect(resolveSkillReadAnchorOrdinal([readCall(linkedSkillFile)], realSkillFile)).toBe(1);
  });

  it("登记链接路径、模型读真实路径 ⇒ 能找到锚点", () => {
    expect(resolveSkillReadAnchorOrdinal([readCall(realSkillFile)], linkedSkillFile)).toBe(1);
  });

  it("把分隔符换成另一种写法（正斜杠 / 反斜杠）仍然算同一个文件", () => {
    const flipped = process.platform === "win32"
      ? linkedSkillFile.replace(/\\/g, "/")
      : linkedSkillFile;
    expect(resolveSkillReadAnchorOrdinal([readCall(flipped)], realSkillFile)).toBe(1);
  });

  it("模型写 ~/… 形态 ⇒ 展开后能找到锚点", () => {
    expect(realSkillFile.startsWith(homedir())).toBe(true);
    const tildePath = `~${realSkillFile.slice(homedir().length)}`;
    expect(resolveSkillReadAnchorOrdinal([readCall(tildePath)], linkedSkillFile)).toBe(1);
  });

  it("盘符大小写不同（Windows）仍然算同一个文件", () => {
    if (process.platform !== "win32") {
      return;
    }
    const upperDrive = (value: string): string =>
      `${value[0]?.toUpperCase()}${value.slice(1)}`;
    const lowerDrive = (value: string): string =>
      `${value[0]?.toLowerCase()}${value.slice(1)}`;
    expect(
      resolveSkillReadAnchorOrdinal([readCall(upperDrive(linkedSkillFile))], lowerDrive(realSkillFile)),
    ).toBe(1);
  });

  it("【反例】不同技能文件不能因为都在链接目录下而误判成同一个", () => {
    const other = join(dirname(realSkillFile), "..", "other-skill", "SKILL.md");
    mkdirSync(dirname(other), { recursive: true });
    writeFileSync(other, "# other\n");
    expect(resolveSkillReadAnchorOrdinal([readCall(other)], realSkillFile)).toBeUndefined();
  });
});

describe("renderToolSteps", () => {
  it("产出类工具参数截断", () => {
    const steps = renderToolSteps([
      {
        ordinal: 1,
        toolName: "write",
        args: { path: "r.md", content: "z".repeat(APPLIED_JUDGE_OUTPUT_TOOL_CHARS + 10) },
      },
    ]);
    expect(steps[0]?.argumentsSummary.length).toBeLessThan(APPLIED_JUDGE_OUTPUT_TOOL_CHARS + 60);
  });
});

describe("sliceToolStepsAfterAnchor", () => {
  const steps: AppliedJudgeToolStep[] = [
    { ordinal: 1, toolName: "read", argumentsSummary: '{"path":"a"}' },
    { ordinal: 2, toolName: "bash", argumentsSummary: '{"command":"x"}' },
    { ordinal: 3, toolName: "write", argumentsSummary: '{"path":"b"}' },
  ];

  it("只保留锚点之后的调用", () => {
    expect(sliceToolStepsAfterAnchor(steps, 1).map((s) => s.ordinal)).toEqual([2, 3]);
  });

  it("锚点之后没有调用时返回空数组", () => {
    expect(sliceToolStepsAfterAnchor(steps, 3)).toEqual([]);
  });

  it("锚点为 0 时全量返回（read 就在第一步的退化情形）", () => {
    expect(sliceToolStepsAfterAnchor(steps, 0).map((s) => s.ordinal)).toEqual([1, 2, 3]);
  });
});

describe("buildAppliedJudgePrompt", () => {
  const skill = (
    skillKey: string,
    content = "body",
  ): AppliedJudgeSkill & { toolSteps: AppliedJudgeToolStep[] } => ({
    skillKey,
    skillName: skillKey,
    skillContent: content,
    readAnchorOrdinal: 1,
    toolSteps: [],
  });

  it("多技能拼在一次请求里，且包含各自的序列块", () => {
    const prompt = buildAppliedJudgePrompt({
      skills: [
        {
          ...skill("alpha"),
          toolSteps: [{ ordinal: 4, toolName: "bash", argumentsSummary: "{}" }],
        },
        { ...skill("beta"), toolSteps: [] },
      ],
    });
    expect(prompt).toContain("技能 1：alpha 正文");
    expect(prompt).toContain("技能 2：beta 正文");
    expect(prompt).toContain("[call #4] bash {}");
    expect(prompt).toContain("[no tool calls after the skill read]");
  });

  it("输出格式要求逐技能一行，key 原样照抄", () => {
    const prompt = buildAppliedJudgePrompt({ skills: [skill("alpha"), skill("beta")] });
    expect(prompt).toContain("alpha: { applied | read-only }");
    expect(prompt).toContain("beta: { applied | read-only }");
  });

  it("超长 SKILL.md 按上限截断", () => {
    const prompt = buildAppliedJudgePrompt({
      skills: [skill("huge", "x".repeat(APPLIED_JUDGE_MAX_SKILL_CHARS + 500))],
    });
    expect(prompt).toContain("x".repeat(APPLIED_JUDGE_MAX_SKILL_CHARS));
    expect(prompt).not.toContain("x".repeat(APPLIED_JUDGE_MAX_SKILL_CHARS + 1));
  });

  /**
   * 【2026-12-09 算法口径】读取技能后没有工具调用的技能，用模型回复作为判定依据。
   * 现场：诗词技能读完 SKILL.md 直接作答，判定输入恒为
   * `[no tool calls after the skill read]`，8 次使用全部被判 read-only。
   */
  describe("回复文本作为判定依据（读取后无工具调用）", () => {
    const REPLY = "| 版本 | 体裁 | 押韵 |\n| A 主推 | 七绝 | 平水韵「七阳」 |";
    const withTools: AppliedJudgeSkill & { toolSteps: AppliedJudgeToolStep[] } = {
      ...skill("beta"),
      toolSteps: [{ ordinal: 3, toolName: "web_search", argumentsSummary: "{}" }],
    };

    it("读取后无工具调用：回复文本与对应判定说明都进 prompt", () => {
      const prompt = buildAppliedJudgePrompt({
        skills: [skill("poetry-autogen")],
        replyText: REPLY,
      });
      expect(prompt).toContain("===== 模型回复");
      expect(prompt).toContain(REPLY);
      expect(prompt).toContain("[no tool calls after the skill read]");
      expect(prompt).toContain("以「模型回复」代替工具调用来判断");
    });

    it("【反例】所有技能都有工具调用：不放入回复文本，也不加判定说明", () => {
      const prompt = buildAppliedJudgePrompt({ skills: [withTools], replyText: REPLY });
      expect(prompt).not.toContain("===== 模型回复");
      expect(prompt).not.toContain(REPLY);
      expect(prompt).not.toContain("以「模型回复」代替工具调用来判断");
    });

    it("没有传回复文本时：prompt 与改动前一致（不出现回复块与判定说明）", () => {
      const prompt = buildAppliedJudgePrompt({ skills: [skill("poetry-autogen")] });
      expect(prompt).not.toContain("===== 模型回复");
      expect(prompt).not.toContain("以「模型回复」代替工具调用来判断");
    });

    it("传入空白回复：等同于没有回复", () => {
      const prompt = buildAppliedJudgePrompt({
        skills: [skill("poetry-autogen")],
        replyText: "   \n  ",
      });
      expect(prompt).not.toContain("===== 模型回复");
    });

    it("超长回复按上限截断", () => {
      const long = "诗".repeat(APPLIED_JUDGE_MAX_REPLY_CHARS + 500);
      const prompt = buildAppliedJudgePrompt({
        skills: [skill("poetry-autogen")],
        replyText: long,
      });
      expect(prompt).toContain("诗".repeat(APPLIED_JUDGE_MAX_REPLY_CHARS));
      expect(prompt).not.toContain("诗".repeat(APPLIED_JUDGE_MAX_REPLY_CHARS + 1));
    });

    it("多个技能里只要有一个读取后无工具调用，回复文本就会进 prompt", () => {
      const prompt = buildAppliedJudgePrompt({
        skills: [withTools, skill("poetry-autogen")],
        replyText: REPLY,
      });
      expect(prompt).toContain("===== 模型回复");
    });
  });
});

describe("extractReplyText", () => {
  it("按顺序拼接 assistant 的 text 块，跳过工具调用与思考过程", () => {
    const text = extractReplyText([
      { role: "user", content: [{ type: "text", text: "写一首诗" }] },
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "先想韵脚" },
          { type: "toolCall", name: "read", arguments: { path: "/x/SKILL.md" } },
        ],
      },
      { role: "toolResult", content: [{ type: "text", text: "技能正文" }] },
      {
        role: "assistant",
        content: [
          { type: "text", text: "  第一段回复  " },
          { type: "thinking", thinking: "内部推理不取" },
        ],
      },
      {
        role: "assistant",
        content: [{ type: "text", text: "第二段回复" }],
      },
    ]);
    expect(text).toBe("第一段回复\n\n第二段回复");
  });

  it("字符串形式的 assistant 内容不取（只认 text 块）；没有正文时返回空串", () => {
    expect(extractReplyText([{ role: "assistant", content: "纯字符串" }])).toBe("");
    expect(extractReplyText([])).toBe("");
    expect(
      extractReplyText([{ role: "assistant", content: [{ type: "text", text: "   " }] }]),
    ).toBe("");
  });

  it("text 块不是字符串时跳过", () => {
    expect(
      extractReplyText([
        { role: "assistant", content: [{ type: "text", text: { bad: true } }] },
      ]),
    ).toBe("");
  });
});

describe("parseAppliedVerdicts", () => {
  it("解析标准输出", () => {
    const verdicts = parseAppliedVerdicts(["alpha: applied", "beta: read-only"].join("\n"), [
      "alpha",
      "beta",
    ]);
    expect(verdicts.get("alpha")).toBe("applied");
    expect(verdicts.get("beta")).toBe("read-only");
  });

  it("容错 markdown 强调、引号、列表符号与大小写", () => {
    const verdicts = parseAppliedVerdicts(
      ["- **alpha**: APPLIED", '* "beta": Read-Only', "`gamma` : readonly"].join("\n"),
      ["alpha", "beta", "gamma"],
    );
    expect(verdicts.get("alpha")).toBe("applied");
    expect(verdicts.get("beta")).toBe("read-only");
    expect(verdicts.get("gamma")).toBe("read-only");
  });

  it("容忍花括号与 read only 变体", () => {
    const verdicts = parseAppliedVerdicts("alpha: { applied }\nbeta: read only", ["alpha", "beta"]);
    expect(verdicts.get("alpha")).toBe("applied");
    expect(verdicts.get("beta")).toBe("read-only");
  });

  it("未在输出里出现的技能不出现在结果里（保持 pending）", () => {
    const verdicts = parseAppliedVerdicts("alpha: applied", ["alpha", "beta"]);
    expect(verdicts.has("beta")).toBe(false);
  });

  it("只认白名单内的技能 key，防幻觉", () => {
    const verdicts = parseAppliedVerdicts("invented-skill: applied", ["alpha"]);
    expect(verdicts.size).toBe(0);
  });

  it("空输出与空白名单都返回空", () => {
    expect(parseAppliedVerdicts("", ["alpha"]).size).toBe(0);
    expect(parseAppliedVerdicts("alpha: applied", []).size).toBe(0);
  });

  it("重复行以第一次为准", () => {
    const verdicts = parseAppliedVerdicts("alpha: applied\nalpha: read-only", ["alpha"]);
    expect(verdicts.get("alpha")).toBe("applied");
  });

  it("无法识别的结论不落库", () => {
    const verdicts = parseAppliedVerdicts("alpha: maybe", ["alpha"]);
    expect(verdicts.size).toBe(0);
  });

  it("技能 key 大小写不敏感匹配", () => {
    const verdicts = parseAppliedVerdicts("Alpha: applied", ["alpha"]);
    expect(verdicts.get("alpha")).toBe("applied");
  });
});

describe("summarizeToolArguments", () => {
  it("write 的 content 截到上限", () => {
    const summary = summarizeToolArguments("write", {
      path: "report.md",
      content: "y".repeat(APPLIED_JUDGE_OUTPUT_TOOL_CHARS + 100),
    });
    const parsed = JSON.parse(summary) as { path: string; content: string };
    expect(parsed.path).toBe("report.md");
    expect(parsed.content.length).toBe(APPLIED_JUDGE_OUTPUT_TOOL_CHARS);
  });

  it("edit 的 edits 数组截每条 newText，丢掉 oldText 正文", () => {
    const summary = summarizeToolArguments("edit", {
      path: "a.ts",
      edits: [
        {
          oldText: "old".repeat(100),
          newText: "n".repeat(APPLIED_JUDGE_OUTPUT_TOOL_CHARS + 50),
        },
      ],
    });
    const parsed = JSON.parse(summary) as {
      edits: Array<{ oldTextMatched?: boolean; newText?: string; oldText?: string }>;
    };
    expect(parsed.edits[0]?.oldTextMatched).toBe(true);
    expect(parsed.edits[0]?.oldText).toBeUndefined();
    expect(parsed.edits[0]?.newText?.length).toBe(APPLIED_JUDGE_OUTPUT_TOOL_CHARS);
  });

  it("message 的 content 截到上限", () => {
    const summary = summarizeToolArguments("message", { content: "m".repeat(500) });
    expect((JSON.parse(summary) as { content: string }).content.length).toBe(
      APPLIED_JUDGE_OUTPUT_TOOL_CHARS,
    );
  });

  it("非产出类工具整份参数原样保留", () => {
    const summary = summarizeToolArguments("read", { path: "x.md" });
    expect(JSON.parse(summary)).toEqual({ path: "x.md" });
  });

  it("非对象参数走字符串化兜底", () => {
    expect(summarizeToolArguments("bash", "plain")).toBe('"plain"');
  });
});

describe("appliedVerdictToStatus", () => {
  it("applied → confirmed", () => {
    expect(appliedVerdictToStatus("applied")).toBe("confirmed");
  });

  it("read-only → read-only", () => {
    expect(appliedVerdictToStatus("read-only")).toBe("read-only");
  });
});

describe("产出类工具截取", () => {
  it("write 的 content 截到 200 chars", () => {
    const prompt = buildAppliedJudgePrompt({
      skills: [
        {
          skillKey: "alpha",
          skillName: "alpha",
          skillContent: "body",
          readAnchorOrdinal: 0,
          toolSteps: [
            {
              ordinal: 1,
              toolName: "write",
              argumentsSummary: summarizeToolArguments("write", {
                path: "report.md",
                content: "y".repeat(APPLIED_JUDGE_OUTPUT_TOOL_CHARS + 100),
              }),
            },
          ],
        },
      ],
    });
    expect(prompt).toContain("[call #1] write");
    expect(prompt).not.toContain("y".repeat(APPLIED_JUDGE_OUTPUT_TOOL_CHARS + 1));
  });
});
