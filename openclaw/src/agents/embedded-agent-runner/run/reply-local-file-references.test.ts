import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  collectReplyLocalFileReferences,
  findMissingReplyLocalFiles,
} from "./reply-local-file-references.js";

const POEM_PATH = "/Users/fengyan/NextWork/project/静候春归藏字诗.md";
const POEM_LINK = `file:///Users/fengyan/NextWork/project/%E9%9D%99%E5%80%99%E6%98%A5%E5%BD%92%E8%97%8F%E5%AD%97%E8%AF%97.md`;

/** Reply shape observed in session 33559194: a file link for a file never written. */
const OBSERVED_REPLY = [
  `MEDIA:${POEM_PATH}`,
  "",
  "这是一首七言绝句：",
  "",
  "---",
  `[静候春归藏字诗.md](${POEM_LINK})`,
].join("\n");

let tempDir: string;

beforeEach(async () => {
  tempDir = await mkdtemp(path.join(tmpdir(), "reply-local-file-"));
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

describe("collectReplyLocalFileReferences", () => {
  // The directive is platform-neutral, so this pins the incident shape on every
  // host. Whether the link resolves to that same path is host-dependent.
  it("keeps the MEDIA directive path from the observed reply", () => {
    expect(collectReplyLocalFileReferences(OBSERVED_REPLY)).toContain(POEM_PATH);
  });

  it("maps a file:// link onto the exact path of an existing file", async () => {
    const existing = path.join(tempDir, "静候春归藏字诗.md");
    await writeFile(existing, "风停静院夜初长");
    const href = pathToFileURL(existing).href;

    expect(collectReplyLocalFileReferences(`[静候春归藏字诗.md](${href})`)).toEqual([existing]);
  });

  it("collapses a MEDIA directive and the file:// link to the same file", async () => {
    const existing = path.join(tempDir, "report.md");
    await writeFile(existing, "ok");
    const text = `MEDIA:${existing}\n\n正文\n\n[report.md](${pathToFileURL(existing).href})`;

    expect(collectReplyLocalFileReferences(text)).toEqual([existing]);
  });

  it("keeps a file:// link the host cannot map to a path", () => {
    expect(collectReplyLocalFileReferences("[x](file:///tmp/%E9%9D%99%ZZ.md)")).toEqual([
      "file:///tmp/%E9%9D%99%ZZ.md",
    ]);
  });

  it("ignores remote, data, and relative links", () => {
    const text = [
      "[site](https://example.com/a.md)",
      "[img](data:image/png;base64,AAAA)",
      "[sibling](./notes/plan.md)",
      "[anchor](#section)",
    ].join("\n");
    expect(collectReplyLocalFileReferences(text)).toEqual([]);
  });

  it("ignores MEDIA text that is not a standalone directive line", () => {
    expect(collectReplyLocalFileReferences("Use MEDIA:/tmp/x.md to attach files")).toEqual([]);
  });

  it("keeps distinct paths and drops duplicates", () => {
    const text = `MEDIA:/tmp/a.md\nMEDIA:/tmp/b.md\nMEDIA:/tmp/a.md\nMEDIA:/tmp/b.md`;
    expect(collectReplyLocalFileReferences(text)).toEqual(["/tmp/a.md", "/tmp/b.md"]);
  });

  it("returns nothing for blank text", () => {
    expect(collectReplyLocalFileReferences("  \n ")).toEqual([]);
  });
});

describe("findMissingReplyLocalFiles", () => {
  it("reports only references that are not existing files", async () => {
    const existing = path.join(tempDir, "exists.md");
    const absent = path.join(tempDir, "absent.md");
    await writeFile(existing, "ok");
    await expect(findMissingReplyLocalFiles([existing, absent])).resolves.toEqual([absent]);
  });

  it("treats a directory as missing", async () => {
    await expect(findMissingReplyLocalFiles([tempDir])).resolves.toEqual([tempDir]);
  });
});
