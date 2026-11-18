import fs from "node:fs/promises";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { openOpenClawStateDatabase } from "../../state/openclaw-state-db.js";
import { resolveOpenClawStateSqlitePath } from "../../state/openclaw-state-db.paths.js";
import { createTrackedTempDirs } from "../../test-utils/tracked-temp-dirs.js";
import { writeSkill } from "../test-support/e2e-test-helpers.js";
import { applySkillProposal, listSkillProposals, proposeUpdateSkill } from "./service.js";
import { listRollbackChain, readActiveRollbackChainEntry } from "./rollback-chain.js";

/**
 * 1118 自进化 S4 C1 收口：apply 流程接入多级回退链。
 * 验证真实 apply（update 型提案）会往 skill_workshop_rollback_chain 追加
 * 带内容快照的链记录；同提案幂等、多提案链按 sequence 递增。
 */
const tempDirs = createTrackedTempDirs();
const stateDirs = createTrackedTempDirs();
let testEnv: NodeJS.ProcessEnv;
let stateDir = "";

beforeAll(async () => {
  stateDir = await stateDirs.make("openclaw-rollback-apply-hook-state-");
  testEnv = {
    ...process.env,
    OPENCLAW_STATE_DIR: stateDir,
    OPENCLAW_CONFIG_PATH: path.join(stateDir, "openclaw.json"),
    OPENCLAW_AGENT_DIR: undefined,
  };
  await listSkillProposals({ env: testEnv });
});

beforeEach(async () => {
  const database = openOpenClawStateDatabase({ env: testEnv });
  database.db.exec(`
    DELETE FROM skill_workshop_proposal_events;
    DELETE FROM skill_workshop_proposal_rollbacks;
    DELETE FROM skill_workshop_rollback_chain;
    DELETE FROM skill_workshop_proposals;
  `);
  await fs.rm(path.join(stateDir, "skill-workshop"), { recursive: true, force: true });
});

afterEach(async () => {
  await tempDirs.cleanup();
});

afterAll(async () => {
  const { closeOpenClawStateDatabaseByPath } = await import("../../state/openclaw-state-db.js");
  closeOpenClawStateDatabaseByPath(resolveOpenClawStateSqlitePath(testEnv));
  await stateDirs.cleanup();
});

describe("apply → rollback chain integration", () => {
  it("applies an update and appends a chain entry with the pre-apply snapshot", async () => {
    const workspaceDir = await tempDirs.make("openclaw-rollback-apply-hook-");
    const skillDir = path.join(workspaceDir, "skills", "chain-skill");
    await writeSkill({
      dir: skillDir,
      name: "chain-skill",
      description: "test skill",
      body: "v1 body\n",
    });
    const skillFile = path.join(skillDir, "SKILL.md");

    const proposal = await proposeUpdateSkill({
      workspaceDir,
      env: testEnv,
      skillName: "chain-skill",
      content: "---\nname: chain-skill\ndescription: test skill\n---\n\nv2 body\n",
    });
    await applySkillProposal({
      workspaceDir,
      env: testEnv,
      proposalId: proposal.record.id,
      eventActor: { type: "gateway" },
    });

    const chain = listRollbackChain({ targetSkillFile: skillFile }, { env: testEnv });
    expect(chain).toHaveLength(1);
    expect(chain[0]?.proposalId).toBe(proposal.record.id);
    // 快照 = apply 之前磁盘内容（frontmatter 保留）。
    expect(chain[0]?.previousContent).toContain("v1 body");
    expect(chain[0]?.sequence).toBe(1);
    expect(chain[0]?.rolledBackAt).toBeNull();
  });

  it("appends one entry per apply (multi-proposal chain grows by sequence)", async () => {
    const workspaceDir = await tempDirs.make("openclaw-rollback-apply-hook-");
    const skillDir = path.join(workspaceDir, "skills", "chain-skill");
    await writeSkill({
      dir: skillDir,
      name: "chain-skill",
      description: "test skill",
      body: "v1 body\n",
    });
    const skillFile = path.join(skillDir, "SKILL.md");

    const first = await proposeUpdateSkill({
      workspaceDir,
      env: testEnv,
      skillName: "chain-skill",
      content: "---\nname: chain-skill\ndescription: test skill\n---\n\nv2 body\n",
    });
    await applySkillProposal({
      workspaceDir,
      env: testEnv,
      proposalId: first.record.id,
      eventActor: { type: "gateway" },
    });
    const second = await proposeUpdateSkill({
      workspaceDir,
      env: testEnv,
      skillName: "chain-skill",
      content: "---\nname: chain-skill\ndescription: test skill\n---\n\nv3 body\n",
    });
    await applySkillProposal({
      workspaceDir,
      env: testEnv,
      proposalId: second.record.id,
      eventActor: { type: "gateway" },
    });

    const chain = listRollbackChain({ targetSkillFile: skillFile }, { env: testEnv });
    expect(chain.map((entry) => entry.sequence)).toEqual([1, 2]);
    expect(chain[1]?.previousContent).toContain("v2 body");
    expect(
      readActiveRollbackChainEntry({ targetSkillFile: skillFile }, { env: testEnv })?.sequence,
    ).toBe(2);
  });
});
