import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  closeOpenClawStateDatabaseForTest,
  openOpenClawStateDatabase,
} from "../../state/openclaw-state-db.js";
import {
  createOpenClawTestState,
  type OpenClawTestState,
} from "../../test-utils/openclaw-test-state.js";
import { readConfirmedSkillsBySessionKey } from "./curator.js";
import { buildSkillHistoryScanPrompt } from "./history-scan-prompt.js";

/**
 * 【2026-12-09 算法口径】扫描时提案归属到哪个技能，以**模型真正使用的技能**为准。
 *
 * 现场（Win 测试机）：用 hot-drama-query 问热播榜，提案却被归到内容相近、从未用过的
 * daily-trending —— 原规则让审阅官按「后续动作与哪个技能说明对得上」自己判断。
 *
 * 口径：模型真正使用了技能才算；一段对话真正使用了多个技能时各自参与计数与进化；
 * 没有通过任何技能的使用判定就不计数、不进化；对话没有使用任何技能不给提案。
 */

let testState: OpenClawTestState;

beforeEach(async () => {
  testState = await createOpenClawTestState({
    layout: "state-only",
    prefix: "openclaw-confirmed-skills-",
  });
});

afterEach(async () => {
  closeOpenClawStateDatabaseForTest();
  await testState.cleanup();
});

function seedUsage(params: {
  skillName: string;
  sessionId: string;
  sessionKey: string | null;
  appliedStatus?: string | null;
}): void {
  const database = openOpenClawStateDatabase({ env: testState.env });
  database.db
    .prepare(
      `INSERT INTO skill_usage_sessions (
        skill_file, session_id, first_used_at_ms, last_used_at_ms, agent_id, use_count,
        applied_status, evidence, root_session_id, session_key
      ) VALUES (?, ?, 1000, 1000, 'main', 1, ?, NULL, NULL, ?)`,
    )
    .run(
      `C:\\data\\SKILLs\\${params.skillName}\\SKILL.md`,
      params.sessionId,
      params.appliedStatus ?? null,
      params.sessionKey,
    );
}

const KEY_A = "agent:main:lobsterai:aaaa";
const KEY_B = "agent:main:lobsterai:bbbb";
const KEY_NONE = "agent:main:lobsterai:cccc";

describe("readConfirmedSkillsBySessionKey（每段对话真正使用的技能）", () => {
  it("【本案】只返回通过使用判定的技能：读过但未通过的不算", () => {
    seedUsage({ skillName: "hot-drama-query", sessionId: "s1", sessionKey: KEY_A, appliedStatus: "confirmed" });
    seedUsage({ skillName: "daily-trending", sessionId: "s2", sessionKey: KEY_A, appliedStatus: "read-only" });
    seedUsage({ skillName: "pdf", sessionId: "s3", sessionKey: KEY_A, appliedStatus: null });

    expect(readConfirmedSkillsBySessionKey({ sessionKeys: [KEY_A] }, { env: testState.env })).toEqual(
      new Map([[KEY_A, ["hot-drama-query"]]]),
    );
  });

  it("【算法口径】一段对话真正使用了多个技能 ⇒ 全部返回、各自参与进化", () => {
    seedUsage({ skillName: "docx", sessionId: "s1", sessionKey: KEY_A, appliedStatus: "confirmed" });
    seedUsage({ skillName: "xlsx", sessionId: "s2", sessionKey: KEY_A, appliedStatus: "confirmed" });

    expect(readConfirmedSkillsBySessionKey({ sessionKeys: [KEY_A] }, { env: testState.env })).toEqual(
      new Map([[KEY_A, ["docx", "xlsx"]]]),
    );
  });

  it("同一段对话同一技能有多行（每轮一行）⇒ 按技能去重，只出现一次", () => {
    seedUsage({ skillName: "docx", sessionId: "s1", sessionKey: KEY_A, appliedStatus: "confirmed" });
    seedUsage({ skillName: "docx", sessionId: "s2", sessionKey: KEY_A, appliedStatus: "confirmed" });
    seedUsage({ skillName: "docx", sessionId: "s3", sessionKey: KEY_A, appliedStatus: "confirmed" });

    expect(readConfirmedSkillsBySessionKey({ sessionKeys: [KEY_A] }, { env: testState.env })).toEqual(
      new Map([[KEY_A, ["docx"]]]),
    );
  });

  it("【算法口径】对话没有通过任何技能的使用判定 ⇒ 这段对话不出现在结果里", () => {
    seedUsage({ skillName: "pdf", sessionId: "s1", sessionKey: KEY_NONE, appliedStatus: "read-only" });

    expect(
      readConfirmedSkillsBySessionKey({ sessionKeys: [KEY_NONE] }, { env: testState.env }).size,
    ).toBe(0);
  });

  it("只查指定的对话，别的对话的记录不混进来", () => {
    seedUsage({ skillName: "docx", sessionId: "s1", sessionKey: KEY_A, appliedStatus: "confirmed" });
    seedUsage({ skillName: "xlsx", sessionId: "s2", sessionKey: KEY_B, appliedStatus: "confirmed" });

    expect(readConfirmedSkillsBySessionKey({ sessionKeys: [KEY_A] }, { env: testState.env })).toEqual(
      new Map([[KEY_A, ["docx"]]]),
    );
  });

  it("没有传对话编号 ⇒ 返回空结果（不发查询）", () => {
    expect(readConfirmedSkillsBySessionKey({ sessionKeys: [] }, { env: testState.env }).size).toBe(0);
  });
});

