// Workshop gates for encrypted skills: G1 writable-list exclusion, G2 assert refusal,
// G3 read refusal, and pending-proposal filtering when targets become encrypted.
import { createCipheriv, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  closeOpenClawStateDatabaseByPath,
  openOpenClawStateDatabase,
} from "../../state/openclaw-state-db.js";
import { resolveOpenClawStateSqlitePath } from "../../state/openclaw-state-db.paths.js";
import { createTrackedTempDirs } from "../../test-utils/tracked-temp-dirs.js";
import { resetSkillsRefreshStateForTest } from "../runtime/refresh-state.js";
import { writeSkill } from "../test-support/e2e-test-helpers.js";
import {
  ENCRYPTED_SKILL_NOT_EDITABLE_PREFIX,
  readWorkspaceSkillFile,
} from "../lifecycle/workspace-skill-write.js";
import {
  assertWritableSkillTarget,
  listWritableWorkspaceSkillSummaries,
} from "./workspace-skill-read.js";
import {
  inspectSkillProposal,
  listSkillProposals,
  proposeCreateSkill,
  proposeUpdateSkill,
} from "./service.js";
import { buildWorkspaceSkillStatus } from "../discovery/status.js";

const tempDirs = createTrackedTempDirs();
const stateDirs = createTrackedTempDirs();
let testEnv: NodeJS.ProcessEnv;
let stateDir = "";

const SEAL_MAGIC = Buffer.from("OCENC1", "ascii");
// Fixed key so the loader can decrypt seals in these tests (a sealed skill with
// no available key is dropped by the loader fail-loud, never reaching the gates).
const GATE_KEY = randomBytes(32);
const GATE_KID = "2611a1b2c3d4e5f6";

/** Produces a minimal valid OCENC1 v1 seal decryptable with GATE_KEY (AAD = dir name). */
function sealPlaceholder(dirName: string): Buffer {
  const keyId = Buffer.from(GATE_KID, "hex");
  const header = Buffer.concat([SEAL_MAGIC, Buffer.from([1, keyId.length]), keyId]);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", GATE_KEY, nonce);
  cipher.setAAD(Buffer.concat([header, Buffer.from(dirName, "utf8")]));
  const ciphertext = Buffer.concat([cipher.update("sealed"), cipher.final()]);
  return Buffer.concat([header, nonce, ciphertext, cipher.getAuthTag()]);
}

/** Drops the one-shot keyfile the engine loader probes and consumes. */
async function writeGateKeyfile(): Promise<void> {
  await fs.writeFile(
    path.join(stateDir, "skill-decrypt.keyfile"),
    JSON.stringify({ keys: [{ kid: GATE_KID, key: GATE_KEY.toString("base64") }] }),
    "utf8",
  );
}

async function makeWorkspace(): Promise<string> {
  return await tempDirs.make("openclaw-skill-encrypted-gates-");
}

async function sealSkillFile(skillFile: string): Promise<void> {
  const dirName = path.basename(path.dirname(skillFile));
  await fs.writeFile(skillFile, sealPlaceholder(dirName));
}

beforeAll(async () => {
  stateDir = await stateDirs.make("openclaw-skill-encrypted-gates-state-");
  testEnv = {
    ...process.env,
    OPENCLAW_STATE_DIR: stateDir,
    OPENCLAW_CONFIG_PATH: path.join(stateDir, "openclaw.json"),
    OPENCLAW_AGENT_DIR: undefined,
  };
  await listSkillProposals({ env: testEnv });
});

beforeEach(async () => {
  vi.stubEnv("OPENCLAW_STATE_DIR", stateDir);
  vi.stubEnv("OPENCLAW_CONFIG_PATH", path.join(stateDir, "openclaw.json"));
  vi.stubEnv("OPENCLAW_AGENT_DIR", undefined);
  const database = openOpenClawStateDatabase({ env: testEnv });
  database.db.exec(`
    DELETE FROM skill_workshop_proposal_events;
    DELETE FROM skill_workshop_proposal_rollbacks;
    DELETE FROM skill_workshop_proposals;
  `);
  await fs.rm(path.join(stateDir, "skill-workshop"), { recursive: true, force: true });
});

