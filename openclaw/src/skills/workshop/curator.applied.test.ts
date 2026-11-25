import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  closeOpenClawStateDatabaseForTest,
  openOpenClawStateDatabase,
} from "../../state/openclaw-state-db.js";
import {
  createOpenClawTestState,
  type OpenClawTestState,
} from "../../test-utils/openclaw-test-state.js";
import {
  isSkillEvolutionTriggered,
  readSkillConfirmedSessionCount,
  SKILL_COLD_START_USE_COUNT_THRESHOLD,
  SKILL_CONFIRMED_SESSION_THRESHOLD,
  writeSkillUsageAppliedVerdicts,
} from "./curator.js";

let testState: OpenClawTestState;

beforeEach(async () => {
  testState = await createOpenClawTestState({
    layout: "state-only",
    prefix: "openclaw-applied-verdict-",
  });
});

afterEach(async () => {
  closeOpenClawStateDatabaseForTest();
  await testState.cleanup();
});

function seedSession(params: {
  skillFile: string;
  sessionId: string;
  appliedStatus?: string | null;
  lastUsedAtMs?: number;
  sessionKey?: string | null;
}): void {
  const database = openOpenClawStateDatabase({ env: testState.env });
  database.db
    .prepare(
      `INSERT INTO skill_usage_sessions (
        skill_file, session_id, first_used_at_ms, last_used_at_ms, agent_id, use_count,
        applied_status, evidence, root_session_id, session_key
      ) VALUES (?, ?, ?, ?, 'main', 1, ?, NULL, NULL, ?)`,
    )
    .run(
      params.skillFile,
      params.sessionId,
      params.lastUsedAtMs ?? 1_000,
      params.lastUsedAtMs ?? 1_000,
      params.appliedStatus ?? null,
      params.sessionKey ?? null,
    );
}

function seedUsageCount(skillFile: string, useCount: number): void {
  const database = openOpenClawStateDatabase({ env: testState.env });
  database.db
    .prepare(
      `INSERT INTO skill_usage (
        skill_file, skill_key, skill_name, skill_source,
        first_used_at_ms, last_used_at_ms, use_count, last_agent_id
      ) VALUES (?, 'daily-brief', 'Daily Brief', 'workspace', 1, 1, ?, 'main')`,
    )
    .run(skillFile, useCount);
}

function seedAppliedProposal(params: {
  skillFile: string;
  proposalId: string;
  appliedAtMs: number;
}): void {
  const database = openOpenClawStateDatabase({ env: testState.env });
  const appliedAt = new Date(params.appliedAtMs).toISOString();
  const record = {
    schema: "openclaw.skill-workshop.proposal.v1",
    id: params.proposalId,
    kind: "update",
    status: "applied",
    title: "daily-brief",
    description: "每日简报",
    createdAt: appliedAt,
    updatedAt: appliedAt,
    draftHash: "hash",
    draftFile: "PROPOSAL.md",
    target: {
      skillName: "daily-brief",
      skillKey: "daily-brief",
      skillDir: params.skillFile.replace(/[\\/]SKILL\.md$/, ""),
      skillFile: params.skillFile,
    },
    scan: {},
  };
  database.db
    .prepare(
      `INSERT INTO skill_workshop_proposals (
        proposal_id, record_json, workspace_dir, kind, status,
        created_at, updated_at, draft_hash, applied_at
      ) VALUES (?, ?, '/workspace', 'update', 'applied', ?, ?, 'hash', ?)`,
    )
    .run(params.proposalId, JSON.stringify(record), appliedAt, appliedAt, appliedAt);
}

describe("writeSkillUsageAppliedVerdicts", () => {
  it("把 confirmed / read-only 写进 applied_status", () => {
    const skillFile = testState.path("skills", "daily-brief", "SKILL.md");
    seedSession({ skillFile, sessionId: "s1" });
    seedSession({ skillFile, sessionId: "s2" });

    const written = writeSkillUsageAppliedVerdicts(
      {
        verdicts: [
          {
            skillFile,
            sessionId: "s1",
            status: "confirmed",
            evidence: '{"verdict":"applied"}',
            rootSessionId: "root-1",
          },
          { skillFile, sessionId: "s2", status: "read-only", evidence: '{"verdict":"read-only"}' },
        ],
      },
      { env: testState.env },
    );
    expect(written).toBe(2);

    const database = openOpenClawStateDatabase({ env: testState.env });
    expect(
      database.db
        .prepare(
          "SELECT session_id, applied_status, evidence, root_session_id FROM skill_usage_sessions ORDER BY session_id",
        )
        .all(),
    ).toEqual([
      {
        session_id: "s1",
        applied_status: "confirmed",
        evidence: '{"verdict":"applied"}',
        root_session_id: "root-1",
      },
      {
        session_id: "s2",
        applied_status: "read-only",
        evidence: '{"verdict":"read-only"}',
        root_session_id: null,
      },
    ]);
  });

  it("单向翻转：已判定的行不会被第二次覆盖", () => {
    const skillFile = testState.path("skills", "daily-brief", "SKILL.md");
    seedSession({ skillFile, sessionId: "s1" });

    writeSkillUsageAppliedVerdicts(
      { verdicts: [{ skillFile, sessionId: "s1", status: "confirmed", evidence: "first" }] },
      { env: testState.env },
    );
    const written = writeSkillUsageAppliedVerdicts(
      { verdicts: [{ skillFile, sessionId: "s1", status: "read-only", evidence: "second" }] },
      { env: testState.env },
    );
    expect(written).toBe(0);

    const database = openOpenClawStateDatabase({ env: testState.env });
    expect(
      database.db
        .prepare(
          "SELECT applied_status, evidence FROM skill_usage_sessions WHERE session_id = 's1'",
        )
        .get(),
    ).toEqual({ applied_status: "confirmed", evidence: "first" });
  });

  it("空数组与空 sessionId 都安全返回", () => {
    expect(writeSkillUsageAppliedVerdicts({ verdicts: [] }, { env: testState.env })).toBe(0);
    expect(
      writeSkillUsageAppliedVerdicts(
        {
          verdicts: [
            {
              skillFile: testState.path("skills", "x", "SKILL.md"),
              sessionId: "  ",
              status: "confirmed",
              evidence: "e",
            },
          ],
        },
        { env: testState.env },
      ),
    ).toBe(0);
  });
});

