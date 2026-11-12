// Memory-served skill reads: virtual supply for encrypted (readContent) skills,
// realpath/case alias canonicalization with delivery dedupe, and key-material refusal.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { wrapReadToolWithSkillContent } from "./agent-tools.read.js";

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
