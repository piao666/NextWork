#!/usr/bin/env node
'use strict';

/**
 * Persistent-apply the fs-safe temp-workspace cleanup hardening to the built
 * OpenClaw runtime (vendor/openclaw-runtime/<target>/).
 *
 * WHY: fs-safe's private-temp-workspace.js cleans install temp dirs with
 *      `fs.rm(dir, { recursive: true, force: true })` — no maxRetries. On
 *      Windows, antivirus holds handles on freshly extracted plugin files, so
 *      the rmdir fails with ENOTEMPTY, and the error escapes
 *      withTempWorkspace's bare `finally { await workspace.cleanup() }` and
 *      REPLACES the successful install result — the CLI exits 1 after an
 *      install that actually worked ("ENOTEMPTY: directory not empty, rmdir
 *      ...\extract\package"). This bit the discord plugin install during
 *      `npm run openclaw:runtime:win-x64`.
 *
 *      fs-safe is an npm dependency, not engine src, so the .patch pipeline
 *      cannot reach it (the build re-installs deps from the registry). Like
 *      scripts/patch-gateway-bundle.cjs, this script is the source of truth
 *      and re-applies idempotently after every runtime build/sync.
 *
 * WHAT: wrap both cleanup rm calls in best-effort try/catch and add
 *      maxRetries/retryDelay (Node retries ENOTEMPTY/EBUSY/EPERM with linear
 *      backoff). A persistently locked temp dir now leaks (harmless; the
 *      OS temp cleaner owns it) instead of failing the install.
 *
 * USAGE:
 *   node scripts/patch-openclaw-runtime-fs-safe.cjs <target-id>   # default win-x64
 *
 * EXIT CODES: 0 = ok / already-patched / file absent (deps layout changed),
 *             1 = file exists but expected cleanup code not found.
 */

const fs = require('node:fs');
const path = require('node:path');

const targetId = (process.argv[2] || 'win-x64').trim();
const rootDir = path.resolve(__dirname, '..');
const fsSafeFile = path.join(
  rootDir, 'vendor', 'openclaw-runtime', targetId,
  'node_modules', '@openclaw', 'fs-safe', 'dist', 'private-temp-workspace.js'
);

function fail(message) {
  console.error(`[patch-openclaw-fs-safe] ${message}`);
  process.exit(1);
}

if (!fs.existsSync(fsSafeFile)) {
  // The runtime layout may have changed (pruned deps, different fs-safe
  // version). Nothing to patch — do not fail the build chain.
  console.log(`[patch-openclaw-fs-safe] fs-safe not present at ${fsSafeFile}; nothing to do.`);
  process.exit(0);
}

let source = fs.readFileSync(fsSafeFile, 'utf8');

const replacements = [
  {
    label: 'async cleanup',
    before: '    await fs.rm(dir, { recursive: true, force: true });\n    return "removed";',
    // Formatting-drift-tolerant sentinel: any hardened form counts as applied.
    sentinel: 'await fs.rm(dir, { recursive: true, force: true, maxRetries',
    after: [
      '    try {',
      '      await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });',
      '    } catch {',
      '      // Windows AV can hold handles on freshly extracted files; a failed',
      '      // best-effort cleanup must not mask a successful install.',
      '      return "cleanup-failed";',
      '    }',
      '    return "removed";',
    ].join('\n'),
  },
  {
    label: 'sync cleanup',
    before: '    fsSync.rmSync(dir, { recursive: true, force: true });\n    return "removed";',
    sentinel: 'fsSync.rmSync(dir, { recursive: true, force: true, maxRetries',
    after: [
      '    try {',
      '      fsSync.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });',
      '    } catch {',
      '      // See async cleanup: best-effort on Windows.',
      '      return "cleanup-failed";',
      '    }',
      '    return "removed";',
    ].join('\n'),
  },
];

let patched = 0;
let already = 0;

for (const { label, before, after, sentinel } of replacements) {
  if (source.includes(after) || source.includes(sentinel)) {
    already++;
    continue;
  }
  if (!source.includes(before)) {
    fail(`Expected ${label} code not found in ${fsSafeFile} (fs-safe layout changed?).`);
  }
  source = source.replace(before, after);
  patched++;
}

fs.writeFileSync(fsSafeFile, source);
console.log(`[patch-openclaw-fs-safe] ${targetId}: patched=${patched}, already-applied=${already} -> ${path.relative(rootDir, fsSafeFile)}`);