describe("readSkillConfirmedSessionCount", () => {
  it("只数 confirmed，未判定与 read-only 都不计入", () => {
    const skillFile = testState.path("skills", "daily-brief", "SKILL.md");
    seedSession({ skillFile, sessionId: "s1", appliedStatus: "confirmed" });
    seedSession({ skillFile, sessionId: "s2", appliedStatus: "confirmed" });
    seedSession({ skillFile, sessionId: "s3", appliedStatus: "read-only" });
    seedSession({ skillFile, sessionId: "s4" });

    expect(readSkillConfirmedSessionCount({ skillFile }, { env: testState.env })).toBe(2);
  });

  it("窗口按 last_applied_at 收窄：之前的 confirmed 不计入", () => {
    const skillFile = testState.path("skills", "daily-brief", "SKILL.md");
    seedSession({
      skillFile,
      sessionId: "old",
      appliedStatus: "confirmed",
      lastUsedAtMs: 1_000,
    });
    seedSession({
      skillFile,
      sessionId: "new",
      appliedStatus: "confirmed",
      lastUsedAtMs: 10_000,
    });
    seedAppliedProposal({ skillFile, proposalId: "daily-brief-p1", appliedAtMs: 5_000 });

    expect(readSkillConfirmedSessionCount({ skillFile }, { env: testState.env })).toBe(1);
  });

  it("没有 applied 提案时窗口不设限", () => {
    const skillFile = testState.path("skills", "daily-brief", "SKILL.md");
    seedSession({
      skillFile,
      sessionId: "old",
      appliedStatus: "confirmed",
      lastUsedAtMs: 1_000,
    });
    expect(readSkillConfirmedSessionCount({ skillFile }, { env: testState.env })).toBe(1);
  });

  it("缺表时返回 0", () => {
    const database = openOpenClawStateDatabase({ env: testState.env });
    database.db.exec("DROP TABLE IF EXISTS skill_usage_sessions");
    expect(
      readSkillConfirmedSessionCount(
        { skillFile: testState.path("skills", "x", "SKILL.md") },
        { env: testState.env },
      ),
    ).toBe(0);
  });
});

describe("isSkillEvolutionTriggered", () => {
  it("confirmed 会话数达到 3 即触发", () => {
    const skillFile = testState.path("skills", "daily-brief", "SKILL.md");
    for (const sessionId of ["s1", "s2", "s3"]) {
      seedSession({ skillFile, sessionId, appliedStatus: "confirmed" });
    }
    expect(isSkillEvolutionTriggered({ skillFile }, { env: testState.env })).toEqual({
      triggered: true,
      basis: "confirmed",
      value: SKILL_CONFIRMED_SESSION_THRESHOLD,
    });
  });

  it("已有 confirmed 行时，只有 2 个会话不触发（不再回退 read 口径）", () => {
    const skillFile = testState.path("skills", "daily-brief", "SKILL.md");
    seedSession({ skillFile, sessionId: "s1", appliedStatus: "confirmed" });
    seedSession({ skillFile, sessionId: "s2", appliedStatus: "confirmed" });
    seedUsageCount(skillFile, 100);
    expect(isSkillEvolutionTriggered({ skillFile }, { env: testState.env })).toEqual({
      triggered: false,
      basis: "confirmed",
      value: 2,
    });
  });

  it("冷启动：一行 confirmed 都没有时回退到 use_count >= 5", () => {
    const skillFile = testState.path("skills", "daily-brief", "SKILL.md");
    seedUsageCount(skillFile, SKILL_COLD_START_USE_COUNT_THRESHOLD);
    expect(isSkillEvolutionTriggered({ skillFile }, { env: testState.env })).toEqual({
      triggered: true,
      basis: "cold-start",
      value: SKILL_COLD_START_USE_COUNT_THRESHOLD,
    });
  });

  it("冷启动 use_count 不足 5 时不触发", () => {
    const skillFile = testState.path("skills", "daily-brief", "SKILL.md");
    seedUsageCount(skillFile, SKILL_COLD_START_USE_COUNT_THRESHOLD - 1);
    expect(isSkillEvolutionTriggered({ skillFile }, { env: testState.env }).triggered).toBe(false);
  });

  it("read-only 行不算 confirmed 行，仍走冷启动兜底", () => {
    const skillFile = testState.path("skills", "daily-brief", "SKILL.md");
    seedSession({ skillFile, sessionId: "s1", appliedStatus: "read-only" });
    seedUsageCount(skillFile, 1);
    expect(isSkillEvolutionTriggered({ skillFile }, { env: testState.env })).toEqual({
      triggered: false,
      basis: "cold-start",
      value: 1,
    });
  });
});
