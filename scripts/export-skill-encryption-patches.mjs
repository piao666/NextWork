#!/usr/bin/env node
// Exports the skill-encryption engine patches (zz-openclaw-encrypted-skill-*)
// from the vendored openclaw tree against the upstream v2026.8.1 pre-image.
//
//   node scripts/export-skill-encryption-patches.mjs
//
// Pre-image root: D:/Workspace/vscode/openclaw-main (adjust UPSTREAM_SRC below
// if the reference checkout moves). Both sides are LF-normalized before the
// diff so the patches apply on any checkout and match the repo convention.
//
// Patch ownership (docs/1111-...设计方案.md §5, three disjoint file sets):
//   decrypt            — loader read path + read wrapper + skill-crypto module + format version
//   guard              — host write guard + catalog confidentiality clause
//   workshop-exclusion — workshop gates + stale proposal filter + sandbox S1 filter

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const VENDORED_SRC = path.join(REPO_ROOT, "openclaw");
const UPSTREAM_SRC = "D:\\Workspace\\vscode\\openclaw-main";
const PATCHES_DIR = path.join(REPO_ROOT, "scripts", "patches", "v2026.8.1");

const PATCHES = [
  {
    name: "zz-openclaw-encrypted-skill-decrypt.patch",
    files: [
      "new:src/skills/loading/skill-crypto.ts",
      "src/skills/loading/skill-crypto.test.ts",
      "src/skills/loading/local-loader.ts",
      "src/skills/loading/local-loader.encrypted.test.ts",
      "src/agents/agent-tools.read.ts",
      "src/agents/agent-tools.skill-content.test.ts",
      "src/skills/types.ts",
    ],
  },
  {
    name: "zz-openclaw-encrypted-skill-guard.patch",
    files: [
      "src/agents/host-file-write.ts",
      "src/agents/host-file-write.encrypted-guard.test.ts",
      "src/skills/loading/skill-contract.ts",
      "src/skills/loading/skill-contract.test.ts",
    ],
  },
  {
    name: "zz-openclaw-encrypted-skill-workshop-exclusion.patch",
    files: [
      "src/skills/workshop/workspace-skill-read.ts",
      "src/skills/lifecycle/workspace-skill-write.ts",
      "src/skills/workshop/service-query.ts",
      "src/skills/workshop/encrypted-gates.test.ts",
      "src/skills/loading/workspace-skill-sync.runtime.ts",
    ],
  },
];

function normalizeLf(buffer) {
  return buffer.toString("utf8").replace(/\r\n/g, "\n");
}

function placeSide(treeRoot, relativePath, sourcePath) {
  const target = path.join(treeRoot, relativePath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, normalizeLf(fs.readFileSync(sourcePath)), "utf8");
}

function fail(message) {
  console.error(`[export-skill-encryption-patches] ${message}`);
  process.exit(1);
}

if (!fs.existsSync(UPSTREAM_SRC)) {
  fail(`upstream pre-image not found: ${UPSTREAM_SRC}`);
}

for (const patch of PATCHES) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "skill-enc-patch-"));
  try {
    const preSide = path.join(tempRoot, "a");
    const postSide = path.join(tempRoot, "b");
    for (const entry of patch.files) {
      const isNewFile = entry.startsWith("new:");
      const relativePath = isNewFile ? entry.slice(4) : entry;
      const vendoredFile = path.join(VENDORED_SRC, relativePath);
      if (!fs.existsSync(vendoredFile)) {
        fail(`${patch.name}: vendored file missing: ${relativePath}`);
      }
      placeSide(postSide, relativePath, vendoredFile);
      const upstreamFile = path.join(UPSTREAM_SRC, relativePath);
      if (fs.existsSync(upstreamFile)) {
        placeSide(preSide, relativePath, upstreamFile);
      } else if (!isNewFile && !relativePath.endsWith(".test.ts")) {
        fail(`${patch.name}: upstream pre-image missing a modified file: ${relativePath}`);
      }
      // New files (explicit "new:" or new tests) have no upstream side: their
      // absence in a/ makes the directory diff emit them as new files.
    }
    let diff = "";
    try {
      // Empty src/dst prefixes: git no-index prepends a/ b/ to the given paths,
      // so the default prefixes would double them (a/a/src/...). Emptying them
      // yields exactly `a/<relpath> b/<relpath>` headers for git apply.
      diff = execFileSync(
        "git",
        ["diff", "--no-index", "--src-prefix=", "--dst-prefix=", "--", "a", "b"],
        { cwd: tempRoot, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
      );
    } catch (error) {
      // git diff exits 1 when differences exist.
      diff = typeof error.stdout === "string" ? error.stdout : "";
      if (!diff) {
        fail(`${patch.name}: git diff produced no output (${error.message})`);
      }
    }
    const target = path.join(PATCHES_DIR, patch.name);
    fs.writeFileSync(target, diff, "utf8");
    const hunkCount = (diff.match(/^@@/gm) ?? []).length;
    const newFiles = (diff.match(/^diff --git a\/.* b\/(.*)(?=\n)/gm) ?? []).length;
    console.log(
      `[export-skill-encryption-patches] ${patch.name}: ${newFiles} files, ${hunkCount} hunks, ${diff.length} bytes`,
    );
    if (!diff.includes(`+++ b/`)) {
      fail(`${patch.name}: diff looks malformed`);
    }
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}
