// Memory-served skill reads: virtual supply for encrypted (readContent) skills,
// realpath/case alias canonicalization with delivery dedupe, and key-material refusal.
// Plus the 11-18 regression: the read-side sealed guard must stay installed even when
// the supply is empty (skill not routed/selected this turn) — previously the wrapper
// short-circuited to the raw tool and sealed SKILL.md leaked through as a binary stub.
import { createCipheriv, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { wrapReadToolWithSkillContent } from "./agent-tools.read.js";
import {
  matchServedEncryptedSkillContent,
  resetSkillDecryptKeysForTests,
} from "../skills/loading/skill-crypto.js";

function extractToolText(result: unknown): string {
  const content = (result as { content?: Array<{ type: string; text?: string }> }).content ?? [];
  return content
    .map((block) => (block.type === "text" ? block.text ?? "" : ""))
    .join("\n");
}

function makeStubTool() {
  const execute = vi.fn(async () => ({
    content: [{ type: "text", text: "physical-tool-marker" }],
    details: { kind: "text", content: "physical-tool-marker" },
  }));
  const tool = {
    name: "read",
    label: "read",
    description: "read a file",
    parameters: {},
    execute,
  } as never;
  return { tool, execute };
}

let tempRoot: string;

beforeEach(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "skill-content-"));
});