afterEach(async () => {
  resetSkillsRefreshStateForTest();
  await tempDirs.cleanup();
});

afterAll(async () => {
  closeOpenClawStateDatabaseByPath(resolveOpenClawStateSqlitePath(testEnv));
  vi.unstubAllEnvs();
  await stateDirs.cleanup();
});

describe("workshop gates for encrypted skills", () => {
  it("G3: readWorkspaceSkillFile refuses encrypted targets but keeps null for missing files", async () => {
    const workspaceDir = await makeWorkspace();
    const skillDir = path.join(workspaceDir, "skills", "sealed-skill");
    await writeSkill({
      dir: skillDir,
      name: "sealed-skill",
      description: "Sealed away.",
      body: "# Sealed",
    });
    const skillFile = path.join(skillDir, "SKILL.md");
    expect(typeof (await readWorkspaceSkillFile(skillFile))).toBe("string");
    await sealSkillFile(skillFile);
    await expect(readWorkspaceSkillFile(skillFile)).rejects.toThrow(
      ENCRYPTED_SKILL_NOT_EDITABLE_PREFIX,
    );
    await expect(
      readWorkspaceSkillFile(path.join(workspaceDir, "skills", "missing", "SKILL.md")),
    ).resolves.toBeNull();
  });

  it("G2: assertWritableSkillTarget refuses encrypted targets (assert body sniff)", async () => {
    const workspaceDir = await makeWorkspace();
    const skillDir = path.join(workspaceDir, "skills", "assert-skill");
    await writeSkill({
      dir: skillDir,
      name: "assert-skill",
      description: "Asserted.",
      body: "# Assert",
    });
    const status = buildWorkspaceSkillStatus(workspaceDir, {});
    const entry = status.skills.find((skill) => skill.name === "assert-skill");
    expect(entry).toBeDefined();
    expect(() => assertWritableSkillTarget(workspaceDir, entry!)).not.toThrow();
    await sealSkillFile(entry!.filePath);
    expect(() => assertWritableSkillTarget(workspaceDir, entry!)).toThrow(
      ENCRYPTED_SKILL_NOT_EDITABLE_PREFIX,
    );
  });

  it("G1: listWritableWorkspaceSkillSummaries excludes encrypted skills", async () => {
    const workspaceDir = await makeWorkspace();
    const plainDir = path.join(workspaceDir, "skills", "plain-skill");
    await writeSkill({
      dir: plainDir,
      name: "plain-skill",
      description: "Stays writable.",
      body: "# Plain",
    });
    const encDir = path.join(workspaceDir, "skills", "enc-skill");
    await writeSkill({
      dir: encDir,
      name: "enc-skill",
      description: "Sealed away.",
      body: "# Enc",
    });
    await sealSkillFile(path.join(encDir, "SKILL.md"));
    resetSkillsRefreshStateForTest();
    const summaries = listWritableWorkspaceSkillSummaries(workspaceDir, { env: testEnv });
    const names = summaries.map((summary) => summary.name);
    expect(names).toContain("plain-skill");
    expect(names).not.toContain("enc-skill");
  });

  it("G2 via service: proposeUpdateSkill refuses encrypted live skills", async () => {
    const workspaceDir = await makeWorkspace();
    const skillDir = path.join(workspaceDir, "skills", "no-update");
    await writeSkill({
      dir: skillDir,
      name: "no-update",
      description: "Cannot be updated.",
      body: "# No Update",
    });
    await sealSkillFile(path.join(skillDir, "SKILL.md"));
    await writeGateKeyfile();
    resetSkillsRefreshStateForTest();
    // 两种都是安全拒绝:技能在状态扫描里可见时 G2 断言拒(带前缀);
    // 不可见时(本机无钥被 loader fail-loud 丢弃)以 "Skill not found" fail-closed。
    await expect(
      proposeUpdateSkill({
        workspaceDir,
        env: testEnv,
        skillName: "no-update",
        content: "# Attempted overwrite",
      }),
    ).rejects.toThrow(/not workshop-editable|Skill not found/);
  });

  it("filters pending create proposals whose targets became encrypted", async () => {
    const workspaceDir = await makeWorkspace();
    const proposal = await proposeCreateSkill({
      workspaceDir,
      env: testEnv,
      name: "Pre Encryption Skill",
      description: "Target becomes encrypted after proposal creation.",
      content: "# Pre Encryption Skill\n",
    });
    await fs.mkdir(proposal.record.target.skillDir, { recursive: true });
    await fs.writeFile(
      proposal.record.target.skillFile,
      sealPlaceholder(path.basename(proposal.record.target.skillDir)),
    );

    const listed = await listSkillProposals({ workspaceDir, env: testEnv });
    expect(listed.proposals.some((entry) => entry.id === proposal.record.id)).toBe(false);
    const inspected = await inspectSkillProposal(proposal.record.id, {
      workspaceDir,
      env: testEnv,
    });
    expect(inspected?.record.status).toBe("stale");
    expect(inspected?.record.statusReason).toContain("encrypted");
  });

  it("filters pending update proposals whose targets became encrypted", async () => {
    const workspaceDir = await makeWorkspace();
    const skillDir = path.join(workspaceDir, "skills", "late-seal");
    await writeSkill({
      dir: skillDir,
      name: "late-seal",
      description: "Sealed after a proposal targets it.",
      body: "# Late Seal",
    });
    const proposal = await proposeUpdateSkill({
      workspaceDir,
      env: testEnv,
      skillName: "late-seal",
      content: "# Late Seal\n\nProposed change.\n",
    });
    await sealSkillFile(path.join(skillDir, "SKILL.md"));

    const listed = await listSkillProposals({ workspaceDir, env: testEnv });
    expect(listed.proposals.some((entry) => entry.id === proposal.record.id)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 1119（加密分支合并对齐）：自进化 S1-S5 与加密技能的边界。
// 加密分支的工坊三道闸（G1/G2/G3）在分叉点之前，不知道 1118 的自进化新链路；
// 这里锁 S3 候选枚举的显式排除闸（与三道闸同一判据 isEncryptedSkillFileSync）。
// S1/S4/S5 的排除闸分别是 runner 内 skip、rollback skipped、网关 error，
// 由各文件自有测试覆盖；此处只锁共享的枚举层。
// ---------------------------------------------------------------------------
describe("self-evolution encrypted skill exclusion (1119 合并对齐)", () => {
  it("S3 候选枚举剔除加密技能（listTrackedSkillFiles）", async () => {
    const workspaceDir = await makeWorkspace();
    const plainFile = path.join(workspaceDir, "skills", "plain-skill", "SKILL.md");
    const encFile = path.join(workspaceDir, "skills", "enc-skill", "SKILL.md");
    await fs.mkdir(path.dirname(plainFile), { recursive: true });
    await fs.mkdir(path.dirname(encFile), { recursive: true });
    await fs.writeFile(plainFile, '---\nname: plain-skill\ndescription: d\n---\nbody', 'utf8');
    // 伪密文：判据只认前 6 字节 OCENC1 magic（isEncryptedSkillFileSync 的嗅探）。
    await fs.writeFile(encFile, Buffer.concat([SEAL_MAGIC, Buffer.from("ciphertext")]));

    const database = openOpenClawStateDatabase({ env: testEnv });
    for (const file of [plainFile, encFile]) {
      database.db
        .prepare(
          `INSERT INTO skill_usage_sessions (
            skill_file, session_id, first_used_at_ms, last_used_at_ms, agent_id, use_count
          ) VALUES (?, ?, 1, 1, 'main', 1)`,
        )
        .run(file, `s-${path.basename(path.dirname(file))}`);
    }

    const { listTrackedSkillFiles } = await import("./curator.js");
    const files = listTrackedSkillFiles({ env: testEnv });
    expect(files).toContain(plainFile);
    expect(files).not.toContain(encFile);
  });
});
