import fs from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  emitDiagnosticEvent,
  emitTrustedSkillUsedDiagnosticEvent,
  resetDiagnosticEventsForTest,
  waitForDiagnosticEventsDrained,
} from "../../infra/diagnostic-events.js";
import {
  closeOpenClawStateDatabaseForTest,
  openOpenClawStateDatabase,
} from "../../state/openclaw-state-db.js";
import { ensureSkillUsageSessionsSchema } from "../../state/openclaw-state-db-schema-additive.js";
import {
  createOpenClawTestState,
  type OpenClawTestState,
} from "../../test-utils/openclaw-test-state.js";
import {
  getSkillCuratorStatus,
  readSkillUsageByKey,
  readSkillUsageSessionWindow,
  registerSkillUsageTracking,
} from "./curator.js";
import { applySkillProposal, proposeCreateSkill } from "./service.js";

let testState: OpenClawTestState;

beforeEach(async () => {
  resetDiagnosticEventsForTest();
  testState = await createOpenClawTestState({
    layout: "state-only",
    prefix: "openclaw-skill-curator-",
  });
});

afterEach(async () => {
  resetDiagnosticEventsForTest();
  vi.restoreAllMocks();
  closeOpenClawStateDatabaseForTest();
  await testState.cleanup();
});

describe("skill curator usage tracking", () => {
  it("persists trusted skill usage by absolute file identity and increments repeated use", async () => {
    const database = openOpenClawStateDatabase({ env: testState.env });
    const skillFile = testState.path("skills", "daily-brief", "SKILL.md");
    const unregister = registerSkillUsageTracking({ env: testState.env });
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    const event = {
      type: "skill.used",
      skillName: "Daily Brief",
      skillSource: "workspace",
      activation: "read",
      agentId: "first-agent",
    } as const;

    emitTrustedSkillUsedDiagnosticEvent(event, { skillUsage: { skillFile } });
    await waitForDiagnosticEventsDrained();

    expect(
      database.db
        .prepare(
          "SELECT first_used_at_ms, last_used_at_ms, use_count, last_agent_id FROM skill_usage WHERE skill_file = ?",
        )
        .get(skillFile),
    ).toEqual({
      first_used_at_ms: 1_000,
      last_used_at_ms: 1_000,
      use_count: 1,
      last_agent_id: "first-agent",
    });

    now.mockReturnValue(2_000);
    emitTrustedSkillUsedDiagnosticEvent(
      { ...event, agentId: "second-agent" },
      { skillUsage: { skillFile } },
    );
    emitTrustedSkillUsedDiagnosticEvent(event, {
      skillUsage: { skillFile: "skills/relative/SKILL.md" },
    });
    emitDiagnosticEvent({ ...event, skillName: "Untrusted Skill" });
    await waitForDiagnosticEventsDrained();

    expect(
      database.db
        .prepare(
          "SELECT first_used_at_ms, last_used_at_ms, use_count, last_agent_id FROM skill_usage WHERE skill_file = ?",
        )
        .get(skillFile),
    ).toEqual({
      first_used_at_ms: 1_000,
      last_used_at_ms: 2_000,
      use_count: 2,
      last_agent_id: "second-agent",
    });
    expect(database.db.prepare("SELECT count(*) AS count FROM skill_usage").get()).toEqual({
      count: 1,
    });

    now.mockReturnValue(500);
    emitTrustedSkillUsedDiagnosticEvent(
      { ...event, agentId: "earlier-agent" },
      { skillUsage: { skillFile } },
    );
    await waitForDiagnosticEventsDrained();
    expect(
      database.db
        .prepare(
          "SELECT first_used_at_ms, last_used_at_ms, use_count, last_agent_id FROM skill_usage WHERE skill_file = ?",
        )
        .get(skillFile),
    ).toEqual({
      first_used_at_ms: 500,
      last_used_at_ms: 2_000,
      use_count: 3,
      last_agent_id: "second-agent",
    });

    unregister();
    emitTrustedSkillUsedDiagnosticEvent(event, { skillUsage: { skillFile } });
    await waitForDiagnosticEventsDrained();
    expect(
      database.db.prepare("SELECT use_count FROM skill_usage WHERE skill_file = ?").get(skillFile),
    ).toEqual({ use_count: 3 });
  });

  // 2026-10-27 需求方口径：门槛数的是「多少个会话真的读过它」，同一个会话里读十遍
  // 也只算**一次触发**。老行没有会话维度（session_count 是 NULL），第一次被新事件碰到时
  // 要拿累计读次数垫底，否则改口径当天会把已经在门槛上的技能全部打回原形。
  it("counts one trigger per session and seeds legacy rows from their raw read count", async () => {
    const database = openOpenClawStateDatabase({ env: testState.env });
    const skillFile = testState.path("skills", "daily-brief", "SKILL.md");
    database.db
      .prepare(
        `INSERT INTO skill_usage (
          skill_file, skill_key, skill_name, skill_source,
          first_used_at_ms, last_used_at_ms, use_count, last_agent_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(skillFile, "daily-brief", "Daily Brief", "workspace", 1_000, 1_000, 7, "main");
    const unregister = registerSkillUsageTracking({ env: testState.env });
    const readCounters = () =>
      database.db
        .prepare("SELECT use_count, session_count, last_session_id FROM skill_usage WHERE skill_file = ?")
        .get(skillFile);
    const emit = (sessionId: string, ts: number) => {
      vi.spyOn(Date, "now").mockReturnValue(ts);
      emitTrustedSkillUsedDiagnosticEvent(
        {
          type: "skill.used",
          skillName: "Daily Brief",
          skillSource: "workspace",
          activation: "read",
          agentId: "main",
          sessionId,
        },
        { skillUsage: { skillFile } },
      );
    };

    // 老行第一次被新事件碰到：会话数拿 7 垫底（那些会话早就数过），不凭空 +1。
    emit("session-a", 2_000);
    await waitForDiagnosticEventsDrained();
    expect(readCounters()).toEqual({
      use_count: 8,
      session_count: 7,
      last_session_id: "session-a",
    });

    // 同一会话再读一遍：读次数涨，会话数不动。
    emit("session-a", 3_000);
    await waitForDiagnosticEventsDrained();
    expect(readCounters()).toEqual({
      use_count: 9,
      session_count: 7,
      last_session_id: "session-a",
    });

    // 换了新会话才算新的一次触发。
    emit("session-b", 4_000);
    await waitForDiagnosticEventsDrained();
    expect(readCounters()).toEqual({
      use_count: 10,
      session_count: 8,
      last_session_id: "session-b",
    });

    // 门槛读的是会话数，不是读次数。
    expect(readSkillUsageByKey({ env: testState.env }).get("daily-brief")).toMatchObject({
      sessionCount: 8,
    });

    unregister();
  });

  // 老库补列之前留下的行（session_count 为 NULL）必须仍然按累计读次数参与门槛，
  // 否则这次改口径等于当场把现有达标技能清零。
  it("falls back to the raw read count for rows that never recorded a session", async () => {
    const database = openOpenClawStateDatabase({ env: testState.env });
    const skillFile = testState.path("skills", "legacy", "SKILL.md");
    database.db
      .prepare(
        `INSERT INTO skill_usage (
          skill_file, skill_key, skill_name, skill_source,
          first_used_at_ms, last_used_at_ms, use_count, last_agent_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(skillFile, "legacy-skill", "Legacy Skill", "workspace", 1_000, 1_000, 4, "main");

    expect(readSkillUsageByKey({ env: testState.env }).get("legacy-skill")).toEqual({
      skillDirectories: ["legacy"],
      sessionCount: 4,
    });
  });

  it("reports live usage for existing applied workshop skills and excludes missing files", async () => {
    const proposal = await proposeCreateSkill({
      workspaceDir: testState.workspaceDir,
      env: testState.env,
      name: "Daily Brief",
      description: "Prepare a daily briefing",
      content: "# Daily Brief\nPrepare the daily briefing.\n",
    });
    const applied = await applySkillProposal({
      workspaceDir: testState.workspaceDir,
      env: testState.env,
      proposalId: proposal.record.id,
      expectedRevisionHash: proposal.revisionHash,
    });
    const skillFile = proposal.record.target.skillFile;
    const database = openOpenClawStateDatabase({ env: testState.env });
    database.db
      .prepare(
        `INSERT INTO skill_usage (
          skill_file, skill_key, skill_name, skill_source,
          first_used_at_ms, last_used_at_ms, use_count, last_agent_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(skillFile, "daily-brief", "Daily Brief", "workspace", 1_000, 2_000, 3, "main");

    expect(getSkillCuratorStatus({ env: testState.env })).toMatchObject({
      counts: { active: 1, stale: 0, archived: 0 },
      overlaps: [],
      skills: [
        {
          skillFile,
          skillKey: "daily-brief",
          skillName: "Daily Brief",
          state: "active",
          pinned: false,
          createdAtMs: Date.parse(applied.record.appliedAt!),
          stateChangedAtMs: Date.parse(applied.record.appliedAt!),
          lastUsedAtMs: 2_000,
          useCount: 3,
          archivedReason: null,
        },
      ],
    });

    await fs.unlink(skillFile);
    expect(getSkillCuratorStatus({ env: testState.env })).toMatchObject({
      counts: { active: 0, stale: 0, archived: 0 },
      skills: [],
      overlaps: [],
    });
  });
});

// 2026-10-30 需求方口径：历史扫描只分析「选定的天数窗口内、被 ≥3 个会话调用过的技能」
// 所对应的那些会话。明细表就是这条反查的唯一来源，所以这里把边界逐个钉住。
describe("skill usage session window", () => {
  const DAY = 24 * 60 * 60_000;

  async function seed(skillFile: string, skillKey: string, sessionId: string, ts: number) {
    const database = openOpenClawStateDatabase({ env: testState.env });
    database.db
      .prepare(
        `INSERT INTO skill_usage (
          skill_file, skill_key, skill_name, skill_source,
          first_used_at_ms, last_used_at_ms, use_count, last_agent_id
        ) VALUES (?, ?, ?, ?, ?, ?, 1, 'main')
        ON CONFLICT(skill_file) DO NOTHING`,
      )
      .run(skillFile, skillKey, skillKey, "workspace", ts, ts);
    ensureSkillUsageSessionsSchema(database.db);
    database.db
      .prepare(
        `INSERT INTO skill_usage_sessions (
          skill_file, session_id, first_used_at_ms, last_used_at_ms, agent_id
        ) VALUES (?, ?, ?, ?, 'main')
        ON CONFLICT(skill_file, session_id) DO UPDATE SET
          first_used_at_ms = min(first_used_at_ms, excluded.first_used_at_ms),
          last_used_at_ms = max(last_used_at_ms, excluded.last_used_at_ms)`,
      )
      .run(skillFile, sessionId, ts, ts);
  }

  // 明细表是 lazy additive，老库上可能压根不存在。缺表必须降级成「没有明细」，
  // 让调用方退回全量枚举 —— 抛错会让整枪扫描直接失败。
  it("reports no detail when the table is absent", async () => {
    expect(readSkillUsageSessionWindow({ minSessionCount: 3 }, { env: testState.env })).toEqual({
      sessionIds: new Set(),
      eligibleSkillKeys: new Set(),
      sessionCountsByKey: new Map(),
      hasDetail: false,
    });
  });

  it("keeps only sessions that touched a skill clearing the session bar", async () => {
    const now = 10 * DAY;
    const eligible = testState.path("skills", "pptx", "SKILL.md");
    const thin = testState.path("skills", "weather", "SKILL.md");
    // pptx 跨 3 个会话 ⇒ 达标。
    for (const sessionId of ["s1", "s2", "s3"]) {
      await seed(eligible, "pptx", sessionId, now);
    }
    // weather 只有 1 个会话 ⇒ 不达标；s9 只碰过它，必须被排除。
    await seed(thin, "weather", "s9", now);
    // s4 同时碰过达标与不达标技能：因为 pptx 达标，s4 要留下。
    await seed(thin, "weather", "s4", now);
    await seed(eligible, "pptx", "s4", now);

    const window = readSkillUsageSessionWindow(
      { minSessionCount: 3, sinceMs: now - DAY },
      { env: testState.env },
    );

    expect(window.hasDetail).toBe(true);
    expect([...window.eligibleSkillKeys]).toEqual(["pptx"]);
    expect([...window.sessionIds].toSorted()).toEqual(["s1", "s2", "s3", "s4"]);
    // 窗口内每个技能的会话数都要报出来（含未达标的），提示词侧按同一窗口报数才不会打架。
    expect([...window.sessionCountsByKey]).toEqual([
      ["pptx", 4],
      ["weather", 2],
    ]);
  });

  // 「有没有明细」和「窗口内有没有行」是两回事：表里有数据、但都在窗口之外时，
  // 新口径下就是零候选，不能降级成全量扫描（否则天数窗口形同虚设）。
  it("returns an empty window but still reports detail when usage predates the window", async () => {
    const file = testState.path("skills", "pptx", "SKILL.md");
    for (const sessionId of ["old1", "old2", "old3"]) {
      await seed(file, "pptx", sessionId, 1_000);
    }

    const window = readSkillUsageSessionWindow(
      { minSessionCount: 3, sinceMs: 10 * DAY },
      { env: testState.env },
    );

    expect(window.hasDetail).toBe(true);
    expect(window.sessionIds.size).toBe(0);
    expect(window.eligibleSkillKeys.size).toBe(0);
  });

  // 门槛数的是会话数不是读次数：同一会话读十遍仍然只有 1 票。
  it("counts distinct sessions rather than repeat reads", async () => {
    const file = testState.path("skills", "xlsx", "SKILL.md");
    for (let index = 0; index < 10; index += 1) {
      await seed(file, "xlsx", "same-session", 5_000 + index);
    }

    const window = readSkillUsageSessionWindow(
      { minSessionCount: 3, sinceMs: 0 },
      { env: testState.env },
    );

    expect([...window.sessionIds]).toEqual([]);
    expect([...window.eligibleSkillKeys]).toEqual([]);
  });

  // 同一个技能会横跨多行 skill_file（开发态/workspace/vendor 副本），
  // 会话数按规范化后的 skill_key 聚合，不能按 file 各算各的。
  it("aggregates the same skill across multiple skill files", async () => {
    await seed(testState.path("skills", "pdf", "SKILL.md"), "pdf", "s1", 5_000);
    await seed(testState.path("vendor", "pdf", "SKILL.md"), "pdf", "s2", 5_000);
    await seed(testState.path("workspace", "pdf", "SKILL.md"), "pdf", "s3", 5_000);

    const window = readSkillUsageSessionWindow(
      { minSessionCount: 3, sinceMs: 0 },
      { env: testState.env },
    );

    expect([...window.eligibleSkillKeys]).toEqual(["pdf"]);
    expect([...window.sessionIds].toSorted()).toEqual(["s1", "s2", "s3"]);
  });

  // 2026-10-30：提示词侧必须和准入侧用同一个窗口。否则清单会写「被 12 个会话读过」，
  // 而实际只放进 2 个会话 —— 审阅官据此提的提案全是无据的。
  it("counts only in-window sessions for the prompt threshold", async () => {
    const file = testState.path("skills", "pptx", "SKILL.md");
    // 两个窗口内会话 + 一个窗口外会话：累计 3（够门槛），窗口内只有 2（不够）。
    await seed(file, "pptx", "recent-1", 10 * DAY);
    await seed(file, "pptx", "recent-2", 10 * DAY);
    await seed(file, "pptx", "stale", 1_000);
    // `seed` 的 skill_usage 是 ON CONFLICT DO NOTHING，累计列要手工补成 3 才像真库。
    openOpenClawStateDatabase({ env: testState.env }).db
      .prepare("UPDATE skill_usage SET session_count = 3, use_count = 3 WHERE skill_file = ?")
      .run(file);

    // 不带窗口 ⇒ 累计口径（老行为）。
    expect(readSkillUsageByKey({ env: testState.env }).get("pptx")).toMatchObject({
      sessionCount: 3,
    });
    // 带窗口 ⇒ 只数窗口内，2 个会话不到门槛，审阅官那边自然也不会把它列进达标清单。
    expect(
      readSkillUsageByKey({ env: testState.env }, { sinceMs: 10 * DAY - 1 }).get("pptx"),
    ).toMatchObject({ sessionCount: 2 });
  });

  // 明细表还空（升级后第一行都没攒到）时，窗口口径没有事实来源，
  // 必须退回累计数 —— 否则升级当天所有技能会瞬间归零、扫描零产出。
  it("falls back to cumulative counts while the detail table is still empty", async () => {
    const file = testState.path("skills", "pdf", "SKILL.md");
    const database = openOpenClawStateDatabase({ env: testState.env });
    database.db
      .prepare(
        `INSERT INTO skill_usage (
          skill_file, skill_key, skill_name, skill_source,
          first_used_at_ms, last_used_at_ms, use_count, session_count
        ) VALUES (?, ?, ?, ?, 1000, 1000, 5, 5)`,
      )
      .run(file, "pdf", "pdf", "workspace");
    // 只建表、不写行 ⇒ hasDetail 为 false。
    ensureSkillUsageSessionsSchema(database.db);

    expect(
      readSkillUsageByKey({ env: testState.env }, { sinceMs: 10 * DAY }).get("pdf"),
    ).toMatchObject({ sessionCount: 5 });
  });
});