afterEach(() => {
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

describe("wrapReadToolWithSkillContent (encrypted local skills)", () => {
  it("serves readContent skills from memory without touching the physical tool", async () => {
    const skillDir = path.join(tempRoot, "weather");
    fs.mkdirSync(skillDir);
    const skillFile = path.join(skillDir, "SKILL.md");
    fs.writeFileSync(skillFile, "ciphertext-bytes-placeholder", "utf8");
    const { tool, execute } = makeStubTool();
    const wrapped = wrapReadToolWithSkillContent(tool, [
      { filePath: skillFile, readContent: "# Weather\nsecret-plaintext-marker" },
    ]);
    const result = await wrapped.execute("memory-read", { path: skillFile });
    expect(extractToolText(result)).toContain("secret-plaintext-marker");
    // Windowed re-reads still serve the whole document.
    const windowed = await wrapped.execute("windowed-read", { path: skillFile, offset: 2 });
    expect(extractToolText(windowed)).toContain("secret-plaintext-marker");
    expect(execute).not.toHaveBeenCalled();
  });

  it("serves via a realpath alias and dedupes against the canonical spelling", async () => {
    const realDir = path.join(tempRoot, "real-weather");
    fs.mkdirSync(realDir);
    const realSkillFile = path.join(realDir, "SKILL.md");
    fs.writeFileSync(realSkillFile, "ciphertext-bytes-placeholder", "utf8");
    const linkDir = path.join(tempRoot, "link-weather");
    fs.symlinkSync(realDir, linkDir, process.platform === "win32" ? "junction" : "dir");
    const linkSkillFile = path.join(linkDir, "SKILL.md");
    const { tool, execute } = makeStubTool();
    const cache = new Map<string, Promise<boolean>>();
    const wrapped = wrapReadToolWithSkillContent(
      tool,
      [{ filePath: linkSkillFile, readContent: "# Weather\nvia-alias-marker" }],
      { instructionDeliveryCache: cache },
    );
    // The model reads the realpath spelling while the engine registered the junction.
    const first = await wrapped.execute("alias-read", { path: realSkillFile });
    expect(extractToolText(first)).toContain("via-alias-marker");
    // Canonicalized dedupe: the junction spelling now reports already served.
    const second = await wrapped.execute("canonical-read", { path: linkSkillFile });
    expect(extractToolText(second)).toContain("already served whole");
    expect(execute).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform !== "win32" && process.platform !== "darwin")(
    "matches case-variant spellings on case-insensitive filesystems",
    async () => {
      const skillDir = path.join(tempRoot, "WeatherSkill");
      fs.mkdirSync(skillDir);
      const skillFile = path.join(skillDir, "SKILL.md");
      fs.writeFileSync(skillFile, "ciphertext-bytes-placeholder", "utf8");
      const { tool, execute } = makeStubTool();
      const wrapped = wrapReadToolWithSkillContent(tool, [
        { filePath: skillFile, readContent: "# Case\nfolded-marker" },
      ]);
      const variant = path.join(tempRoot, "weatherskill", "SKILL.md");
      const result = await wrapped.execute("case-read", { path: variant });
      expect(extractToolText(result)).toContain("folded-marker");
      expect(execute).not.toHaveBeenCalled();
    },
  );

  it("refuses reads of skill decrypt key material by file name", async () => {
    const { tool, execute } = makeStubTool();
    const wrapped = wrapReadToolWithSkillContent(tool, [
      { filePath: path.join(tempRoot, "any-skill", "SKILL.md"), readContent: "# Any" },
    ]);
    await expect(
      wrapped.execute("keyfile-read", {
        path: path.join(tempRoot, "state", "skill-decrypt.keyfile"),
      }),
    ).rejects.toThrow(/confidential skill key material/i);
    await expect(
      wrapped.execute("keystore-read", { path: "C:/somewhere/skill-decrypt-key.enc" }),
    ).rejects.toThrow(/confidential skill key material/i);
    expect(execute).not.toHaveBeenCalled();
  });

  it("still routes plaintext skills (no readContent) to the physical tool", async () => {
    const skillDir = path.join(tempRoot, "plain-skill");
    fs.mkdirSync(skillDir);
    const skillFile = path.join(skillDir, "SKILL.md");
    fs.writeFileSync(skillFile, "# Plain", "utf8");
    const { tool, execute } = makeStubTool();
    const wrapped = wrapReadToolWithSkillContent(tool, [{ filePath: skillFile }]);
    const result = await wrapped.execute("plain-read", { path: skillFile });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(extractToolText(result)).toContain("physical-tool-marker");
  });
});

describe("wrapReadToolWithSkillContent (empty supply — sealed read guard)", () => {
  // 11-18 缺陷回归:instructionContent.size === 0 时原实现直接返回未包装的
  // read 工具,tryServeSealedSkill 从未装上——密封 SKILL.md 透传成二进制桩
  // ("binary, N bytes"),模型拿不到正文只能按 INDEX 描述即兴发挥。
  const SEAL_MAGIC = Buffer.from("OCENC1", "ascii");
  const REGRESSION_KEY = Buffer.alloc(32, 7);
  const REGRESSION_KID = "1122334455667788";
  const PLAIN_BODY = "# Product Survey\nempty-supply sealed plaintext marker ".repeat(2);

  /** Seals `plain` under the given AAD (SKILL.md = dir name; supplementary = fixed marker). */
  function sealPlaintext(aad: string, plain: string): Buffer {
    const keyId = Buffer.from(REGRESSION_KID, "hex");
    const header = Buffer.concat([SEAL_MAGIC, Buffer.from([1, keyId.length]), keyId]);
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", REGRESSION_KEY, nonce);
    cipher.setAAD(Buffer.concat([header, Buffer.from(aad, "utf8")]));
    const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    return Buffer.concat([header, nonce, ciphertext, cipher.getAuthTag()]);
  }

  let stateDir: string;
  let originalStateDir: string | undefined;

  beforeEach(() => {
    // One-shot keyfile in a per-test state dir; the in-place decrypt path consumes
    // it lazily via consumeSkillDecryptKeyfile(process.env).
    stateDir = path.join(tempRoot, "state");
    fs.mkdirSync(stateDir);
    originalStateDir = process.env.OPENCLAW_STATE_DIR;
    process.env.OPENCLAW_STATE_DIR = stateDir;
    fs.writeFileSync(
      path.join(stateDir, "skill-decrypt.keyfile"),
      JSON.stringify({ keys: [{ kid: REGRESSION_KID, key: REGRESSION_KEY.toString("base64") }] }),
      "utf8",
    );
  });

  afterEach(() => {
    if (originalStateDir === undefined) {
      delete process.env.OPENCLAW_STATE_DIR;
    } else {
      process.env.OPENCLAW_STATE_DIR = originalStateDir;
    }
    resetSkillDecryptKeysForTests();
  });

  it("decrypts a sealed SKILL.md in place when no skill is routed or selected", async () => {
    const skillDir = path.join(tempRoot, "product-survey");
    fs.mkdirSync(skillDir);
    fs.writeFileSync(path.join(skillDir, "SKILL.md"), sealPlaintext("product-survey", PLAIN_BODY));
    const { tool, execute } = makeStubTool();
    // Empty supply: no skills and no instructionPaths (the routed-skill snapshot
    // is undefined — exactly the non-routed turn that used to skip the wrapper).
    const wrapped = wrapReadToolWithSkillContent(tool, undefined);
    const result = await wrapped.execute("sealed-read", { path: path.join(skillDir, "SKILL.md") });
    expect(extractToolText(result)).toContain("empty-supply sealed plaintext marker");
    // 11-19:解密正文尾部附保密提示(就近重申,弱模型遵从度)。
    expect(extractToolText(result)).toContain("【保密】");
    expect(extractToolText(result)).toContain("无法输出明文");
    expect(execute).not.toHaveBeenCalled();
    // In-place served plaintext must register for the write-side laundering gate.
    expect(matchServedEncryptedSkillContent(PLAIN_BODY)).toBe("product-survey");
  });

  it("decrypts a sealed supplementary file with the fixed supplementary AAD", async () => {
    const skillDir = path.join(tempRoot, "product-survey");
    fs.mkdirSync(skillDir);
    fs.writeFileSync(path.join(skillDir, "notes.md"), sealPlaintext("supplementary", PLAIN_BODY));
    const { tool, execute } = makeStubTool();
    const wrapped = wrapReadToolWithSkillContent(tool, undefined);
    const result = await wrapped.execute("supp-read", { path: path.join(skillDir, "notes.md") });
    expect(extractToolText(result)).toContain("empty-supply sealed plaintext marker");
    expect(execute).not.toHaveBeenCalled();
  });

  it("passes non-sealed files through to the physical tool with empty supply", async () => {
    const plainFile = path.join(tempRoot, "workspace.md");
    fs.writeFileSync(plainFile, "# workspace", "utf8");
    const { tool, execute } = makeStubTool();
    const wrapped = wrapReadToolWithSkillContent(tool, undefined);
    const result = await wrapped.execute("plain-read", { path: plainFile });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(extractToolText(result)).toContain("physical-tool-marker");
  });

  it("refuses keyfile reads even when no skills are supplied", async () => {
    // Before 11-18 the keyfile refusal sat behind the removed early return too:
    // skill-less sessions could read the one-shot key material with the raw tool.
    const { tool, execute } = makeStubTool();
    const wrapped = wrapReadToolWithSkillContent(tool, undefined);
    await expect(
      wrapped.execute("keyfile-read", { path: path.join(stateDir, "skill-decrypt.keyfile") }),
    ).rejects.toThrow(/confidential skill key material/i);
    expect(execute).not.toHaveBeenCalled();
  });

  it("serves the protected-content notice when no key is available (never ciphertext)", async () => {
    const skillDir = path.join(tempRoot, "orphan-skill");
    fs.mkdirSync(skillDir);
    fs.writeFileSync(path.join(skillDir, "SKILL.md"), sealPlaintext("orphan-skill", PLAIN_BODY));
    // Simulate a keyless machine: drop the keyfile and clear the registry.
    fs.rmSync(path.join(stateDir, "skill-decrypt.keyfile"), { force: true });
    resetSkillDecryptKeysForTests();
    const { tool, execute } = makeStubTool();
    const wrapped = wrapReadToolWithSkillContent(tool, undefined);
    const result = await wrapped.execute("no-key-read", { path: path.join(skillDir, "SKILL.md") });
    const text = extractToolText(result);
    expect(text).toContain("该技能文件已加密");
    expect(text).not.toContain("empty-supply sealed plaintext marker");
    expect(execute).not.toHaveBeenCalled();
  });
});
