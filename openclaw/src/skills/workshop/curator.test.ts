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
  listConfirmedSessionIdsForScope,
  readSkillConfirmedSessionCount,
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

// ⚠️ 历史扫描**已不再**用这个窗口收窄候选范围（2026-10-31 需求方定案：只删
// `resolveScopedSessionIds` 那一步）。这里保留的用例钉的是函数本身的行为契约：
// 明细表（`skill_usage_sessions`，按 (skill_file, session_id) 计次）是这张表唯一的
// 读取实现，删掉就没有可参照的语义。「同一技能在同一会话内的调用次数」这个参数
// 仍然是 `minCallsPerSession`，但生产路径上只由 `readSkillUsageByKey` 传 `1`。
describe("skill usage session window", () => {
  const DAY = 24 * 60 * 60_000;

  async function seed(
    skillFile: string,
    skillKey: string,
    sessionId: string,
    ts: number,
    calls = 1,
  ) {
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
          skill_file, session_id, first_used_at_ms, last_used_at_ms, agent_id, use_count
        ) VALUES (?, ?, ?, ?, 'main', ?)
        ON CONFLICT(skill_file, session_id) DO UPDATE SET
          first_used_at_ms = min(first_used_at_ms, excluded.first_used_at_ms),
          last_used_at_ms = max(last_used_at_ms, excluded.last_used_at_ms),
          use_count = excluded.use_count`,
      )
      .run(skillFile, sessionId, ts, ts, calls);
  }

  // 明细表是 lazy additive，老库上可能压根不存在。缺表必须降级成「没有明细」，
  // 让调用方退回全量枚举 —— 抛错会让整枪扫描直接失败。
  it("reports no detail when the table is absent", async () => {
    expect(
      readSkillUsageSessionWindow({ minCallsPerSession: 10 }, { env: testState.env }),
    ).toEqual({
      sessionIds: new Set(),
      eligibleSkillKeys: new Set(),
      sessionCountsByKey: new Map(),
      hasDetail: false,
    });
  });

  // 核心新口径：达标看的是「同一会话内的调用次数」，不是「有几个会话碰过」。
  it("keeps only sessions that called one skill enough times in that same session", async () => {
    const now = 10 * DAY;
    const eligible = testState.path("skills", "pptx", "SKILL.md");
    const thin = testState.path("skills", "weather", "SKILL.md");
    // pptx 在 s1 里调了 10 次 ⇒ 达标；s2 只调了 9 次 ⇒ 不达标。
    await seed(eligible, "pptx", "s1", now, 10);
    await seed(eligible, "pptx", "s2", now, 9);
    // weather 在 s3 调了 3 次、s4 调了 3 次、s5 调了 3 次：跨会话合起来 9 次也不达标。
    for (const sessionId of ["s3", "s4", "s5"]) {
      await seed(thin, "weather", sessionId, now, 3);
    }
    // s6 同时碰过达标与不达标技能：因为 pptx 达标，s6 要留下。
    await seed(thin, "weather", "s6", now, 1);
    await seed(eligible, "pptx", "s6", now, 10);

    const window = readSkillUsageSessionWindow(
      { minCallsPerSession: 10, sinceMs: now - DAY },
      { env: testState.env },
    );

    expect(window.hasDetail).toBe(true);
    expect([...window.eligibleSkillKeys]).toEqual(["pptx"]);
    expect([...window.sessionIds].toSorted()).toEqual(["s1", "s6"]);
    // 会话数照旧报出来（含未达标的）：提示词侧要按「几段对话支撑」报数，与次数门槛无关。
    expect([...window.sessionCountsByKey]).toEqual([
      ["pptx", 3],
      ["weather", 4],
    ]);
  });

  // 「有没有明细」和「窗口内有没有行」是两回事：表里有数据、但都在窗口之外时，
  // 新口径下就是零候选，不能降级成全量扫描（否则天数窗口形同虚设）。
  it("returns an empty window but still reports detail when usage predates the window", async () => {
    const file = testState.path("skills", "pptx", "SKILL.md");
    for (const sessionId of ["old1", "old2", "old3"]) {
      await seed(file, "pptx", sessionId, 1_000, 20);
    }

    const window = readSkillUsageSessionWindow(
      { minCallsPerSession: 10, sinceMs: 10 * DAY },
      { env: testState.env },
    );

    expect(window.hasDetail).toBe(true);
    expect(window.sessionIds.size).toBe(0);
    expect(window.eligibleSkillKeys.size).toBe(0);
  });

  // 恰好在门槛上达标、差一次不达标 —— 这是「10 次」这个数字唯一的硬边界。
  it("treats exactly the threshold as eligible", async () => {
    const file = testState.path("skills", "xlsx", "SKILL.md");
    await seed(file, "xlsx", "exact", 5_000, 10);
    await seed(file, "xlsx", "one-short", 5_000, 9);

    const window = readSkillUsageSessionWindow(
      { minCallsPerSession: 10, sinceMs: 0 },
      { env: testState.env },
    );

    expect([...window.sessionIds]).toEqual(["exact"]);
    expect([...window.eligibleSkillKeys]).toEqual(["xlsx"]);
  });

  // 旧口径（≥3 个不同会话）已作废：三个会话各调 1 次，一条都不该进来。
  it("does not let many separate sessions substitute for repeat calls", async () => {
    const file = testState.path("skills", "pdf", "SKILL.md");
    for (const sessionId of ["s1", "s2", "s3", "s4", "s5"]) {
      await seed(file, "pdf", sessionId, 5_000, 2);
    }

    const window = readSkillUsageSessionWindow(
      { minCallsPerSession: 10, sinceMs: 0 },
      { env: testState.env },
    );

    expect([...window.sessionIds]).toEqual([]);
    expect([...window.eligibleSkillKeys]).toEqual([]);
  });

  // 同一个技能会横跨多行 skill_file（开发态/workspace/vendor 副本），
  // 次数按规范化后的 skill_key 聚合，不能按 file 各算各的。
  it("aggregates the same skill across multiple skill files", async () => {
    // 三行各 4 次、同一个会话 ⇒ 合计 12 次，达标。
    await seed(testState.path("skills", "pdf", "SKILL.md"), "pdf", "s1", 5_000, 4);
    await seed(testState.path("vendor", "pdf", "SKILL.md"), "pdf", "s1", 5_000, 4);
    await seed(testState.path("workspace", "pdf", "SKILL.md"), "pdf", "s1", 5_000, 4);

    const window = readSkillUsageSessionWindow(
      { minCallsPerSession: 10, sinceMs: 0 },
      { env: testState.env },
    );

    expect([...window.eligibleSkillKeys]).toEqual(["pdf"]);
    expect([...window.sessionIds]).toEqual(["s1"]);
    // 会话数仍按去重后的会话算，三行同会话只算 1。
    expect([...window.sessionCountsByKey]).toEqual([["pdf", 1]]);
  });

  // `use_count` 是 10-31 才加的列，老行补列后是 NULL。有行即说明至少调过 1 次，
  // 读侧按 1 兜底；不能为了凑门槛凭空放大。
  it("treats a null use_count row as a single call", async () => {
    const file = testState.path("skills", "pdf", "SKILL.md");
    await seed(file, "pdf", "legacy", 5_000, 1);
    openOpenClawStateDatabase({ env: testState.env }).db
      .prepare("UPDATE skill_usage_sessions SET use_count = NULL WHERE session_id = 'legacy'")
      .run();

    expect(
      [...readSkillUsageSessionWindow({ minCallsPerSession: 2 }, { env: testState.env }).sessionIds],
    ).toEqual([]);
    expect(
      [...readSkillUsageSessionWindow({ minCallsPerSession: 1 }, { env: testState.env }).sessionIds],
    ).toEqual(["legacy"]);
  });

  // 2026-10-30：提示词侧必须和准入侧用同一个窗口。否则清单会写「被 12 个会话读过」，
  // 而实际只放进 2 个会话 —— 审阅官据此提的提案全是无据的。
  // 注意提示词侧数的**始终是会话数**，不跟准入门槛一起改成次数。
  it("counts only in-window sessions for the prompt threshold", async () => {
    const file = testState.path("skills", "pptx", "SKILL.md");
    // 两个窗口内会话 + 一个窗口外会话：累计 3（够老门槛），窗口内只有 2。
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
    // 带窗口 ⇒ 只数窗口内。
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

// ---------------------------------------------------------------------------
// 1118（算法口径答复）：reject 也推进计数窗口。
// 语义：这批证据已经看过并给出了结论（采纳或拒绝），之后的进化从该时刻起
// 重新计数。防「rejected 不动窗口 ⇒ 计数仍 ≥3 ⇒ 下个 tick 再触发 ⇒ 再出提案
// ⇒ 再 reject」的无限循环（每 tick 烧一次完整模型 run）。
// ---------------------------------------------------------------------------
describe("confirmed count window advances on reject (1118 算法口径)", () => {
  const DAY = 24 * 60 * 60_000;

  function seedConfirmed(
    skillFile: string,
    sessionId: string,
    ts: number,
    rootSessionId?: string,
  ) {
    const database = openOpenClawStateDatabase({ env: testState.env });
    ensureSkillUsageSessionsSchema(database.db);
    database.db
      .prepare(
        `INSERT INTO skill_usage_sessions (
          skill_file, session_id, first_used_at_ms, last_used_at_ms, agent_id, use_count,
          applied_status, root_session_id
        ) VALUES (?, ?, ?, ?, 'main', 1, 'confirmed', ?)`,
      )
      .run(skillFile, sessionId, ts, ts, rootSessionId ?? null);
  }

  function seedTerminalProposal(
    skillFile: string,
    proposalId: string,
    status: "applied" | "rejected",
    terminalAt: string,
  ) {
    const skillDir = skillFile.replace(/[\/]SKILL\.md$/, "");
    const now = new Date(terminalAt).toISOString();
    const record = {
      schema: "openclaw.skill-workshop.proposal.v1",
      id: proposalId,
      kind: "update",
      status,
      title: "demo",
      description: "demo",
      createdAt: now,
      updatedAt: now,
      draftHash: "hash",
      draftFile: "PROPOSAL.md",
      target: { skillName: "demo", skillKey: "demo", skillDir, skillFile },
      scan: {},
      ...(status === "rejected" ? { rejectedAt: terminalAt } : {}),
    };
    openOpenClawStateDatabase({ env: testState.env }).db
      .prepare(
        `INSERT INTO skill_workshop_proposals (
          proposal_id, record_json, workspace_dir, kind, status,
          created_at, updated_at, draft_hash${status === "applied" ? ", applied_at" : ""}
        ) VALUES (?, ?, ?, 'update', ?, ?, ?, 'hash'${status === "applied" ? ", ?" : ""})`,
      )
      .run(
        proposalId,
        JSON.stringify(record),
        skillDir,
        status,
        now,
        now,
        ...(status === "applied" ? [terminalAt] : []),
      );
  }

  it("reject 后旧会话不计入窗口，需重新积累 confirmed", () => {
    const file = testState.path("skills", "rejectdemo", "SKILL.md");
    const rejectAt = new Date("2026-11-18T10:00:00Z").getTime();
    // 3 个 confirmed 会话都在 reject 之前 —— 窗口推进后一个都不数。
    seedConfirmed(file, "s1", rejectAt - 3 * DAY);
    seedConfirmed(file, "s2", rejectAt - 2 * DAY);
    seedConfirmed(file, "s3", rejectAt - DAY);
    seedTerminalProposal(
      file,
      "demo-rejected-1",
      "rejected",
      new Date(rejectAt).toISOString(),
    );

    expect(readSkillConfirmedSessionCount({ skillFile: file }, { env: testState.env })).toBe(0);
  });

  it("reject 之后新增的 confirmed 会话照常计数", () => {
    const file = testState.path("skills", "rejectdemo2", "SKILL.md");
    const rejectAt = new Date("2026-11-18T10:00:00Z").getTime();
    seedConfirmed(file, "old1", rejectAt - DAY);
    seedTerminalProposal(
      file,
      "demo-rejected-2",
      "rejected",
      new Date(rejectAt).toISOString(),
    );
    // reject 之后攒了 3 个新 confirmed 会话 → 计数 = 3（可再触发）。
    seedConfirmed(file, "new1", rejectAt + DAY);
    seedConfirmed(file, "new2", rejectAt + 2 * DAY);
    seedConfirmed(file, "new3", rejectAt + 3 * DAY);

    expect(readSkillConfirmedSessionCount({ skillFile: file }, { env: testState.env })).toBe(3);
  });

  it("无提案终态时保持全量计数（旧行为）", () => {
    const file = testState.path("skills", "rejectdemo3", "SKILL.md");
    seedConfirmed(file, "s1", 10 * DAY);
    seedConfirmed(file, "s2", 10 * DAY);
    seedConfirmed(file, "s3", 10 * DAY);

    expect(readSkillConfirmedSessionCount({ skillFile: file }, { env: testState.env })).toBe(3);
  });
});


// ---------------------------------------------------------------------------
// 1118（算法口径答复）：按族去重——同一逻辑对话（主 + 子 agent）只计 1 次。
// 族键 = COALESCE(root_session_id, session_id)；root 缺失的行自成族。
// ---------------------------------------------------------------------------
describe("confirmed count dedupes by session family (1118 算法口径)", () => {
  const DAY = 24 * 60 * 60_000;

  function seed(skillFile: string, sessionId: string, ts: number, rootSessionId?: string) {
    const database = openOpenClawStateDatabase({ env: testState.env });
    ensureSkillUsageSessionsSchema(database.db);
    database.db
      .prepare(
        `INSERT INTO skill_usage_sessions (
          skill_file, session_id, first_used_at_ms, last_used_at_ms, agent_id, use_count,
          applied_status, root_session_id
        ) VALUES (?, ?, ?, ?, 'main', 1, 'confirmed', ?)`,
      )
      .run(skillFile, sessionId, ts, ts, rootSessionId ?? null);
  }

  it("主会话 + 其子 agent 用同一技能 → 只计 1 次", () => {
    const file = testState.path("skills", "familydemo", "SKILL.md");
    // 主会话 s-main（root 列 NULL，自成根）+ 两个子（root=s-main）→ 一个族。
    seed(file, "s-main", 10 * DAY);
    seed(file, "s-child-1", 10 * DAY, "s-main");
    seed(file, "s-child-2", 10 * DAY + 1, "s-main");

    expect(readSkillConfirmedSessionCount({ skillFile: file }, { env: testState.env })).toBe(1);
  });

  it("三个不同族的会话 → 计 3 次（可触发）", () => {
    const file = testState.path("skills", "familydemo2", "SKILL.md");
    seed(file, "f1-main", 10 * DAY);
    seed(file, "f1-child", 10 * DAY, "f1-main");
    seed(file, "f2-main", 10 * DAY + 1);
    seed(file, "f3-main", 10 * DAY + 2);

    expect(readSkillConfirmedSessionCount({ skillFile: file }, { env: testState.env })).toBe(3);
  });

  it("无 lineage 的独立会话各自成族（cron 孤儿 run 语义）", () => {
    const file = testState.path("skills", "familydemo3", "SKILL.md");
    // 三个 run 各自没有 root（root 列 NULL）→ COALESCE 回退自身 id → 3 个族。
    seed(file, "cron-run-1", 10 * DAY);
    seed(file, "cron-run-2", 10 * DAY + 1);
    seed(file, "cron-run-3", 10 * DAY + 2);

    expect(readSkillConfirmedSessionCount({ skillFile: file }, { env: testState.env })).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// 2026-11-20（单一链路）：历史扫描候选的 confirmed 门槛——过杆技能的
// confirmed 会话（两种键形态）才进审阅池；明细表缺失返回 null。
// ---------------------------------------------------------------------------
describe("listConfirmedSessionIdsForScope (单一链路候选门槛)", () => {
  const DAY = 24 * 60 * 60_000;

  function seedConfirmed(skillFile: string, sessionId: string, ts: number, rootSessionId?: string) {
    const database = openOpenClawStateDatabase({ env: testState.env });
    ensureSkillUsageSessionsSchema(database.db);
    database.db
      .prepare(
        `INSERT INTO skill_usage_sessions (
          skill_file, session_id, first_used_at_ms, last_used_at_ms, agent_id, use_count,
          applied_status, root_session_id
        ) VALUES (?, ?, ?, ?, 'main', 1, 'confirmed', ?)`,
      )
      .run(skillFile, sessionId, ts, ts, rootSessionId ?? null);
  }

  it("过杆技能（confirmed≥3）的会话进集合，两种键形态都收录", () => {
    const file = testState.path("skills", "gated-skill", "SKILL.md");
    // 三个 confirmed 会话（族去重后=3 → 达标）。root 各自成族。
    for (const [i, sid] of ["g1", "g2", "g3"].entries()) {
      seedConfirmed(file, sid, (10 + i) * DAY, `root-${sid}`);
    }
    const ids = listConfirmedSessionIdsForScope({ agentId: "main", env: testState.env });
    expect(ids).not.toBeNull();
    expect(ids!.has("g1")).toBe(true);
    expect(ids!.has("g2")).toBe(true);
    expect(ids!.has("g3")).toBe(true);
  });

  it("未达标技能（confirmed<3）的会话不进集合", () => {
    const file = testState.path("skills", "cold-skill", "SKILL.md");
    seedConfirmed(file, "c1", 10 * DAY);
    seedConfirmed(file, "c2", 10 * DAY);
    const ids = listConfirmedSessionIdsForScope({ agentId: "main", env: testState.env });
    expect(ids).not.toBeNull();
    expect(ids!.has("c1")).toBe(false);
    expect(ids!.has("c2")).toBe(false);
  });

  it("明细表缺失返回 null（调用方按无候选处理）", () => {
    const database = openOpenClawStateDatabase({ env: testState.env });
    database.db.exec("DROP TABLE IF EXISTS skill_usage_sessions");
    expect(listConfirmedSessionIdsForScope({ agentId: "main", env: testState.env })).toBeNull();
  });
});
