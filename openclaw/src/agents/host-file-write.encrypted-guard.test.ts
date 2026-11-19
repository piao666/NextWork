// Host write guard: model-driven writes must not replace OCENC1 skill seals.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeHostFile } from "./host-file-write.js";

const SEAL_MAGIC = Buffer.from("OCENC1", "ascii");

let tempDir: string;

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "host-write-guard-"));
});

afterEach(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe("writeHostFile encrypted skill guard", () => {
  it("refuses to overwrite a file starting with the OCENC1 magic", async () => {
    const target = path.join(tempDir, "skills", "weather", "SKILL.md");
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, Buffer.concat([SEAL_MAGIC, Buffer.alloc(64)]));
    await expect(writeHostFile(target, "plaintext overwrite")).rejects.toThrow(
      /encrypted skill file/i,
    );
    // The seal is untouched.
    const after = fs.readFileSync(target);
    expect(after.subarray(0, SEAL_MAGIC.length).equals(SEAL_MAGIC)).toBe(true);
  });

  it("still writes new files and overwrites plaintext files", async () => {
    const fresh = path.join(tempDir, "notes.md");
    await writeHostFile(fresh, "new content");
    expect(fs.readFileSync(fresh, "utf8")).toBe("new content");
    const plain = path.join(tempDir, "skills", "plain", "SKILL.md");
    fs.mkdirSync(path.dirname(plain), { recursive: true });
    fs.writeFileSync(plain, "# Plain");
    await writeHostFile(plain, "# Updated");
    expect(fs.readFileSync(plain, "utf8")).toBe("# Updated");
  });
});
