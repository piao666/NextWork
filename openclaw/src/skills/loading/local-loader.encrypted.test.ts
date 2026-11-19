// Loader behavior for encrypted skills: decrypt at the single read point,
// attach readContent/encrypted, fail loud with content-free diagnostics.
import { createCipheriv, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadSkillsFromDirSafe, type LocalSkillLoadDiagnostic } from "./local-loader.js";
import { resetSkillDecryptKeysForTests } from "./skill-crypto.js";

const KEY = randomBytes(32);
const KID = "2611a1b2c3d4e5f6";
const MAGIC = Buffer.from("OCENC1", "ascii");

const PLAIN = `---\nname: weather\ndescription: Forecast the weather.\n---\n# Weather\nSecretBodyMarker 12345.`;

function seal(plain: string, dirName: string): Buffer {
  const keyId = Buffer.from(KID, "hex");
  const header = Buffer.concat([MAGIC, Buffer.from([1, keyId.length]), keyId]);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", KEY, nonce);
  cipher.setAAD(Buffer.concat([header, Buffer.from(dirName, "utf8")]));
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([header, nonce, ciphertext, cipher.getAuthTag()]);
}

let skillsRoot: string;
let stateDir: string;
let savedEnv: string | undefined;

function writePlaintextSkill(dirName: string, plain: string): void {
  fs.mkdirSync(path.join(skillsRoot, dirName), { recursive: true });
  fs.writeFileSync(path.join(skillsRoot, dirName, "SKILL.md"), plain, "utf8");
}

function writeKeyfile(): void {
  fs.writeFileSync(
    path.join(stateDir, "skill-decrypt.keyfile"),
    JSON.stringify({ keys: [{ kid: KID, key: KEY.toString("base64") }] }),
    "utf8",
  );
}

beforeEach(() => {
  skillsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "local-loader-enc-"));
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "local-loader-enc-state-"));
  savedEnv = process.env.OPENCLAW_STATE_DIR;
  process.env.OPENCLAW_STATE_DIR = stateDir;
  resetSkillDecryptKeysForTests();
});

afterEach(() => {
  if (savedEnv === undefined) {
    delete process.env.OPENCLAW_STATE_DIR;
  } else {
    process.env.OPENCLAW_STATE_DIR = savedEnv;
  }
  fs.rmSync(skillsRoot, { recursive: true, force: true });
  fs.rmSync(stateDir, { recursive: true, force: true });
  resetSkillDecryptKeysForTests();
});

describe("loadSkillsFromDirSafe with encrypted skills", () => {
  it("decrypts at load, attaches readContent and encrypted, parses frontmatter", () => {
    writePlaintextSkill("weather", PLAIN);
    fs.writeFileSync(path.join(skillsRoot, "weather", "SKILL.md"), seal(PLAIN, "weather"));
    writeKeyfile();
    const { skills, frontmatterByFilePath } = loadSkillsFromDirSafe({
      dir: skillsRoot,
      source: "workspace",
    });
    const skill = skills.find((entry) => entry.name === "weather");
    expect(skill).toBeDefined();
    expect(skill?.readContent).toBe(PLAIN);
    expect(skill?.encrypted).toBe(true);
    expect(frontmatterByFilePath.has(skill?.filePath ?? "")).toBe(true);
  });

  it("drops encrypted skills with a content-free diagnostic when no key exists", () => {
    writePlaintextSkill("weather", PLAIN);
    fs.writeFileSync(path.join(skillsRoot, "weather", "SKILL.md"), seal(PLAIN, "weather"));
    const diagnostics: LocalSkillLoadDiagnostic[] = [];
    const { skills } = loadSkillsFromDirSafe({
      dir: skillsRoot,
      source: "workspace",
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    });
    expect(skills.some((entry) => entry.name === "weather")).toBe(false);
    expect(diagnostics.some((diagnostic) => diagnostic.path.endsWith("SKILL.md"))).toBe(true);
    expect(diagnostics.some((diagnostic) => diagnostic.message.includes("encrypted skill dropped"))).toBe(
      true,
    );
    // Diagnostics never carry the plaintext.
    expect(diagnostics.every((diagnostic) => !diagnostic.message.includes("SecretBodyMarker"))).toBe(
      true,
    );
  });

  it("drops encrypted skills whose directory name no longer matches the AAD", () => {
    writePlaintextSkill("weather", PLAIN);
    fs.writeFileSync(path.join(skillsRoot, "weather", "SKILL.md"), seal(PLAIN, "renamed"));
    writeKeyfile();
    const diagnostics: LocalSkillLoadDiagnostic[] = [];
    const { skills } = loadSkillsFromDirSafe({
      dir: skillsRoot,
      source: "workspace",
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    });
    expect(skills.some((entry) => entry.name === "weather")).toBe(false);
    expect(
      diagnostics.some((diagnostic) => diagnostic.message.includes("auth-failed")),
    ).toBe(true);
  });

  it("leaves plaintext skills without readContent or encrypted fields", () => {
    writePlaintextSkill("plain", PLAIN);
    const { skills } = loadSkillsFromDirSafe({ dir: skillsRoot, source: "workspace" });
    const skill = skills.find((entry) => entry.name === "weather");
    expect(skill).toBeDefined();
    expect(skill?.readContent).toBeUndefined();
    expect(skill?.encrypted).toBeUndefined();
  });
});
