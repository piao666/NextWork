// skill_workshop review-mode tests cover the proposal-only reviewer surface:
// mutation budgets, read receipts, and patch/update drafting for live skills.
import { writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { consumeRunSkillUsage, recordRunSkillUsage } from "../../skills/runtime/run-usage.js";
import { writeWorkspaceSkills } from "../../skills/test-support/e2e-test-helpers.js";
import { inspectSkillProposal } from "../../skills/workshop/service.js";
import { readSkillProposalRecord } from "../../skills/workshop/store.js";
import type { SkillWorkshopProposalMutationBudget } from "../../skills/workshop/types.js";
import {
  createOpenClawTestState,
  type OpenClawTestState,
} from "../../test-utils/openclaw-test-state.js";
import { createTrackedTempDirs } from "../../test-utils/tracked-temp-dirs.js";
import { createSkillWorkshopTool } from "./skill-workshop-tool.js";

const tempDirs = createTrackedTempDirs();
let testState: OpenClawTestState;

beforeEach(async () => {
  testState = await createOpenClawTestState({
    layout: "state-only",
    prefix: "openclaw-skill-workshop-review-state-",
  });
});

afterEach(async () => {
  await testState.cleanup();
  await tempDirs.cleanup();
});

async function seedLiveSkill(
  workspaceDir: string,
  name: string,
  description: string,
  content: string,
): Promise<void> {
  const fullTool = createSkillWorkshopTool({
    workspaceDir,
    config: { skills: { workshop: { approvalPolicy: "auto" } } },
  });
  const created = await fullTool.execute("seed-create", {
    action: "create",
    name,
    description,
    proposal_content: content,
  });
  await fullTool.execute("seed-apply", {
    action: "apply",
    proposal_id: (created.details as { id: string }).id,
    reason: "seed live skill",
  });
}

describe("skill_workshop review mode", () => {
  it("keeps an autonomous foreground repair pending for a user-authored skill", async () => {
    const workspaceDir = await tempDirs.make("openclaw-skill-workshop-user-repair-");
    const runId = "user-authored-repair";
    const skillName = "operator-runbook";
    const skillFile = path.join(workspaceDir, "skills", skillName, "SKILL.md");
    await writeWorkspaceSkills(workspaceDir, [
      {
        name: skillName,
        description: "Run an operator-owned procedure",
        body: `# Operator Runbook\n\n${"Detailed operator step.\n".repeat(200)}Check the old prerequisite.\n`,
      },
    ]);
    const tool = createSkillWorkshopTool({
      workspaceDir,
      config: { skills: { workshop: { autonomous: { mode: "auto" } } } },
      env: testState.env,
      agentId: "main",
      origin: { agentId: "main", runId },
      modelContextWindowTokens: 8_192,
    });
    const read = await tool.execute("user-repair-read", {
      action: "read",
      skill_name: skillName,
    });
    expect(read.details).toMatchObject({ contentIncluded: false });
    await tool.execute("user-repair-prepare", {
      action: "prepare_patch",
      skill_name: skillName,
      old_string: "Check the old prerequisite.",
    });
    recordRunSkillUsage({
      runId,
      name: skillName,
      source: "workspace",
      activation: "read",
      skillFile,
    });

    const result = await tool.execute("user-repair-patch", {
      action: "patch",
      skill_name: skillName,
      old_string: "Check the old prerequisite.",
      new_string: "Check the current prerequisite.",
    });

    expect(result.details).toMatchObject({ status: "pending", kind: "update" });
    expect((result.content[0] as { text: string }).text).toContain("user-authored; proposal");
    const record = await readSkillProposalRecord((result.details as { id: string }).id, {
      env: testState.env,
    });
    expect(record?.statusReason).toBe("user-authored skill; awaiting operator review");
    await expect(fs.readFile(skillFile, "utf8")).resolves.toContain("old prerequisite");
    consumeRunSkillUsage(runId);
  });

  it("restricts internal review runs to one pending proposal mutation", async () => {
    const workspaceDir = await tempDirs.make("openclaw-skill-workshop-review-");
    const proposalMutationBudget: SkillWorkshopProposalMutationBudget = { remaining: 1 };
    const tool = createSkillWorkshopTool({
      workspaceDir,
      config: { skills: { workshop: { approvalPolicy: "auto" } } },
      proposalOnly: true,
      proposalMutationBudget,
    });
    const foregroundTool = createSkillWorkshopTool({
      workspaceDir,
      config: { skills: { workshop: { approvalPolicy: "auto" } } },
    });

    expect(
      (tool.parameters as { properties: { action: { enum: string[] } } }).properties.action.enum,
    ).toEqual(
      (foregroundTool.parameters as { properties: { action: { enum: string[] } } }).properties
        .action.enum,
    );
    expect(tool.description).toBe(foregroundTool.description);
    await expect(
      tool.execute("call-apply", { action: "apply", proposal_id: "proposal-1" }),
    ).rejects.toThrow("review allows only");
    await expect(
      tool.execute("call-evaluate", { action: "evaluate", proposal_id: "proposal-1" }),
    ).rejects.toThrow("review allows only");
    await expect(
      tool.execute("call-update", {
        action: "update",
        skill_name: "existing-skill",
        proposal_content: "# Replacement\n",
      }),
    ).rejects.toThrow("review allows only");

    await tool.execute("call-create", {
      action: "create",
      name: "Review Learning",
      description: "Reuse a recovered workflow",
      proposal_content: "# Review Learning\n\nFollow the recovered workflow.\n",
    });
    expect(proposalMutationBudget.completed).toBe(1);
    const retryTool = createSkillWorkshopTool({
      workspaceDir,
      proposalOnly: true,
      proposalMutationBudget,
    });
    await expect(
      retryTool.execute("call-create-2", {
        action: "create",
        name: "Second Learning",
        description: "Should stay blocked",
        proposal_content: "# Second Learning\n",
      }),
    ).rejects.toThrow("reached its proposal mutation limit");
  });

  it("lets internal review runs draft update proposals for existing skills", async () => {
    const workspaceDir = await tempDirs.make("openclaw-skill-workshop-review-update-");
    await seedLiveSkill(
      workspaceDir,
      "weather-planner",
      "Plan around the weather forecast",
      "# Weather Planner\n\nCheck weather before outdoor recommendations.\n",
    );

    const proposalMutationBudget: SkillWorkshopProposalMutationBudget = { remaining: 1 };
    const reviewTool = createSkillWorkshopTool({
      workspaceDir,
      proposalOnly: true,
      updateProposals: true,
      proposalMutationBudget,
    });
    await expect(
      reviewTool.execute("update-without-read", {
        action: "update",
        skill_name: "weather-planner",
        proposal_content: "# Weather Planner\n\nCheck alerts and timing.\n",
        goal: "建稿前先查预警和时段，避免只看天气导致出行安排撞上大风。",
      }),
    ).rejects.toThrow("read the live skill first");
    await reviewTool.execute("review-read", { action: "read", skill_name: "weather-planner" });
    const update = await reviewTool.execute("review-update", {
      action: "update",
      skill_name: "weather-planner",
      proposal_content:
        "# Weather Planner\n\nCheck weather before outdoor recommendations.\nCheck alerts and timing.\n",
      goal: "建稿前先查预警和时段，避免只看天气导致出行安排撞上大风。",
    });

    expect(update.details).toMatchObject({
      status: "pending",
      kind: "update",
      skillKey: "weather-planner",
    });
    expect(proposalMutationBudget.remaining).toBe(0);
  });

  // 2026-10-30 需求方口径：历史扫描只做更新，不做新建。`denyCreate` 必须同时封死
  // 三处，否则模型照样会往 create 上撞：schema 的动作枚举、工具描述的能力清单、
  // 以及 handler 的独立硬拦（白名单只在 proposalOnly 时才生效，不能只靠它）。
  it("hides and rejects create when the run only updates existing skills", async () => {
    const workspaceDir = await tempDirs.make("openclaw-skill-workshop-review-no-create-");
    await seedLiveSkill(
      workspaceDir,
      "weather-planner",
      "Plan around the weather forecast",
      "# Weather Planner\n\nCheck weather before outdoor recommendations.\n",
    );
    const reviewTool = createSkillWorkshopTool({
      workspaceDir,
      proposalOnly: true,
      updateProposals: true,
      denyCreate: true,
      proposalMutationBudget: { remaining: 3 },
    });

    const actions = (reviewTool.parameters as { properties: { action: { enum: string[] } } })
      .properties.action.enum;
    expect(actions).not.toContain("create");
    expect(actions).toContain("update");
    expect(reviewTool.description).not.toContain("patch, create,");
    expect(reviewTool.description).toContain("Never create a new skill");

    await expect(
      reviewTool.execute("denied-create", {
        action: "create",
        name: "Brand New Skill",
        description: "Should never land",
        proposal_content: "# Brand New Skill\n",
      }),
    ).rejects.toThrow(/creating a new skill is not allowed|review allows only/);

    // 更新这条路必须照旧通：先 read 再 update，产出 kind=update 的 pending 提案。
    await reviewTool.execute("review-read", { action: "read", skill_name: "weather-planner" });
    const update = await reviewTool.execute("review-update", {
      action: "update",
      skill_name: "weather-planner",
      proposal_content:
        "# Weather Planner\n\nCheck weather before outdoor recommendations.\nCheck alerts and timing.\n",
      goal: "建稿前先查预警和时段，避免只看天气导致出行安排撞上大风。",
    });
    expect(update.details).toMatchObject({ status: "pending", kind: "update" });
  });

  it("keeps a user-authored update pending when detached review tries to apply it", async () => {
    const workspaceDir = await tempDirs.make("openclaw-skill-workshop-review-apply-");
    const skillName = "operator-runbook";
    const skillFile = path.join(workspaceDir, "skills", skillName, "SKILL.md");
    await writeWorkspaceSkills(workspaceDir, [
      {
        name: skillName,
        description: "Run an operator-owned procedure",
        body: "# Operator Runbook\n\nCheck the old prerequisite.\n",
      },
    ]);
    const reviewTool = createSkillWorkshopTool({
      workspaceDir,
      env: testState.env,
      proposalOnly: true,
      updateProposals: true,
      proposalMutationBudget: { remaining: 1 },
    });
    await reviewTool.execute("review-read", { action: "read", skill_name: skillName });
    const patched = await reviewTool.execute("review-patch", {
      action: "patch",
      skill_name: skillName,
      old_string: "Check the old prerequisite.",
      new_string: "Check the current prerequisite.",
    });
    const proposalId = (patched.details as { id: string }).id;

    await expect(
      reviewTool.execute("review-apply", { action: "apply", proposal_id: proposalId }),
    ).rejects.toThrow("review allows only");

    const record = await readSkillProposalRecord(proposalId, { env: testState.env });
    expect(record?.status).toBe("pending");
    await expect(fs.readFile(skillFile, "utf8")).resolves.toContain("old prerequisite");
  });

  it("composes patch proposals by replacing the quoted span of the live body", async () => {
    const workspaceDir = await tempDirs.make("openclaw-skill-workshop-review-extend-");
    await seedLiveSkill(
      workspaceDir,
      "weather-planner",
      "Plan around the weather forecast",
      "# Weather Planner\n\nCheck weather before outdoor recommendations.\n",
    );

    const proposalMutationBudget: SkillWorkshopProposalMutationBudget = { remaining: 1 };
    const reviewTool = createSkillWorkshopTool({
      workspaceDir,
      proposalOnly: true,
      updateProposals: true,
      proposalMutationBudget,
    });
    expect(
      (reviewTool.parameters as { properties: { action: { enum: string[] } } }).properties.action
        .enum,
    ).toEqual(
      (
        createSkillWorkshopTool({ workspaceDir }).parameters as {
          properties: { action: { enum: string[] } };
        }
      ).properties.action.enum,
    );

    await expect(
      reviewTool.execute("patch-without-read", {
        action: "patch",
        skill_name: "weather-planner",
        old_string: "Check weather before outdoor recommendations.",
        new_string: "Replacement.",
      }),
    ).rejects.toThrow("read the live skill first");

    await reviewTool.execute("review-read", { action: "read", skill_name: "weather-planner" });
    await expect(
      reviewTool.execute("patch-no-match", {
        action: "patch",
        skill_name: "weather-planner",
        old_string: "Text that is not in the skill.",
        new_string: "Replacement.",
      }),
    ).rejects.toThrow("not found in the live skill body");

    const extended = await reviewTool.execute("review-patch", {
      action: "patch",
      skill_name: "weather-planner",
      old_string: "Check weather before outdoor recommendations.",
      new_string:
        "Check weather before outdoor recommendations.\nCheck alerts and timing before recommending.",
    });

    expect(extended.details).toMatchObject({
      status: "pending",
      kind: "update",
      skillKey: "weather-planner",
    });
    expect((extended.details as { description?: string }).description ?? "").not.toContain(
      "Replacement",
    );
    const inspected = await createSkillWorkshopTool({ workspaceDir }).execute("inspect-extend", {
      action: "inspect",
      proposal_id: (extended.details as { id: string }).id,
    });
    const content = (inspected as { details: { content?: string } }).details.content ?? "";
    const inspectText = (inspected.content[0] as { text: string }).text;
    const proposalBody = content || inspectText;
    expect(proposalBody).toContain("Check weather before outdoor recommendations.");
    expect(proposalBody).toContain("Check alerts and timing before recommending.");
  });

  it("refuses a patch when the skill changed after the read", async () => {
    const workspaceDir = await tempDirs.make("openclaw-skill-workshop-stale-patch-");
    await seedLiveSkill(
      workspaceDir,
      "weather-planner",
      "Plan around the weather forecast",
      "# Weather Planner\n\nCheck weather before outdoor recommendations.\n",
    );

    const proposalMutationBudget: SkillWorkshopProposalMutationBudget = { remaining: 1 };
    const reviewTool = createSkillWorkshopTool({
      workspaceDir,
      proposalOnly: true,
      updateProposals: true,
      proposalMutationBudget,
    });
    await reviewTool.execute("review-read", { action: "read", skill_name: "weather-planner" });
    const liveSkillFile = path.join(workspaceDir, "skills", "weather-planner", "SKILL.md");
    await fs.writeFile(
      liveSkillFile,
      (await fs.readFile(liveSkillFile, "utf8")).replace(
        "Check weather before outdoor recommendations.",
        "Operator-edited steps after the read.",
      ),
    );
    await expect(
      reviewTool.execute("stale-patch", {
        action: "patch",
        skill_name: "weather-planner",
        old_string: "Check weather before outdoor recommendations.",
        new_string: "Replacement.",
      }),
    ).rejects.toThrow("changed since it was read");
    expect(proposalMutationBudget.remaining).toBe(1);
  });

  it("refunds a stale update race so the reviewer can re-read and retry", async () => {
    const workspaceDir = await tempDirs.make("openclaw-skill-workshop-stale-update-race-");
    await seedLiveSkill(
      workspaceDir,
      "weather-planner",
      "Plan around the weather forecast",
      "# Weather Planner\n\nCheck weather before outdoor recommendations.\n",
    );

    const liveSkillFile = path.join(workspaceDir, "skills", "weather-planner", "SKILL.md");
    const operatorEditedSkill = (await fs.readFile(liveSkillFile, "utf8")).replace(
      "Check weather before outdoor recommendations.",
      "Operator-edited steps during proposal creation.",
    );
    let remaining = 1;
    let mutateOnReserve = false;
    const proposalMutationBudget: SkillWorkshopProposalMutationBudget = {
      get remaining() {
        return remaining;
      },
      set remaining(value) {
        remaining = value;
        if (mutateOnReserve && value === 0) {
          mutateOnReserve = false;
          writeFileSync(liveSkillFile, operatorEditedSkill, "utf8");
        }
      },
    };
    const reviewTool = createSkillWorkshopTool({
      workspaceDir,
      proposalOnly: true,
      updateProposals: true,
      proposalMutationBudget,
    });
    await reviewTool.execute("review-read", { action: "read", skill_name: "weather-planner" });

    mutateOnReserve = true;
    await expect(
      reviewTool.execute("stale-update-race", {
        action: "update",
        skill_name: "weather-planner",
        proposal_content: "# Weather Planner\n\nCheck alerts and timing.\n",
        goal: "建稿前先查预警和时段，避免只看天气导致出行安排撞上大风。",
      }),
    ).rejects.toThrow("Skill changed since the reviewer's read");
    expect(proposalMutationBudget.remaining).toBe(1);

    await reviewTool.execute("review-read-again", {
      action: "read",
      skill_name: "weather-planner",
    });
    const update = await reviewTool.execute("review-update-retry", {
      action: "update",
      skill_name: "weather-planner",
      proposal_content:
        "# Weather Planner\n\nOperator-edited steps during proposal creation.\nCheck alerts and timing.\n",
      goal: "建稿前先查预警和时段，避免只看天气导致出行安排撞上大风。",
    });
    expect(update.details).toMatchObject({ status: "pending", kind: "update" });
    expect(proposalMutationBudget.remaining).toBe(0);
  });

  it("rejects oversized growth but permits shrink in review mode", async () => {
    const workspaceDir = await tempDirs.make("openclaw-skill-workshop-review-read-cap-");
    await seedLiveSkill(
      workspaceDir,
      "big-skill",
      "A very large operator skill",
      `# Big Skill\n\n${"A detailed operational line.\n".repeat(1200)}`,
    );

    const reviewTool = createSkillWorkshopTool({
      workspaceDir,
      proposalOnly: true,
      updateProposals: true,
      autonomousCapture: true,
      proposalMutationBudget: { remaining: 1 },
      modelContextWindowTokens: 200_000,
    });
    await expect(
      reviewTool.execute("oversized-create", {
        action: "create",
        name: "too-large",
        description: "An oversized new skill",
        proposal_content: `# Too Large\n\n${"Unbounded detail.\n".repeat(800)}`,
      }),
    ).rejects.toThrow(/autonomous limit is 10,000.*Prune stale steps/);
    const read = await reviewTool.execute("review-read", {
      action: "read",
      skill_name: "big-skill",
    });
    const text = (read.content[0] as { text: string }).text;
    expect(read.details).toMatchObject({ skillKey: "big-skill", contentIncluded: true });
    expect(text).toContain("A detailed operational line.");

    await expect(
      reviewTool.execute("oversized-growth", {
        action: "update",
        skill_name: "big-skill",
        proposal_content: `# Big Skill\n\n${"Longer procedure.\n".repeat(2100)}`,
        goal: "每一步都补上完整的操作说明，避免执行时漏掉前置检查。",
      }),
    ).rejects.toThrow(/autonomous limit is 10,000.*bundled file/);

    const update = await reviewTool.execute("oversized-update", {
      action: "update",
      skill_name: "big-skill",
      proposal_content: `# Big Skill\n\n${"Shorter procedure.\n".repeat(700)}`,
      goal: "删掉重复的操作行，避免技能过长被写入上限拒绝。",
    });
    expect(update.details).toMatchObject({ kind: "update", status: "pending" });
  });

  it("prepares a bounded exact patch for a skill above the read budget", async () => {
    const workspaceDir = await tempDirs.make("openclaw-skill-workshop-review-read-cap-");
    const oldString = "Run the legacy deployment preflight.";
    const secondOldString = "Record the deployment outcome after the preflight.";
    const newString = "Run openclaw doctor and resolve every reported blocker.";
    await seedLiveSkill(
      workspaceDir,
      "big-skill",
      "A very large operator skill",
      `# Big Skill\n\n${"A detailed operational line.\n".repeat(600)}${oldString}\n${secondOldString}\n${"A later operational line.\n".repeat(600)}`,
    );

    const proposalMutationBudget: SkillWorkshopProposalMutationBudget = { remaining: 1 };
    const reviewTool = createSkillWorkshopTool({
      workspaceDir,
      proposalOnly: true,
      updateProposals: true,
      proposalMutationBudget,
      modelContextWindowTokens: 8_192,
    });
    const actionEnum = (reviewTool.parameters as { properties: { action: { enum: string[] } } })
      .properties.action.enum;
    expect(actionEnum).toContain("prepare_patch");

    const read = await reviewTool.execute("review-read", {
      action: "read",
      skill_name: "big-skill",
    });
    const text = (read.content[0] as { text: string }).text;
    expect(read.details).toMatchObject({ skillKey: "big-skill", contentIncluded: false });
    expect(text).toContain("Content omitted");
    expect(text).not.toContain(oldString);

    await expect(
      reviewTool.execute("oversized-patch", {
        action: "patch",
        skill_name: "big-skill",
        old_string: oldString,
        new_string: newString,
      }),
    ).rejects.toThrow("call action=prepare_patch");

    const prepared = await reviewTool.execute("prepare-patch", {
      action: "prepare_patch",
      skill_name: "big-skill",
      old_string: oldString,
    });
    const preparedText = (prepared.content[0] as { text: string }).text;
    expect(prepared.details).toMatchObject({ skillKey: "big-skill", patchPrepared: true });
    expect(preparedText.length).toBeLessThanOrEqual(2_867);
    expect(preparedText).toContain("bounded excerpt, not the complete skill");
    expect(preparedText).toContain(`--- authorized old_string ---\n${oldString}`);

    await expect(
      reviewTool.execute("prepare-second-patch", {
        action: "prepare_patch",
        skill_name: "big-skill",
        old_string: secondOldString,
      }),
    ).rejects.toThrow("already has a prepared patch");

    const retriedReviewTool = createSkillWorkshopTool({
      workspaceDir,
      proposalOnly: true,
      updateProposals: true,
      proposalMutationBudget,
      modelContextWindowTokens: 8_192,
    });
    const patched = await retriedReviewTool.execute("prepared-patch", {
      action: "patch",
      skill_name: "big-skill",
      old_string: oldString,
      new_string: newString,
    });
    expect(patched.details).toMatchObject({ status: "pending", kind: "update" });
    const inspected = await inspectSkillProposal((patched.details as { id: string }).id, {
      workspaceDir,
    });
    expect(inspected?.content).toContain(newString);
    expect(inspected?.content).not.toContain(oldString);
    await expect(
      retriedReviewTool.execute("prepare-after-budget-spent", {
        action: "prepare_patch",
        skill_name: "big-skill",
        old_string: secondOldString,
      }),
    ).rejects.toThrow("reached its proposal mutation limit");
  });

  it("invalidates prepared patch authority on substitution or target change", async () => {
    const workspaceDir = await tempDirs.make("openclaw-skill-workshop-prepared-patch-stale-");
    const oldString = "Run the legacy deployment preflight.";
    await seedLiveSkill(
      workspaceDir,
      "big-skill",
      "A very large operator skill",
      `# Big Skill\n\n${"A detailed operational line.\n".repeat(1200)}${oldString}\n`,
    );
    const proposalMutationBudget: SkillWorkshopProposalMutationBudget = { remaining: 1 };
    const reviewTool = createSkillWorkshopTool({
      workspaceDir,
      proposalOnly: true,
      updateProposals: true,
      proposalMutationBudget,
      modelContextWindowTokens: 8_192,
    });
    await reviewTool.execute("prepare-patch", {
      action: "prepare_patch",
      skill_name: "big-skill",
      old_string: oldString,
    });
    await expect(
      reviewTool.execute("substituted-patch", {
        action: "patch",
        skill_name: "big-skill",
        old_string: "# Big Skill",
        new_string: "# Bigger Skill",
      }),
    ).rejects.toThrow("differs from the prepared exact span");
    await expect(
      reviewTool.execute("replayed-patch", {
        action: "patch",
        skill_name: "big-skill",
        old_string: oldString,
        new_string: "Run the current deployment preflight.",
      }),
    ).rejects.toThrow("call action=prepare_patch");

    await reviewTool.execute("prepare-patch-again", {
      action: "prepare_patch",
      skill_name: "big-skill",
      old_string: oldString,
    });
    const liveSkillFile = path.join(workspaceDir, "skills", "big-skill", "SKILL.md");
    await fs.appendFile(liveSkillFile, "\nOperator edit after preparation.\n");
    await expect(
      reviewTool.execute("stale-prepared-patch", {
        action: "patch",
        skill_name: "big-skill",
        old_string: oldString,
        new_string: "Run the current deployment preflight.",
      }),
    ).rejects.toThrow("changed since the patch was prepared");
    expect(proposalMutationBudget.remaining).toBe(1);
  });

  it("does not refund the review mutation budget after a failed mutation", async () => {
    const workspaceDir = await tempDirs.make("openclaw-skill-workshop-review-failure-");
    const proposalMutationBudget: SkillWorkshopProposalMutationBudget = { remaining: 1 };
    const tool = createSkillWorkshopTool({
      workspaceDir,
      proposalOnly: true,
      proposalMutationBudget,
    });

    await expect(
      tool.execute("call-revise-missing", {
        action: "revise",
        proposal_id: "missing-proposal",
        proposal_content: "# Missing Skill\n",
      }),
    ).rejects.toThrow();
    await expect(
      tool.execute("call-create-after-failure", {
        action: "create",
        name: "Second Mutation",
        description: "Must remain blocked after a failed mutation",
        proposal_content: "# Second Mutation\n",
      }),
    ).rejects.toThrow("reached its proposal mutation limit");
    expect(proposalMutationBudget.completed).toBeUndefined();
    // 2026-11-07：「待修订提案不存在」属于模型自己换个 proposal_id 就能过的校验拒绝，
    // 记 rejectedMutations，不再记 failedMutations —— 否则历史扫描会整批判死成
    // 「扫描未完成：有提案没能保存」（见 review-rejection.ts）。
    expect(proposalMutationBudget.rejectedMutations).toBe(1);
    expect(proposalMutationBudget.failedMutations).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// 1119（用户拍板：未安装的技能不属于自进化）：review run（proposalOnly）里的
// revise 拒绝 create 型提案。现场：product-research 从未安装，历史扫描把创建
// 会话当使用证据、对其 pending 提案落了 revise 反馈。
// ---------------------------------------------------------------------------
describe("Skill Workshop review revise excludes uninstalled (create) proposals", () => {
  it("review run 拒绝对 create 型提案 revise（目标技能从未安装）", async () => {
    const workspaceDir = await tempDirs.make("openclaw-skill-workshop-uninstalled-");
    // 建一个 create 型提案（技能从未落盘）。
    const createTool = createSkillWorkshopTool({ workspaceDir });
    const createResult = await createTool.execute("call-uninstalled-create", {
      action: "create",
      name: "Never Installed",
      description: "Authored in a session but never applied",
      proposal_content: "# Never Installed\n\nDraft body.\n",
    });
    const proposalId = (createResult.details as { id: string }).id;

    // review run（proposalOnly=true，历史扫描/定向回溯形态）里 revise 它 → 拒绝。
    const reviewTool = createSkillWorkshopTool({
      workspaceDir,
      proposalOnly: true,
    });
    await expect(
      reviewTool.execute("call-uninstalled-revise", {
        action: "revise",
        proposal_id: proposalId,
        description: "Evolution feedback that should not land",
      }),
    ).rejects.toThrow("not installed yet (create proposal)");

    // 提案保持 pending（等用户在工坊处理，未被进化链路动过）。
    const record = await readSkillProposalRecord(proposalId, { env: testState.env });
    expect(record?.status).toBe("pending");
  });

  it("非 review run 的手动 revise 不受影响（用户改自己的 create 提案）", async () => {
    const workspaceDir = await tempDirs.make("openclaw-skill-workshop-manual-revise-");
    const createTool = createSkillWorkshopTool({ workspaceDir });
    const createResult = await createTool.execute("call-manual-create", {
      action: "create",
      name: "Manual Draft",
      description: "User will revise this themselves",
      proposal_content: "# Manual Draft\n\nBody.\n",
    });
    const proposalId = (createResult.details as { id: string }).id;

    // 前台工具（无 proposalOnly）= 用户手动路径 → revise 正常放行。
    const revised = await createTool.execute("call-manual-revise", {
      action: "revise",
      proposal_id: proposalId,
      description: "User's own edit",
    });
    const revisedRecord = await readSkillProposalRecord(
      (revised.details as { id: string }).id,
      { env: testState.env },
    );
    expect(revisedRecord?.description).toBe("User's own edit");
  });
});

// ---------------------------------------------------------------------------
// 2026-12-03（技能进化描述文案优化）：工坊卡片上的描述改读提案的 `goal`，为空则回退
// 技能功能介绍。模型不填 `goal`，卡片就悄悄退回老样子且无人察觉 ⇒ 自进化写出的提案
// 必须带 `goal`。只在自进化写提案（proposalOnly + updateProposals）下生效。
// ---------------------------------------------------------------------------
describe("Skill Workshop review requires a change description (goal)", () => {
  const GOAL = "交付前强制跑几何校验，越界和文字溢出当场报错。";

  async function seedWeatherSkill(workspaceDir: string): Promise<void> {
    await seedLiveSkill(
      workspaceDir,
      "weather-planner",
      "Plan around the weather forecast",
      "# Weather Planner\n\nCheck weather before outdoor recommendations.\n",
    );
  }

  it("review run 的 update 不带 goal → 拒绝，且不扣写机会", async () => {
    const workspaceDir = await tempDirs.make("openclaw-skill-workshop-goal-update-");
    await seedWeatherSkill(workspaceDir);
    const proposalMutationBudget: SkillWorkshopProposalMutationBudget = { remaining: 3 };
    const reviewTool = createSkillWorkshopTool({
      workspaceDir,
      proposalOnly: true,
      updateProposals: true,
      proposalMutationBudget,
    });
    await reviewTool.execute("review-read", { action: "read", skill_name: "weather-planner" });

    await expect(
      reviewTool.execute("update-without-goal", {
        action: "update",
        skill_name: "weather-planner",
        proposal_content: "# Weather Planner\n\nCheck alerts and timing.\n",
      }),
    ).rejects.toThrow("missing the change description");
    // 空白串等同缺失。
    await expect(
      reviewTool.execute("update-blank-goal", {
        action: "update",
        skill_name: "weather-planner",
        proposal_content: "# Weather Planner\n\nCheck alerts and timing.\n",
        goal: "   ",
      }),
    ).rejects.toThrow("missing the change description");

    // 拒绝发生在「扣写机会」之前（没进到写提案那一段）：写机会一次都没少，
    // 也不记 failedMutations（后者会让整批扫描被判成「有提案没能保存」）。
    expect(proposalMutationBudget.remaining).toBe(3);
    expect(proposalMutationBudget.failedMutations).toBeUndefined();

    // 补上 goal 就能过，且 goal 落到了 record 上（卡片读的就是它）。
    const update = await reviewTool.execute("update-with-goal", {
      action: "update",
      skill_name: "weather-planner",
      proposal_content: "# Weather Planner\n\nCheck alerts and timing.\n",
      goal: GOAL,
    });
    const record = await readSkillProposalRecord((update.details as { id: string }).id, {
      env: testState.env,
    });
    expect(record?.goal).toBe(GOAL);
  });

  it("review run 的 revise：入参与原提案都没有 goal → 拒绝；原提案已有 goal → 沿用", async () => {
    const workspaceDir = await tempDirs.make("openclaw-skill-workshop-goal-revise-");
    await seedWeatherSkill(workspaceDir);
    // 用非自进化的工具造一条**没有 goal** 的 update 提案（模拟存量提案）。
    const foregroundTool = createSkillWorkshopTool({ workspaceDir });
    const created = await foregroundTool.execute("seed-update", {
      action: "update",
      skill_name: "weather-planner",
      proposal_content: "# Weather Planner\n\nCheck alerts and timing.\n",
    });
    const proposalId = (created.details as { id: string }).id;

    const reviewTool = createSkillWorkshopTool({
      workspaceDir,
      proposalOnly: true,
      updateProposals: true,
    });
    await expect(
      reviewTool.execute("revise-without-goal", {
        action: "revise",
        proposal_id: proposalId,
        proposal_content: "# Weather Planner\n\nCheck alerts and timing.\n",
      }),
    ).rejects.toThrow("missing the change description");

    // 存量提案没有 goal：revise 时补上即可放行。
    const revised = await reviewTool.execute("revise-with-goal", {
      action: "revise",
      proposal_id: proposalId,
      proposal_content: "# Weather Planner\n\nCheck alerts and timing.\n",
      goal: GOAL,
    });
    expect(revised.details).toMatchObject({ id: proposalId });

    // 原提案已有 goal：revise 省略 goal = 沿用原值，不拒绝。
    const revisedAgain = await reviewTool.execute("revise-keep-goal", {
      action: "revise",
      proposal_id: proposalId,
      description: "Plan around weather alerts",
    });
    expect(revisedAgain.details).toMatchObject({ id: proposalId });
    const record = await readSkillProposalRecord(proposalId, { env: testState.env });
    expect(record?.goal).toBe(GOAL);
  });

  // 2026-12-07（测试机 1.2.2：待处理卡片先中文后变成整段英文）：工坊卡片原样显示 `goal`，
  // 所以 `goal` 不仅要有，还得是中文。只在自进化写提案（proposalOnly + updateProposals）下生效。
  it("review run 的 update 带英文 goal → 拒绝，且不扣写机会", async () => {
    const workspaceDir = await tempDirs.make("openclaw-skill-workshop-goal-language-update-");
    await seedWeatherSkill(workspaceDir);
    const proposalMutationBudget: SkillWorkshopProposalMutationBudget = { remaining: 3 };
    const reviewTool = createSkillWorkshopTool({
      workspaceDir,
      proposalOnly: true,
      updateProposals: true,
      proposalMutationBudget,
    });
    await reviewTool.execute("review-read", { action: "read", skill_name: "weather-planner" });
    const englishGoal =
      "Add the table-border recovery observed when the user rejected a generated document for having no table borders.";

    await expect(
      reviewTool.execute("update-english-goal", {
        action: "update",
        skill_name: "weather-planner",
        proposal_content: "# Weather Planner\n\nCheck alerts and timing.\n",
        goal: englishGoal,
      }),
    ).rejects.toThrow("`goal` must be written in Chinese");

    // 拒绝发生在「扣写机会」之前，也不记 failedMutations（同「缺 goal」那条）。
    expect(proposalMutationBudget.remaining).toBe(3);
    expect(proposalMutationBudget.failedMutations).toBeUndefined();

    // 中文里夹带产品名 / 术语是允许的。
    const update = await reviewTool.execute("update-chinese-goal", {
      action: "update",
      skill_name: "weather-planner",
      proposal_content: "# Weather Planner\n\nCheck alerts and timing.\n",
      goal: "生成 docx 前先核对表格边框，缺边框时补上再交付。",
    });
    expect(typeof update.details).toBe("object");
  });

  it("review run 的 revise：入参 goal 是英文 → 拒绝；沿用存量英文 goal → 也拒绝，补中文即可放行", async () => {
    const workspaceDir = await tempDirs.make("openclaw-skill-workshop-goal-language-revise-");
    await seedWeatherSkill(workspaceDir);
    // 用非自进化的工具造一条 **goal 是英文** 的 update 提案（模拟改动前写出的存量提案）。
    const foregroundTool = createSkillWorkshopTool({ workspaceDir });
    const created = await foregroundTool.execute("seed-english-goal-update", {
      action: "update",
      skill_name: "weather-planner",
      proposal_content: "# Weather Planner\n\nCheck alerts and timing.\n",
      goal: "Add table-border recovery.",
    });
    const proposalId = (created.details as { id: string }).id;

    const reviewTool = createSkillWorkshopTool({
      workspaceDir,
      proposalOnly: true,
      updateProposals: true,
    });
    // 沿用原值：原值是英文 ⇒ 拒绝。
    await expect(
      reviewTool.execute("revise-keep-english-goal", {
        action: "revise",
        proposal_id: proposalId,
        proposal_content: "# Weather Planner\n\nCheck alerts and timing.\n",
      }),
    ).rejects.toThrow("`goal` must be written in Chinese");
    // 显式传英文 ⇒ 同样拒绝。
    await expect(
      reviewTool.execute("revise-english-goal", {
        action: "revise",
        proposal_id: proposalId,
        proposal_content: "# Weather Planner\n\nCheck alerts and timing.\n",
        goal: "Keep the English one.",
      }),
    ).rejects.toThrow("`goal` must be written in Chinese");

    // 补上中文 goal 就能过，且 record 上的 goal 被替换成中文。
    const revised = await reviewTool.execute("revise-chinese-goal", {
      action: "revise",
      proposal_id: proposalId,
      proposal_content: "# Weather Planner\n\nCheck alerts and timing.\n",
      goal: GOAL,
    });
    expect(revised.details).toMatchObject({ id: proposalId });
    const record = await readSkillProposalRecord(proposalId, { env: testState.env });
    expect(record?.goal).toBe(GOAL);

    // 改成中文之后：revise 省略 goal = 沿用原值，不拒绝。
    const revisedAgain = await reviewTool.execute("revise-keep-chinese-goal", {
      action: "revise",
      proposal_id: proposalId,
      description: "Plan around weather alerts",
    });
    expect(revisedAgain.details).toMatchObject({ id: proposalId });
  });

  it("非自进化路径（用户在对话里主动改技能）带英文 goal 不受限", async () => {
    const workspaceDir = await tempDirs.make("openclaw-skill-workshop-goal-language-foreground-");
    await seedWeatherSkill(workspaceDir);
    const foregroundTool = createSkillWorkshopTool({ workspaceDir });
    const created = await foregroundTool.execute("foreground-english-goal", {
      action: "update",
      skill_name: "weather-planner",
      proposal_content: "# Weather Planner\n\nCheck alerts and timing.\n",
      goal: "Add table-border recovery.",
    });
    expect(typeof created.details).toBe("object");
  });

  it("review run 带 support_files → 拒绝（自进化只改 SKILL.md，依赖文件回退不了）", async () => {
    const workspaceDir = await tempDirs.make("openclaw-skill-workshop-support-files-");
    await seedWeatherSkill(workspaceDir);
    const proposalMutationBudget: SkillWorkshopProposalMutationBudget = { remaining: 3 };
    const reviewTool = createSkillWorkshopTool({
      workspaceDir,
      proposalOnly: true,
      updateProposals: true,
      proposalMutationBudget,
    });
    await reviewTool.execute("review-read", { action: "read", skill_name: "weather-planner" });

    await expect(
      reviewTool.execute("update-with-support-files", {
        action: "update",
        skill_name: "weather-planner",
        proposal_content: "# Weather Planner\n\nCheck alerts and timing.\n",
        goal: GOAL,
        support_files: [{ path: "references/checklist.md", content: "Check alerts.\n" }],
      }),
    ).rejects.toThrow("only changes SKILL.md");
    // 拒绝发生在扣写机会之前：写机会没少，也不记失败。
    expect(proposalMutationBudget.remaining).toBe(3);
    expect(proposalMutationBudget.failedMutations).toBeUndefined();

    // 去掉 support_files 就能过；技能目录里没有多出依赖文件。
    const update = await reviewTool.execute("update-without-support-files", {
      action: "update",
      skill_name: "weather-planner",
      proposal_content: "# Weather Planner\n\nCheck alerts and timing.\n",
      goal: GOAL,
    });
    expect(update.details).toMatchObject({ status: "pending", kind: "update" });
  });

  it("非自进化的写入不受影响：用户在对话里让模型改技能，可以带依赖文件", async () => {
    const workspaceDir = await tempDirs.make("openclaw-skill-workshop-support-files-fg-");
    await seedWeatherSkill(workspaceDir);
    const foregroundTool = createSkillWorkshopTool({ workspaceDir });

    const update = await foregroundTool.execute("foreground-update-with-support-files", {
      action: "update",
      skill_name: "weather-planner",
      proposal_content: "# Weather Planner\n\nCheck alerts and timing.\n",
      support_files: [{ path: "references/checklist.md", content: "Check alerts.\n" }],
    });
    expect(update.details).toMatchObject({ status: "pending", kind: "update" });
  });

  it("非自进化的写入不受影响：用户在对话里让模型改技能，不带 goal 也能存", async () => {
    const workspaceDir = await tempDirs.make("openclaw-skill-workshop-goal-foreground-");
    await seedWeatherSkill(workspaceDir);
    const foregroundTool = createSkillWorkshopTool({ workspaceDir });

    const update = await foregroundTool.execute("foreground-update-without-goal", {
      action: "update",
      skill_name: "weather-planner",
      proposal_content: "# Weather Planner\n\nCheck alerts and timing.\n",
    });
    expect(update.details).toMatchObject({ status: "pending", kind: "update" });
  });
});
