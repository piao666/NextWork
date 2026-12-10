/**
 * Tests for skill proposal gateway methods and proposal lifecycle responses.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readSkillProposalEvents } from "../../skills/workshop/store-evaluation.js";
import { writeConfigMachineState } from "../../state/config-machine-state.js";
import { openOpenClawStateDatabase } from "../../state/openclaw-state-db.js";
import {
  createOpenClawTestState,
  type OpenClawTestState,
} from "../../test-utils/openclaw-test-state.js";
import { createTrackedTempDirs } from "../../test-utils/tracked-temp-dirs.js";
import { callGatewayHandler } from "./skills.test-helpers.js";

const tempDirs = createTrackedTempDirs();
let testState: OpenClawTestState;
let stateDir = "";

const mocks = vi.hoisted(() => ({
  applySkillProposal: vi.fn(),
  chatSend: vi.fn(),
  evaluateSkillProposal: vi.fn(),
  listSkillProposalEvents: vi.fn(),
  quarantineSkillProposal: vi.fn(),
  rejectSkillProposal: vi.fn(),
  reviseSkillProposal: vi.fn(),
  workspaceDir: "",
}));

vi.mock("../../config/config.js", () => ({
  getRuntimeConfig: () => ({}),
  resetConfigRuntimeState: () => undefined,
  writeConfigFile: vi.fn(),
}));

vi.mock("../../agents/agent-scope.js", () => ({
  listAgentIds: () => ["main"],
  resolveDefaultAgentId: () => "main",
  resolveAgentWorkspaceDir: () => mocks.workspaceDir,
}));

vi.mock("../../skills/lifecycle/clawhub.js", () => ({
  installSkillFromClawHub: vi.fn(),
  readClawHubSkillsLockfileStatusSync: vi.fn(() => ({ kind: "missing" })),
  readLocalSkillCardContentSync: vi.fn(),
  resolveClawHubSkillStatusLinkSync: vi.fn(),
  resolveLocalSkillCardStatusSync: vi.fn(),
  searchSkillsFromClawHub: vi.fn(),
  updateSkillsFromClawHub: vi.fn(),
}));

vi.mock("../../skills/lifecycle/install.js", () => ({
  installSkill: vi.fn(),
}));

vi.mock("../../skills/lifecycle/upload-install.js", () => ({
  installUploadedSkillArchive: vi.fn(),
}));

vi.mock("../../infra/clawhub-skills.js", () => ({
  CLAWHUB_SKILLS_SH_REF_PREFIX: "skills-sh:",
  fetchClawHubSkillDetail: vi.fn(),
}));

vi.mock("../../skills/security/clawhub-verdicts.js", () => ({
  collectClawHubVerdictTargets: vi.fn(() => []),
  fetchOpenClawSkillSecurityVerdicts: vi.fn(),
}));

vi.mock("../../skills/workshop/service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../skills/workshop/service.js")>();
  mocks.applySkillProposal.mockImplementation(actual.applySkillProposal);
  mocks.quarantineSkillProposal.mockImplementation(actual.quarantineSkillProposal);
  mocks.rejectSkillProposal.mockImplementation(actual.rejectSkillProposal);
  mocks.reviseSkillProposal.mockImplementation(actual.reviseSkillProposal);
  return {
    ...actual,
    applySkillProposal: mocks.applySkillProposal,
    evaluateSkillProposal: mocks.evaluateSkillProposal,
    listSkillProposalEvents: mocks.listSkillProposalEvents,
    quarantineSkillProposal: mocks.quarantineSkillProposal,
    rejectSkillProposal: mocks.rejectSkillProposal,
    reviseSkillProposal: mocks.reviseSkillProposal,
  };
});

vi.mock("./chat.js", () => ({
  chatHandlers: {
    "chat.send": mocks.chatSend,
  },
}));

vi.mock("./chat-send-handler.js", () => ({
  handleChatSend: mocks.chatSend,
  handleChatSendWithSkillWorkshopProposalRevision: mocks.chatSend,
}));

const { skillsHandlers } = await import("./skills.js");

function callHandler(method: string, params: Record<string, unknown>) {
  return callGatewayHandler(skillsHandlers, method, params);
}

describe("skills proposal gateway handlers", () => {
  beforeEach(async () => {
    testState = await createOpenClawTestState({
      layout: "state-only",
      prefix: "openclaw-skills-proposals-gateway-state-",
    });
    mocks.chatSend.mockReset();
    mocks.chatSend.mockImplementation(async ({ respond }) => {
      respond(true, { runId: "run-skill-workshop-revision", status: "started" }, undefined);
    });
    mocks.applySkillProposal.mockClear();
    mocks.evaluateSkillProposal.mockReset();
    const evaluation = {
      id: "evaluation-1",
      proposedVersion: "v1",
      draftHash: "a".repeat(64),
      trigger: "manual",
      startedAt: "2026-05-30T00:01:00.000Z",
      completedAt: "2026-05-30T00:01:01.000Z",
      outcomes: [],
    };
    mocks.evaluateSkillProposal.mockResolvedValue({
      record: {
        id: "proposal-1",
        draftFile: "generations/123e4567-e89b-42d3-a456-426614174000/PROPOSAL.md",
        evaluation,
      },
      evaluation,
    });
    mocks.listSkillProposalEvents.mockReset();
    mocks.listSkillProposalEvents.mockResolvedValue({ events: [], nextSequence: 12 });
    mocks.quarantineSkillProposal.mockClear();
    mocks.rejectSkillProposal.mockClear();
    mocks.reviseSkillProposal.mockClear();
    mocks.workspaceDir = await tempDirs.make("openclaw-skills-proposals-gateway-");
    stateDir = testState.stateDir;
  });

  afterEach(async () => {
    await testState.cleanup();
    await tempDirs.cleanup();
  });

  it("creates, lists, inspects, and applies a proposal", async () => {
    const create = await callHandler("skills.proposals.create", {
      name: "Weather Planner",
      description: "Plan around current weather",
      content: "# Weather Planner\n\nCheck weather before outdoor recommendations.\n",
      supportFiles: [
        {
          path: "references/weather.md",
          content: "Use current weather before recommendations.\n",
        },
      ],
    });
    expect(create.ok).toBe(true);
    const created = create.response as {
      record: { id: string; draftFile: string; supportFiles?: Array<{ path: string }> };
    };
    expect(created.record.id).toMatch(/^weather-planner-/);
    expect(created.record.draftFile).toBe("PROPOSAL.md");
    expect(created.record.supportFiles?.[0]?.path).toBe("references/weather.md");
    expect(
      readSkillProposalEvents({
        workspaceDir: mocks.workspaceDir,
        proposalId: created.record.id,
      }).events[0]?.actor,
    ).toEqual({ type: "gateway" });

    const list = await callHandler("skills.proposals.list", {});
    expect(list.ok).toBe(true);
    expect((list.response as { proposals: Array<{ id: string }> }).proposals[0]?.id).toBe(
      created.record.id,
    );

    const inspect = await callHandler("skills.proposals.inspect", {
      proposalId: created.record.id,
    });
    expect(inspect.ok).toBe(true);
    const reviewedRevisionHash = (inspect.response as { revisionHash: string }).revisionHash;
    expect((inspect.response as { content: string }).content).toContain("status: proposal");
    expect((inspect.response as { record: { draftFile: string } }).record.draftFile).toBe(
      "PROPOSAL.md",
    );
    expect(
      (
        inspect.response as {
          supportFiles?: Array<{ path: string; content: string }>;
        }
      ).supportFiles,
    ).toEqual([
      {
        path: "references/weather.md",
        content: "Use current weather before recommendations.\n",
      },
    ]);

    const revise = await callHandler("skills.proposals.revise", {
      proposalId: created.record.id,
      expectedRevisionHash: reviewedRevisionHash,
      description: "Plan with current weather",
      content: "# Weather Planner\n\nUse current weather and alerts.\n",
    });
    expect(revise.ok).toBe(true);
    const revisedRevisionHash = (revise.response as { revisionHash: string }).revisionHash;
    expect(
      (
        revise.response as {
          record: { id: string; proposedVersion: string; draftFile: string };
        }
      ).record,
    ).toMatchObject({
      id: created.record.id,
      proposedVersion: "v2",
      draftFile: "PROPOSAL.md",
    });

    const apply = await callHandler("skills.proposals.apply", {
      proposalId: created.record.id,
      expectedRevisionHash: revisedRevisionHash,
    });
    expect(apply.ok).toBe(true);
    expect((apply.response as { record: { draftFile: string } }).record.draftFile).toBe(
      "PROPOSAL.md",
    );
    await expect(
      fs.readFile(path.join(mocks.workspaceDir, "skills", "weather-planner", "SKILL.md"), "utf8"),
    ).resolves.toContain("Use current weather and alerts.");
    await expect(
      fs.readFile(
        path.join(mocks.workspaceDir, "skills", "weather-planner", "references", "weather.md"),
        "utf8",
      ),
    ).resolves.toContain("Use current weather");

    const update = await callHandler("skills.proposals.update", {
      skillName: "weather-planner",
      content: "# Weather Planner\n\nUse weather, alerts, and timing.\n",
    });
    expect(update.error).toBeUndefined();
    expect(update.ok).toBe(true);
    expect((update.response as { record: { draftFile: string } }).record.draftFile).toBe(
      "PROPOSAL.md",
    );
  });

  it("returns the stored review outcomes from curator status", async () => {
    writeConfigMachineState(
      "skills.curatorState",
      {
        lastAttemptAtMs: 100,
        lastSuccessAtMs: 100,
        lastError: null,
        lastResult: {
          collectionReviews: { workspace: { attemptedAtMs: 100, succeededAtMs: 101 } },
          experienceReviews: { workspace: { attemptedAtMs: 102, outcome: "nothing" } },
        },
      },
      { env: testState.env },
    );

    await expect(callHandler("skills.curator.status", {})).resolves.toMatchObject({
      ok: true,
      response: {
        collectionReview: { workspace: { attemptedAtMs: 100, succeededAtMs: 101 } },
        experienceReview: { workspace: { attemptedAtMs: 102, outcome: "nothing" } },
      },
    });
  });

  it.each(["pin", "unpin", "restore"])(
    "returns an explicit retirement error for the registered curator %s method",
    async (action) => {
      await expect(
        callHandler(`skills.curator.${action}`, { skill: "daily-brief" }),
      ).resolves.toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({
            code: "INVALID_REQUEST",
            message: expect.stringContaining("Skill lifecycle curation is retired"),
          }),
        }),
      );
    },
  );

  it("marks manually created create targets stale before list and inspect responses", async () => {
    const create = await callHandler("skills.proposals.create", {
      name: "Manual Gateway Skill",
      description: "Installed before its proposal was applied.",
      content: "# Manual Gateway Skill\n",
    });
    expect(create.ok).toBe(true);
    const created = create.response as {
      record: { id: string; target: { skillFile: string } };
    };
    await fs.mkdir(path.dirname(created.record.target.skillFile), { recursive: true });
    await fs.writeFile(
      created.record.target.skillFile,
      "# Manual Gateway Skill\n\nAlready installed.\n",
      "utf8",
    );

    const list = await callHandler("skills.proposals.list", {});
    expect(list.ok).toBe(true);
    expect(
      (list.response as { proposals: Array<{ id: string; status: string }> }).proposals,
    ).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: created.record.id, status: "stale" })]),
    );

    const inspect = await callHandler("skills.proposals.inspect", {
      proposalId: created.record.id,
    });
    expect(inspect.ok).toBe(true);
    expect(
      (inspect.response as { record: { status: string; statusReason?: string } }).record,
    ).toMatchObject({
      status: "stale",
      statusReason: "Target skill was created after proposal creation.",
    });
  });

  it("keeps list and inspect bound to the agent after its workspace changes", async () => {
    const firstWorkspaceDir = mocks.workspaceDir;
    const first = await callHandler("skills.proposals.create", {
      name: "First Gateway Skill",
      description: "First workspace proposal",
      content: "# First\n",
    });
    expect(first.ok).toBe(true);
    const firstCreated = first.response as { record: { id: string } };

    const secondWorkspaceDir = await tempDirs.make("openclaw-skills-proposals-gateway-second-");
    mocks.workspaceDir = secondWorkspaceDir;
    const second = await callHandler("skills.proposals.create", {
      name: "Second Gateway Skill",
      description: "Second workspace proposal",
      content: "# Second\n",
    });
    expect(second.ok).toBe(true);
    const secondCreated = second.response as { record: { id: string } };

    const secondList = await callHandler("skills.proposals.list", {});
    expect(secondList.ok).toBe(true);
    expect(
      (secondList.response as { proposals: Array<{ id: string; workspaceMismatch?: true }> })
        .proposals,
    ).toEqual([
      expect.objectContaining({ id: secondCreated.record.id }),
      expect.objectContaining({ id: firstCreated.record.id, workspaceMismatch: true }),
    ]);

    const oldWorkspaceInspect = await callHandler("skills.proposals.inspect", {
      proposalId: firstCreated.record.id,
    });
    expect(oldWorkspaceInspect.ok).toBe(true);
    expect((oldWorkspaceInspect.response as { record: { id: string } }).record.id).toBe(
      firstCreated.record.id,
    );

    mocks.workspaceDir = firstWorkspaceDir;
    const firstList = await callHandler("skills.proposals.list", {});
    expect(firstList.ok).toBe(true);
    expect((firstList.response as { proposals: Array<{ id: string }> }).proposals).toHaveLength(2);
  });

  it("rejects invalid params before touching workshop state", async () => {
    const result = await callHandler("skills.proposals.create", {
      name: "Missing Content",
      description: "No content",
    });
    expect(result.ok).toBe(false);
    expect((result.error as { code?: string }).code).toBe("INVALID_REQUEST");
    await expect(fs.access(path.join(stateDir, "skill-workshop"))).rejects.toThrow();
  });

  it("passes evaluation and lifecycle replay arguments to the workshop service", async () => {
    const revisionHash = "a".repeat(64);
    const evaluate = await callHandler("skills.proposals.evaluate", {
      proposalId: "proposal-1",
      expectedRevisionHash: revisionHash,
      correlationId: "correlation-1",
    });
    expect(evaluate).toMatchObject({
      ok: true,
      response: {
        record: { draftFile: "PROPOSAL.md" },
        evaluation: { id: "evaluation-1", trigger: "manual" },
      },
    });
    expect(mocks.evaluateSkillProposal).toHaveBeenCalledWith({
      workspaceDir: mocks.workspaceDir,
      agentId: "main",
      eventActor: { type: "gateway" },
      proposalId: "proposal-1",
      expectedRevisionHash: revisionHash,
      correlationId: "correlation-1",
      trigger: "manual",
    });

    const events = await callHandler("skills.proposals.events.list", {
      proposalId: "proposal-1",
      afterSequence: 7,
      limit: 5,
    });
    expect(events).toMatchObject({
      ok: true,
      response: { events: [], nextSequence: 12 },
    });
    expect(mocks.listSkillProposalEvents).toHaveBeenCalledWith({
      workspaceDir: mocks.workspaceDir,
      agentId: "main",
      proposalId: "proposal-1",
      afterSequence: 7,
      limit: 5,
    });
  });

  it("passes expected revision hashes through proposal mutations", async () => {
    const expectedRevisionHash = "e".repeat(64);
    const correlationId = "correlation-mutation-1";
    const record = {
      id: "proposal-1",
      draftFile: "generations/123e4567-e89b-42d3-a456-426614174000/PROPOSAL.md",
      draftHash: "d".repeat(64),
    };
    mocks.reviseSkillProposal.mockResolvedValueOnce({
      record,
      revisionHash: expectedRevisionHash,
      content: "# Revised\n",
    });
    mocks.applySkillProposal.mockResolvedValueOnce({ record, targetSkillFile: "/tmp/SKILL.md" });
    mocks.rejectSkillProposal.mockResolvedValueOnce(record);
    mocks.quarantineSkillProposal.mockResolvedValueOnce(record);

    const revise = await callHandler("skills.proposals.revise", {
      proposalId: "proposal-1",
      expectedRevisionHash,
      correlationId,
      supportFiles: [{ path: "references/example.md", content: "Updated example.\n" }],
    });
    const apply = await callHandler("skills.proposals.apply", {
      proposalId: "proposal-1",
      expectedRevisionHash,
      correlationId,
    });
    const reject = await callHandler("skills.proposals.reject", {
      proposalId: "proposal-1",
      expectedRevisionHash,
      correlationId,
    });
    const quarantine = await callHandler("skills.proposals.quarantine", {
      proposalId: "proposal-1",
      expectedRevisionHash,
      correlationId,
    });

    for (const handler of [
      mocks.reviseSkillProposal,
      mocks.applySkillProposal,
      mocks.rejectSkillProposal,
      mocks.quarantineSkillProposal,
    ]) {
      expect(handler).toHaveBeenCalledWith(
        expect.objectContaining({
          eventActor: { type: "gateway" },
          proposalId: "proposal-1",
          expectedRevisionHash,
          correlationId,
        }),
      );
    }
    expect(revise.response).toMatchObject({ record: { draftFile: "PROPOSAL.md" } });
    expect(apply.response).toMatchObject({ record: { draftFile: "PROPOSAL.md" } });
    expect(reject.response).toMatchObject({ draftFile: "PROPOSAL.md" });
    expect(quarantine.response).toMatchObject({ draftFile: "PROPOSAL.md" });
  });

  it.each([
    ["skills.proposals.apply", {}, mocks.applySkillProposal],
    ["skills.proposals.reject", {}, mocks.rejectSkillProposal],
    [
      "skills.proposals.requestRevision",
      {
        instructions: "Tighten the examples.",
        sessionKey: "agent:main:revision",
        idempotencyKey: "revision-missing-hash",
      },
      mocks.chatSend,
    ],
  ] as const)("%s refuses missing reviewed revision evidence", async (method, extra, owner) => {
    const result = await callHandler(method, { proposalId: "proposal-1", ...extra });

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "INVALID_REQUEST",
        message: expect.stringContaining("expectedRevisionHash"),
      },
    });
    expect(owner).not.toHaveBeenCalled();
  });

  it.each([
    ["skills.proposals.revise", { description: "Tighter" }, mocks.reviseSkillProposal],
    ["skills.proposals.quarantine", {}, mocks.quarantineSkillProposal],
  ] as const)("%s preserves optional revision evidence", async (method, extra, owner) => {
    owner.mockResolvedValueOnce(
      method.endsWith("revise")
        ? { record: { id: "proposal-1" }, revisionHash: "b".repeat(64), content: "# Revised" }
        : { id: "proposal-1" },
    );

    await callHandler(method, { proposalId: "proposal-1", ...extra });

    expect(owner).toHaveBeenCalledWith(
      expect.objectContaining({ proposalId: "proposal-1", expectedRevisionHash: undefined }),
    );
  });

  it("reports empty historical scan coverage and validates scan direction", async () => {
    const status = await callHandler("skills.proposals.historyStatus", {});
    expect(status).toMatchObject({
      ok: true,
      response: {
        schema: "openclaw.skill-workshop.history-scan.v1",
        hasScanned: false,
        reviewedSessions: 0,
        ideasFound: 0,
      },
    });

    const invalid = await callHandler("skills.proposals.historyScan", {
      direction: "all-time",
    });
    expect(invalid.ok).toBe(false);
    expect((invalid.error as { code?: string }).code).toBe("INVALID_REQUEST");
  });

  it("starts revision chat turns with visible instructions and server-built context", async () => {
    const create = await callHandler("skills.proposals.create", {
      name: "Support File Sampler",
      description: "Samples support files",
      content: "# Support File Sampler\n\nSample support files.\n",
    });
    expect(create.ok).toBe(true);
    const created = create.response as { record: { id: string } };
    const inspected = await callHandler("skills.proposals.inspect", {
      proposalId: created.record.id,
    });
    const expectedRevisionHash = (inspected.response as { revisionHash: string }).revisionHash;

    const result = await callHandler("skills.proposals.requestRevision", {
      proposalId: created.record.id,
      expectedRevisionHash,
      instructions: "Make the support files 5",
      sessionKey: "agent:main:session:skill-workshop",
      targetAgentId: "revision-target",
      idempotencyKey: "revision-run-1",
    });

    expect(result).toMatchObject({
      ok: true,
      response: { runId: "run-skill-workshop-revision", status: "started" },
    });
    expect(mocks.chatSend).toHaveBeenCalledTimes(1);
    const forwarded = mocks.chatSend.mock.calls[0]?.[0] as {
      params?: Record<string, unknown>;
      req?: { method?: string; params?: Record<string, unknown> };
    };
    expect(forwarded.req?.method).toBe("chat.send");
    expect(forwarded.params).toMatchObject({
      agentId: "revision-target",
      deliver: false,
      idempotencyKey: "revision-run-1",
      message: "Make the support files 5",
      queueMode: "followup",
      sessionKey: "agent:main:session:skill-workshop",
      suppressCommandInterpretation: true,
    });
    expect(String(forwarded.params?.systemProvenanceReceipt)).toContain(
      `Revise Skill Workshop proposal \`${created.record.id}\` (support-file-sampler).`,
    );
    expect(String(forwarded.params?.systemProvenanceReceipt)).toContain(
      "Use `skill_workshop` with `action=inspect` first, then `action=revise`",
    );
    expect(String(forwarded.params?.systemProvenanceReceipt)).toContain(
      "The proposal ID and expected revision hash are bound by this run",
    );
    expect(String(forwarded.params?.systemProvenanceReceipt)).not.toContain(expectedRevisionHash);
    expect(String(forwarded.params?.systemProvenanceReceipt)).not.toContain(
      "Make the support files 5",
    );
    expect(mocks.chatSend.mock.calls[0]?.[1]).toEqual({
      agentId: "main",
      workspaceDir: mocks.workspaceDir,
      proposalId: created.record.id,
      expectedRevisionHash,
    });
  });

  it("does not start revision chat turns from a stale revision hash", async () => {
    const create = await callHandler("skills.proposals.create", {
      name: "Stale Revision Sampler",
      description: "Rejects stale revision requests",
      content: "# Stale Revision Sampler\n",
    });
    expect(create.ok).toBe(true);
    const created = create.response as { record: { id: string } };
    const inspected = await callHandler("skills.proposals.inspect", {
      proposalId: created.record.id,
    });
    const expectedRevisionHash = (inspected.response as { revisionHash: string }).revisionHash;
    const revised = await callHandler("skills.proposals.revise", {
      proposalId: created.record.id,
      expectedRevisionHash,
      description: "Updated while the operator was reviewing",
    });
    const currentRevisionHash = (revised.response as { revisionHash: string }).revisionHash;

    const result = await callHandler("skills.proposals.requestRevision", {
      proposalId: created.record.id,
      expectedRevisionHash,
      instructions: "Revise this draft",
      sessionKey: "agent:main:session:skill-workshop",
      idempotencyKey: "revision-run-stale",
    });

    expect(result.ok).toBe(false);
    expect((result.error as { message?: string }).message).toContain(
      "Skill proposal revision changed",
    );
    expect((result.error as { details?: unknown }).details).toEqual({
      code: "SKILL_PROPOSAL_REVISION_CHANGED",
      expectedRevisionHash,
      currentRevisionHash,
    });
    expect(mocks.chatSend).not.toHaveBeenCalled();
    await expect(
      callHandler("skills.proposals.inspect", { proposalId: created.record.id }),
    ).resolves.toMatchObject({
      ok: true,
      response: {
        revisionHash: currentRevisionHash,
        record: { status: "pending" },
      },
    });
  });

  it.each(["apply", "reject"])(
    "returns structured stale details without mutating H2 for %s",
    async (action) => {
      const create = await callHandler("skills.proposals.create", {
        name: `Stale ${action} sampler`,
        description: `Rejects a stale ${action} decision`,
        content: `# Stale ${action} sampler\n`,
      });
      const proposalId = (create.response as { record: { id: string } }).record.id;
      const inspected = await callHandler("skills.proposals.inspect", { proposalId });
      const expectedRevisionHash = (inspected.response as { revisionHash: string }).revisionHash;
      const revised = await callHandler("skills.proposals.revise", {
        proposalId,
        expectedRevisionHash,
        description: "Changed after operator review",
      });
      const currentRevisionHash = (revised.response as { revisionHash: string }).revisionHash;

      const result = await callHandler(`skills.proposals.${action}`, {
        proposalId,
        expectedRevisionHash,
      });

      expect(result).toMatchObject({
        ok: false,
        error: {
          code: "INVALID_REQUEST",
          details: {
            code: "SKILL_PROPOSAL_REVISION_CHANGED",
            expectedRevisionHash,
            currentRevisionHash,
          },
        },
      });
      await expect(callHandler("skills.proposals.inspect", { proposalId })).resolves.toMatchObject({
        ok: true,
        response: { revisionHash: currentRevisionHash, record: { status: "pending" } },
      });
    },
  );

  it("does not start revision chat turns for non-pending proposals", async () => {
    const create = await callHandler("skills.proposals.create", {
      name: "Applied Sampler",
      description: "Already applied proposal",
      content: "# Applied Sampler\n\nSample support files.\n",
    });
    expect(create.ok).toBe(true);
    const created = create.response as { record: { id: string } };
    const inspect = await callHandler("skills.proposals.inspect", {
      proposalId: created.record.id,
    });
    const expectedRevisionHash = (inspect.response as { revisionHash: string }).revisionHash;
    const apply = await callHandler("skills.proposals.apply", {
      proposalId: created.record.id,
      expectedRevisionHash,
    });
    expect(apply.ok).toBe(true);
    mocks.chatSend.mockClear();

    const result = await callHandler("skills.proposals.requestRevision", {
      proposalId: created.record.id,
      expectedRevisionHash,
      instructions: "Make the support files 5",
      sessionKey: "agent:main:session:skill-workshop",
      idempotencyKey: "revision-run-applied",
    });

    expect(result.ok).toBe(false);
    expect((result.error as { message?: string }).message).toContain(
      "Skill proposal is not pending",
    );
    expect(mocks.chatSend).not.toHaveBeenCalled();
  });

  /**
   * 1128 回退链摘要走真实网关 handler。
   *
   * 为什么要在这个文件里测（而不是只在 rollback-chain.test.ts 里测函数本身）：
   * 1127 夜里 `buildRollbackChainSummary` 的单元测试 31 个全绿，但网关 handler 里
   * 对这个**同步**函数写了 `.catch(...)` ⇒ inspect 接口 100% 报
   * "o3g(...).catch is not a function" ⇒ 前端拿不到 revisionHash ⇒ 回退按钮全部置灰。
   * 函数本身的测试覆盖不到 handler 里那一行。所以这里必须调真实 handler。
   */
  describe("skills.proposals.inspect 附带回退链摘要", () => {
    type ChainSummary = {
      active?: { sequence: number; version?: string };
      previous?: { sequence: number; version?: string };
      canRollback?: boolean;
      target?: { version?: string; isInitial: boolean };
      entries: Array<{ sequence: number; rolledBackAt: string | null }>;
    };
    const chainOf = (response: unknown) =>
      (response as { rollbackChain?: ChainSummary }).rollbackChain;

    it("没有链记录的提案：inspect 正常返回、不带 rollbackChain", async () => {
      const created = await createPendingProposal("Rollback Chain Fresh");
      const inspect = await callHandler("skills.proposals.inspect", {
        proposalId: created.record.id,
      });
      // 接口本身必须是好的 —— 这一条就是 1128 那个 .catch bug 的哨兵。
      expect(inspect.ok).toBe(true);
      expect((inspect.response as { revisionHash?: string }).revisionHash).toBeTruthy();
      expect(chainOf(inspect.response)).toBeUndefined();
    });

    it("1128 pdf 现场：市场自带技能的首次进化 ⇒ canRollback=true、退回初始版本", async () => {
      // 造一个「已存在的技能」：先 create 一条并采纳，技能就落在磁盘上了。
      // 然后走真实网关对它做首次进化（update）并采纳 —— 链上只有一条、但带着快照。
      // 旧判据在这里说「没有 previous ⇒ 不能退」，引擎却真退了。
      const skillName = "rollback-chain-first-evolution";
      const base = await createPendingProposal(skillName);
      await applyProposal(base.record.id);
      const evolved = await createUpdateProposal(skillName);
      await applyProposal(evolved.record.id);

      // 注意：链上有两条（base 的 create + evolved 的 update）。base 是 create 型，
      // 快照为 null；所以这里 active=evolved、target=base。
      const inspectEvolved = await callHandler("skills.proposals.inspect", {
        proposalId: evolved.record.id,
      });
      expect(inspectEvolved.ok).toBe(true);
      expect(chainOf(inspectEvolved.response)?.canRollback).toBe(true);
      expect(chainOf(inspectEvolved.response)?.target).toMatchObject({ isInitial: false });

      // 把 base 那条 create 记录从链上拿掉，模拟「市场自带技能」（采纳前就有内容）：
      // 等价于链上只有 evolved 一条、且它带着采纳前内容的快照。
      const database = openOpenClawStateDatabase({ env: testState.env });
      database.db
        .prepare(
          "UPDATE skill_workshop_rollback_chain SET previous_content = ? WHERE proposal_id = ?",
        )
        .run("# market original content\n", evolved.record.id);
      database.db
        .prepare("DELETE FROM skill_workshop_rollback_chain WHERE proposal_id = ?")
        .run(base.record.id);

      const inspect = await callHandler("skills.proposals.inspect", {
        proposalId: evolved.record.id,
      });
      expect(inspect.ok).toBe(true);
      const chain = chainOf(inspect.response);
      expect(chain?.entries).toHaveLength(1);
      expect(chain?.active).toMatchObject({ sequence: 2, version: evolved.record.proposedVersion });
      expect(chain?.previous).toBeUndefined();
      // 关键断言：链上只有一条、但有快照 ⇒ 能退，退回初始内容。
      expect(chain?.canRollback).toBe(true);
      expect(chain?.target).toMatchObject({ isInitial: true });
      expect(chain?.target?.version).toBeUndefined();
    });

    it("两级都已采纳：active=最新一版、previous=前一版（版本号照真实存储）", async () => {
      const skillName = "rollback-chain-two-levels";
      const first = await createPendingProposal(skillName);
      await applyProposal(first.record.id);

      // 技能已存在 ⇒ 第二个版本必须走 update（create 会报 Skill already exists），
      // 引擎自动把版本号记为「最新版本 + 1」。
      const second = await createUpdateProposal(skillName);
      await applyProposal(second.record.id);

      const inspect = await callHandler("skills.proposals.inspect", {
        proposalId: second.record.id,
      });
      expect(inspect.ok).toBe(true);
      const chain = chainOf(inspect.response);
      expect(chain?.entries).toHaveLength(2);
      expect(chain?.active).toMatchObject({ sequence: 2, version: second.record.proposedVersion });
      expect(chain?.previous).toMatchObject({ sequence: 1, version: first.record.proposedVersion });
      // 1128：前端只认 canRollback；目标版本 = 前一条的真实版本号。
      expect(chain?.canRollback).toBe(true);
      expect(chain?.target).toMatchObject({
        version: first.record.proposedVersion,
        isInitial: false,
      });
      // 版本号是引擎读出来的真实值：create 首版固定 v1，update 顺延 v2。
      expect(first.record.proposedVersion).toBe("v1");
      expect(second.record.proposedVersion).toBe("v2");
      expect(chain?.entries.every((entry) => entry.rolledBackAt === null)).toBe(true);
    });

    it("最新一版被回退后再 inspect：active 落到前一版、没有 previous（最后一版）", async () => {
      const skillName = "rollback-chain-after-rollback";
      const first = await createPendingProposal(skillName);
      await applyProposal(first.record.id);
      const second = await createUpdateProposal(skillName);
      await applyProposal(second.record.id);
      const applied = await callHandler("skills.proposals.inspect", {
        proposalId: second.record.id,
      });
      const expectedRevisionHash = (applied.response as { revisionHash: string }).revisionHash;

      const rollback = await callHandler("skills.proposals.rollback", {
        proposalId: second.record.id,
        expectedRevisionHash,
      });
      expect(rollback.ok).toBe(true);
      expect((rollback.response as { status: string }).status).toBe("ok");

      // 回退后同技能其它提案的详情必须反映新的链状态。
      const inspect = await callHandler("skills.proposals.inspect", {
        proposalId: first.record.id,
      });
      expect(inspect.ok).toBe(true);
      const chain = chainOf(inspect.response);
      expect(chain?.active).toMatchObject({ sequence: 1, version: first.record.proposedVersion });
      expect(chain?.previous).toBeUndefined();
      // first 是 create 型（采纳前磁盘没有这个技能）⇒ 快照为空 ⇒ 不能退。
      // 这就是「退掉最新一版、再点回退 ⇒ 弹暂无可回退的版本」的数据形态。
      expect(chain?.canRollback).toBe(false);
      expect(chain?.target).toBeUndefined();
    });

    /**
     * 【2026-12-07 产品口径】回退后详情要反映「技能现在是什么」：
     *   · `rolledBack=true`：这条提案对应的那一版已被回退（提案状态仍是 applied，不改库）；
     *   · `currentContent`：磁盘上当前的 SKILL.md 内容；
     *   · `activeVersion`：当前生效的版本号（退回初始内容时省略）。
     * 判定全部取自回退链摘要，与回退函数同一口径。
     */
    type DetailState = {
      rolledBack?: boolean;
      currentContent?: string;
      activeVersion?: string;
    };
    const detailStateOf = (response: unknown) =>
      (response as { currentSkill?: DetailState }).currentSkill ?? {};

    it("回退后被退那版的详情：rolledBack=true，正文与版本号换成当前生效的那一版", async () => {
      const skillName = "rollback-detail-rolled-back";
      const first = await createPendingProposal(skillName);
      await applyProposal(first.record.id);
      const firstInspect = await callHandler("skills.proposals.inspect", {
        proposalId: first.record.id,
      });
      // 第一版的提案内容 = 回退后磁盘上恢复的内容。
      const firstContent = (firstInspect.response as { content: string }).content;
      const second = await createUpdateProposal(skillName);
      await applyProposal(second.record.id);
      // 回退之前：这一版仍在生效，详情就是提案本身的内容。
      const beforeRollback = await callHandler("skills.proposals.inspect", {
        proposalId: second.record.id,
      });
      expect(beforeRollback.ok).toBe(true);
      expect(detailStateOf(beforeRollback.response).rolledBack).toBe(false);
      expect((beforeRollback.response as { content: string }).content).toContain("Second body");

      const applied = await callHandler("skills.proposals.inspect", {
        proposalId: second.record.id,
      });
      const expectedRevisionHash = (applied.response as { revisionHash: string }).revisionHash;
      const rollback = await callHandler("skills.proposals.rollback", {
        proposalId: second.record.id,
        expectedRevisionHash,
      });
      expect(rollback.ok).toBe(true);

      const inspect = await callHandler("skills.proposals.inspect", {
        proposalId: second.record.id,
      });
      expect(inspect.ok).toBe(true);
      // 状态仍是 applied（回退不改提案状态），「已回退」只体现在 currentSkill.rolledBack 上。
      expect((inspect.response as { record: { status: string } }).record.status).toBe("applied");
      expect(detailStateOf(inspect.response).rolledBack).toBe(true);
      // 顶层 content 仍是这条提案的草稿（提案记录没变）；界面改用 currentContent 显示正文 ——
      // 它必须是磁盘上恢复后的内容（第一版的产出），不能还是被退那版的提案内容。
      expect((inspect.response as { content: string }).content).toContain("Second body");
      const restored = detailStateOf(inspect.response).currentContent ?? "";
      expect(restored).toContain("Initial body");
      expect(restored).not.toContain("Second body");
      expect(detailStateOf(inspect.response).activeVersion).toBe(first.record.proposedVersion);
      // 当前生效的是第一版，它还在生效。
      const activeInspect = await callHandler("skills.proposals.inspect", {
        proposalId: first.record.id,
      });
      expect(detailStateOf(activeInspect.response).rolledBack).toBe(false);
      expect(detailStateOf(activeInspect.response).activeVersion).toBe(
        first.record.proposedVersion,
      );
    });

    it("退到初始版本：详情正文是进化前的内容，activeVersion 省略", async () => {
      // create 型提案的快照为空、退不了。把它在链上的那条换成「采纳前已有内容」的快照，
      // 等价于市场自带技能的首次进化（见上面 1128 那条用例的做法）。
      const skillName = "rollback-detail-to-initial";
      const created = await createPendingProposal(skillName);
      await applyProposal(created.record.id);
      const evolved = await createUpdateProposal(skillName);
      await applyProposal(evolved.record.id);

      const inspectEvolved = await callHandler("skills.proposals.inspect", {
        proposalId: evolved.record.id,
      });
      await callHandler("skills.proposals.rollback", {
        proposalId: evolved.record.id,
        expectedRevisionHash: (inspectEvolved.response as { revisionHash: string }).revisionHash,
      });

      const database = openOpenClawStateDatabase({ env: testState.env });
      database.db
        .prepare(
          "UPDATE skill_workshop_rollback_chain SET previous_content = ? WHERE proposal_id = ?",
        )
        .run("# 市场自带技能的原始内容\n", created.record.id);

      const inspectCreated = await callHandler("skills.proposals.inspect", {
        proposalId: created.record.id,
      });
      const secondRollback = await callHandler("skills.proposals.rollback", {
        proposalId: created.record.id,
        expectedRevisionHash: (inspectCreated.response as { revisionHash: string }).revisionHash,
      });
      expect((secondRollback.response as { status: string }).status).toBe("ok");

      const inspect = await callHandler("skills.proposals.inspect", {
        proposalId: created.record.id,
      });
      expect(detailStateOf(inspect.response).rolledBack).toBe(true);
      expect(detailStateOf(inspect.response).currentContent).toContain("市场自带技能的原始内容");
      // 退回的是初始内容，没有提案版本号。
      expect(detailStateOf(inspect.response).activeVersion).toBeUndefined();
    });

    async function createPendingProposal(name: string) {
      const create = await callHandler("skills.proposals.create", {
        name,
        description: `${name} description`,
        content: `# ${name}\n\nInitial body.\n`,
      });
      expect(create.ok).toBe(true);
      return create.response as {
        record: { id: string; proposedVersion: string; draftFile: string };
      };
    }

    /** 技能已存在时出下一版提案（引擎自动顺延版本号）。 */
    async function createUpdateProposal(skillName: string) {
      const update = await callHandler("skills.proposals.update", {
        skillName,
        content: `# ${skillName}\n\nSecond body.\n`,
      });
      expect(update.ok).toBe(true);
      return update.response as {
        record: { id: string; proposedVersion: string; draftFile: string };
      };
    }

    /** 采纳一条 pending 提案。 */
    async function applyProposal(proposalId: string): Promise<void> {
      const inspect = await callHandler("skills.proposals.inspect", { proposalId });
      expect(inspect.ok).toBe(true);
      const revisionHash = (inspect.response as { revisionHash: string }).revisionHash;
      const apply = await callHandler("skills.proposals.apply", {
        proposalId,
        expectedRevisionHash: revisionHash,
      });
      expect(apply.ok).toBe(true);
    }
  });

  /**
   * 【2026-12-04 算法定案】`skills.proposals.inspect` 里的「本次已优化 N 个维度」。
   * 新提案写入时就把 optimizedDimensions 存在记录上；这里验的是另一条路径 ——
   * 记录上**没有**这个字段的提案（这套计算上线前就已经存在的待审批提案），
   * 页面读取时按需算一份带回去，且不写回记录。
   */
  describe("optimizedDimensions on inspect", () => {
    const LIVE_BODY = `# Stock Analyzer

## Steps

1. 收集数据：输入 ticker，输出 CSV。
2. 如果 API 失败则重试三次；仍失败降级为静态数据并告知用户。
3. 生成报告：三段总结格式。

## 不要

- 不要引用未核实的预测（风险：误导决策）。
`;
    const CHANGED_BODY = LIVE_BODY.replace(
      "3. 生成报告：三段总结格式。",
      "3. 生成报告：三段总结格式。如果报告生成失败则回退为纯文本输出并告知用户。",
    );

    /** 建一个已安装的技能，再对它提一条更新提案。 */
    async function seedSkillWithUpdateProposal() {
      const create = await callHandler("skills.proposals.create", {
        name: "Stock Analyzer",
        description: "Use when the user asks for stock analysis",
        content: LIVE_BODY,
      });
      expect(create.ok).toBe(true);
      const createdId = (create.response as { record: { id: string } }).record.id;
      const inspected = await callHandler("skills.proposals.inspect", { proposalId: createdId });
      const apply = await callHandler("skills.proposals.apply", {
        proposalId: createdId,
        expectedRevisionHash: (inspected.response as { revisionHash: string }).revisionHash,
      });
      expect(apply.ok).toBe(true);

      const update = await callHandler("skills.proposals.update", {
        skillName: "stock-analyzer",
        content: CHANGED_BODY,
      });
      expect(update.ok).toBe(true);
      return (update.response as { record: { id: string } }).record.id;
    }

    /** 把一条提案记录上的 optimizedDimensions 删掉，模拟「写入时还没有这套计算」的旧提案。 */
    function stripOptimizedDimensions(proposalId: string): void {
      const database = openOpenClawStateDatabase({ env: testState.env });
      const row = database.db
        .prepare("SELECT record_json FROM skill_workshop_proposals WHERE proposal_id = ?")
        .get(proposalId) as { record_json: string };
      const record = JSON.parse(row.record_json) as Record<string, unknown>;
      delete record.optimizedDimensions;
      database.db
        .prepare("UPDATE skill_workshop_proposals SET record_json = ? WHERE proposal_id = ?")
        .run(JSON.stringify(record), proposalId);
    }

    function readStoredRecord(proposalId: string): Record<string, unknown> {
      const database = openOpenClawStateDatabase({ env: testState.env });
      const row = database.db
        .prepare("SELECT record_json FROM skill_workshop_proposals WHERE proposal_id = ?")
        .get(proposalId) as { record_json: string };
      return JSON.parse(row.record_json) as Record<string, unknown>;
    }

    it("新提案：记录上带着写入时算好的结果，读取时原样返回", async () => {
      const proposalId = await seedSkillWithUpdateProposal();
      const inspect = await callHandler("skills.proposals.inspect", { proposalId });
      expect(inspect.ok).toBe(true);
      const optimized = (
        inspect.response as {
          record: { optimizedDimensions?: { count: number; changedDimensions: string[] } };
        }
      ).record.optimizedDimensions;
      expect(optimized).toMatchObject({ count: 1, changedDimensions: ["dim3"] });
    });

    it("旧提案（记录上没有这个字段）：读取时按需算出来，且不写回记录", async () => {
      const proposalId = await seedSkillWithUpdateProposal();
      stripOptimizedDimensions(proposalId);
      expect(readStoredRecord(proposalId).optimizedDimensions).toBeUndefined();

      const inspect = await callHandler("skills.proposals.inspect", { proposalId });
      expect(inspect.ok).toBe(true);
      const optimized = (
        inspect.response as {
          record: { optimizedDimensions?: { count: number; changedDimensions: string[] } };
        }
      ).record.optimizedDimensions;
      expect(optimized).toMatchObject({ count: 1, changedDimensions: ["dim3"] });

      // 只算不写回：页面读取是只读入口，库里的记录保持原样。
      expect(readStoredRecord(proposalId).optimizedDimensions).toBeUndefined();
    });

    it("「新建技能」类提案没有旧版本可比：读取时不带这个字段", async () => {
      const create = await callHandler("skills.proposals.create", {
        name: "Brand New Skill",
        description: "A skill that did not exist before",
        content: "# Brand New Skill\n\nDo the thing.\n",
      });
      expect(create.ok).toBe(true);
      const proposalId = (create.response as { record: { id: string } }).record.id;

      const inspect = await callHandler("skills.proposals.inspect", { proposalId });
      expect(inspect.ok).toBe(true);
      expect(
        (inspect.response as { record: { optimizedDimensions?: unknown } }).record
          .optimizedDimensions,
      ).toBeUndefined();
    });
  });
});
