import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  closeOpenClawStateDatabaseForTest,
  openOpenClawStateDatabase,
} from "../../state/openclaw-state-db.js";
import {
  createOpenClawTestState,
  type OpenClawTestState,
} from "../../test-utils/openclaw-test-state.js";
import { listTrackedSkillFiles, listSkillConfirmedSessions } from "./curator.js";
import { listSkillEvolutionCandidates } from "./directed-review-cron.js";

let testState: OpenClawTestState;

beforeEach(async () => {
  testState = await createOpenClawTestState({
    layout: "state-only",
    prefix: "openclaw-directed-review-",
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
  rootSessionId?: string | null;
  evidence?: string | null;
}): void {
  const database = openOpenClawStateDatabase({ env: testState.env });
  database.db
    .prepare(
      `INSERT INTO skill_usage_sessions (
        skill_file, session_id, first_used_at_ms, last_used_at_ms, agent_id, use_count,
        applied_status, evidence, root_session_id, session_key
      ) VALUES (?, ?, ?, ?, 'main', 1, ?, ?, ?, ?)`,
    )
    .run(
      params.skillFile,
      params.sessionId,
      params.lastUsedAtMs ?? 1_000,
      params.lastUsedAtMs ?? 1_000,
      params.appliedStatus ?? null,
      params.evidence ?? null,
      params.rootSessionId ?? null,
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

describe("listTrackedSkillFiles", () => {
  it("去重返回明细表里出现过的技能文件", () => {
    const a = testState.path("skills", "a", "SKILL.md");
    const b = testState.path("skills", "b", "SKILL.md");
    seedSession({ skillFile: a, sessionId: "s1" });
    seedSession({ skillFile: a, sessionId: "s2" });
    seedSession({ skillFile: b, sessionId: "s1" });

    expect(listTrackedSkillFiles({ env: testState.env }).toSorted()).toEqual([a, b].toSorted());
  });

  it("并上只有聚合行、没有明细的老技能（冷启动候选来源）", () => {
    const detailOnly = testState.path("skills", "detail", "SKILL.md");
    const aggregateOnly = testState.path("skills", "aggregate", "SKILL.md");
    seedSession({ skillFile: detailOnly, sessionId: "s1" });
    seedUsageCount(aggregateOnly, 6);
    // 同一个技能两表都有时不重复。
    seedUsageCount(detailOnly, 3);

    expect(listTrackedSkillFiles({ env: testState.env }).toSorted()).toEqual(
      [detailOnly, aggregateOnly].toSorted(),
    );
  });

  it("缺表时返回空数组", () => {
    const database = openOpenClawStateDatabase({ env: testState.env });
    database.db.exec("DROP TABLE IF EXISTS skill_usage_sessions");
    database.db.exec("DROP TABLE IF EXISTS skill_usage");
    expect(listTrackedSkillFiles({ env: testState.env })).toEqual([]);
  });
});

describe("listSkillConfirmedSessions", () => {
  it("只返回 confirmed，按 last_used_at_ms 倒序，带 session_key 与 root_session_id", () => {
    const skillFile = testState.path("skills", "daily-brief", "SKILL.md");
    seedSession({
      skillFile,
      sessionId: "old",
      appliedStatus: "confirmed",
      lastUsedAtMs: 1_000,
      sessionKey: "agent:main:main",
    });
    seedSession({
      skillFile,
      sessionId: "new",
      appliedStatus: "confirmed",
      lastUsedAtMs: 9_000,
      sessionKey: "agent:main:subagent:worker",
      rootSessionId: "agent:main:main",
    });
    seedSession({ skillFile, sessionId: "ro", appliedStatus: "read-only", lastUsedAtMs: 9_500 });
    seedSession({ skillFile, sessionId: "pending", lastUsedAtMs: 9_900 });

    const rows = listSkillConfirmedSessions({ skillFile }, { env: testState.env });
    expect(rows.map((row) => row.sessionId)).toEqual(["new", "old"]);
    expect(rows[0]?.sessionKey).toBe("agent:main:subagent:worker");
    expect(rows[0]?.rootSessionId).toBe("agent:main:main");
  });

  it("limit 生效", () => {
    const skillFile = testState.path("skills", "daily-brief", "SKILL.md");
    for (let index = 0; index < 5; index += 1) {
      seedSession({
        skillFile,
        sessionId: `s${index}`,
        appliedStatus: "confirmed",
        lastUsedAtMs: index * 1_000,
      });
    }
    expect(
      listSkillConfirmedSessions({ skillFile, limit: 2 }, { env: testState.env }),
    ).toHaveLength(2);
  });

  it("sinceMs 收窄窗口", () => {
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
      lastUsedAtMs: 9_000,
    });
    expect(
      listSkillConfirmedSessions({ skillFile, sinceMs: 5_000 }, { env: testState.env }).map(
        (row) => row.sessionId,
      ),
    ).toEqual(["new"]);
  });
});

describe("listSkillEvolutionCandidates", () => {
  it("只返回达标的技能，confirmed 口径排在冷启动前", () => {
    const confirmedSkill = testState.path("skills", "confirmed-one", "SKILL.md");
    const coldSkill = testState.path("skills", "cold-one", "SKILL.md");
    const belowThreshold = testState.path("skills", "below", "SKILL.md");

    for (const sessionId of ["s1", "s2", "s3"]) {
      seedSession({ skillFile: confirmedSkill, sessionId, appliedStatus: "confirmed" });
    }
    seedUsageCount(coldSkill, 6);
    seedSession({ skillFile: belowThreshold, sessionId: "s1", appliedStatus: "read-only" });
    seedUsageCount(belowThreshold, 1);

    const candidates = listSkillEvolutionCandidates({
      agentId: "main",
      config: { agents: { defaults: {} } } as never,
      env: testState.env,
    });
    expect(candidates.map((candidate) => candidate.skillFile)).toEqual([confirmedSkill, coldSkill]);
    expect(candidates[0]?.basis).toBe("confirmed");
    expect(candidates[1]?.basis).toBe("cold-start");
  });

  it("没有任何明细时返回空", () => {
    expect(
      listSkillEvolutionCandidates({
        agentId: "main",
        config: { agents: { defaults: {} } } as never,
        env: testState.env,
      }),
    ).toEqual([]);
  });
});