describe("buildSkillHistoryScanPrompt（提案归属以实际使用的技能为准）", () => {
  const session = (overrides: Record<string, unknown> = {}) => ({
    instanceId: "i-1",
    sessionKey: KEY_A,
    updatedAt: "2026-12-09T01:00:00.000Z",
    modelIterations: 3,
    transcript: "[user]\\n写一首诗",
    ...overrides,
  });

  it("给出了实际使用的技能 ⇒ 每段对话开头写明，并启用新归属规则", () => {
    const prompt = buildSkillHistoryScanPrompt({
      sessions: [session({ confirmedSkillKeys: ["hot-drama-query"] })],
    });
    expect(prompt).toContain(
      "Skills actually used in this session (confirmed by usage tracking; proposals may only target these): hot-drama-query",
    );
    expect(prompt).toContain("Do not re-judge it from the transcript.");
    expect(prompt).toContain("even one with a similar description");
    expect(prompt).toContain("each of them counts separately");
    expect(prompt).toContain("is NONE used no skill");
    // 旧规则不再出现（它要求审阅官按后续动作自己判断）
    expect(prompt).not.toContain("attribute usage only to the skill that actually governed the work");
  });

  it("【算法口径】一段对话用了多个技能 ⇒ 全部列出", () => {
    const prompt = buildSkillHistoryScanPrompt({
      sessions: [session({ confirmedSkillKeys: ["docx", "xlsx"] })],
    });
    expect(prompt).toContain("proposals may only target these): docx, xlsx");
  });

  it("【算法口径】对话没有使用任何技能 ⇒ 写明 NONE", () => {
    const prompt = buildSkillHistoryScanPrompt({
      sessions: [session({ confirmedSkillKeys: [] })],
    });
    expect(prompt).toContain("proposals may only target these): NONE");
  });

  it("没有给出实际使用的技能 ⇒ 提示词与改动前一致（保留原归属规则）", () => {
    const prompt = buildSkillHistoryScanPrompt({ sessions: [session()] });
    expect(prompt).not.toContain("Skills actually used in this session");
    expect(prompt).toContain("attribute usage only to the skill that actually governed the work");
    expect(prompt).not.toContain("Do not re-judge it from the transcript.");
  });

  it("只要有一段对话给出了实际使用的技能，就整体启用新规则", () => {
    const prompt = buildSkillHistoryScanPrompt({
      sessions: [session(), session({ instanceId: "i-2", confirmedSkillKeys: ["docx"] })],
    });
    expect(prompt).toContain("Do not re-judge it from the transcript.");
  });
});
