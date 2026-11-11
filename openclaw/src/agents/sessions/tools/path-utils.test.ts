import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { getReadPathVariants, redirectLegacyHomePath, resolveToCwd } from "./path-utils.js";

describe("resolveToCwd", () => {
  const cwd = path.resolve("workspace");

  it("resolves ordinary relative paths against cwd", () => {
    expect(resolveToCwd("notes/today.md", cwd)).toBe(path.resolve(cwd, "notes/today.md"));
  });

  it("keeps Unicode spaces in the destination path", () => {
    const nnbsp = "Screenshot 9.30\u202FAM.png";
    const ascii = "Screenshot 9.30 AM.png";
    expect(resolveToCwd(nnbsp, cwd)).toBe(path.resolve(cwd, nnbsp));
    expect(resolveToCwd(nnbsp, cwd)).not.toBe(path.resolve(cwd, ascii));
  });

  it("resolves valid file URLs to their filesystem path", () => {
    const target = path.resolve(cwd, "notes.txt");
    expect(resolveToCwd(pathToFileURL(target).href, cwd)).toBe(target);
  });

  it("keeps malformed file URLs on the ordinary relative-path path", () => {
    const malformed = "file://%";
    expect(resolveToCwd(malformed, cwd)).toBe(path.resolve(cwd, malformed));
  });

  it.runIf(process.platform === "win32")(
    "expands a Windows-style home prefix against the OS home",
    () => {
      const homeDir = process.env.HOME ?? os.homedir();
      expect(resolveToCwd("~\\notes.txt", cwd)).toBe(path.resolve(homeDir, "notes.txt"));
    },
  );

  it.runIf(process.platform !== "win32")(
    "keeps a backslash-prefixed tilde literal on POSIX",
    () => {
      expect(resolveToCwd("~\\notes.txt", cwd)).toBe(path.resolve(cwd, "~\\notes.txt"));
    },
  );
});

describe("getReadPathVariants", () => {
  it("keeps the parent path unchanged for every filename fallback", () => {
    const cwd = path.resolve("workspace");
    const parent = path.join(cwd, "cafe\u0301 d'accord 9.30 PM\u202Farchive");
    const filePath = path.join(parent, "re\u0301sume\u0301 9.30 PM d'accord.txt");
    const variants = getReadPathVariants(filePath);

    expect(variants.length).toBeGreaterThan(0);
    expect(new Set(variants.map((variant) => path.dirname(variant)))).toEqual(new Set([parent]));
  });
});

describe("redirectLegacyHomePath (LobsterAI legacy home adoption)", () => {
  // Mirrors the desktop app layout: OPENCLAW_HOME points at a versioned home
  // (`<root>/openclaw-8.1`) whose sibling `<root>/openclaw` is the retired
  // 6.1-era home that long-lived sessions keep referencing verbatim.
  const root = path.resolve("userData");
  const liveHome = path.join(root, "openclaw-8.1");
  const legacyHome = path.join(root, "openclaw");
  const env = { OPENCLAW_HOME: liveHome };

  it("rewrites absolute paths under the legacy home into the live home", () => {
    const legacyNote = path.join(
      legacyHome,
      "state",
      "workspace-main",
      "memory",
      "2026-11-09.md",
    );
    expect(redirectLegacyHomePath(legacyNote, env)).toBe(
      path.join(liveHome, "state", "workspace-main", "memory", "2026-11-09.md"),
    );
  });

  it("leaves paths inside the live home untouched", () => {
    const liveNote = path.join(liveHome, "state", "workspace-main", "memory", "2026-11-09.md");
    expect(redirectLegacyHomePath(liveNote, env)).toBe(liveNote);
  });

  it("leaves unrelated trees and the legacy home prefix's near-collisions untouched", () => {
    // Same prefix letters but a different directory name \u2014 must NOT match
    // (the live home itself is `openclaw-8.1`, one separator short).
    expect(redirectLegacyHomePath(liveHome, env)).toBe(liveHome);
    const outside = path.join(root, "other-project", "memory", "2026-11-09.md");
    expect(redirectLegacyHomePath(outside, env)).toBe(outside);
    const homeItself = path.join(legacyHome);
    expect(redirectLegacyHomePath(homeItself, env)).toBe(homeItself);
  });

  it("passes through when OPENCLAW_HOME is unset or names the legacy dir", () => {
    const legacyNote = path.join(legacyHome, "state", "memory.md");
    expect(redirectLegacyHomePath(legacyNote, {})).toBe(legacyNote);
    expect(redirectLegacyHomePath(legacyNote, { OPENCLAW_HOME: legacyHome })).toBe(legacyNote);
  });

  it("applies through resolveToCwd so every session file tool follows the redirect", () => {
    const previous = process.env.OPENCLAW_HOME;
    process.env.OPENCLAW_HOME = liveHome;
    try {
      const legacyNote = path.join(legacyHome, "state", "workspace-main", "memory", "today.md");
      expect(resolveToCwd(legacyNote, path.resolve("workspace"))).toBe(
        path.join(liveHome, "state", "workspace-main", "memory", "today.md"),
      );
    } finally {
      if (previous === undefined) {
        delete process.env.OPENCLAW_HOME;
      } else {
        process.env.OPENCLAW_HOME = previous;
      }
    }
  });
});
