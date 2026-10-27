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
import {
  createOpenClawTestState,
  type OpenClawTestState,
} from "../../test-utils/openclaw-test-state.js";
import { getSkillCuratorStatus, readSkillUsageByKey, registerSkillUsageTracking } from "./curator.js";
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
