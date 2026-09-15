'use strict';

/**
 * Guard against .js companions that shadow their .ts siblings in the vendored
 * OpenClaw tree.
 *
 * 4c10d852e ("8.1 vendored 树并入") landed ~7400 externally compiled .js copies
 * beside the .ts sources. tsdown/rolldown — and the Control UI's vite build —
 * resolve a .js companion in preference to its .ts sibling, so those copies
 * shadowed the sources and silently disabled every mechanism that depends on the
 * .ts being the module that actually loads:
 *
 *   - the 2026-09-11 deferred plugin-load optimization never reached the bundle
 *     (build died with MISSING_EXPORT loadOpenClawPluginsDeferred)
 *   - the SQL-schema inline tsdown plugin never fired, so runtime-postbuild
 *     failed on ENOENT openclaw-state-schema.sql
 *   - the Control UI vite build emitted no chunks at all
 *
 * All three cleared the moment the companions were removed. The tree is .ts-only
 * by upstream design, and the patches in scripts/patches/v2026.8.1 edit .ts — so
 * a companion that shadows a source is a regression, not an optimization.
 *
 * .js files with no .ts sibling are genuine JavaScript assets (browser extension
 * bundles, canvas bootstrap, prebuilt viewers). They are reported, never failed.
 *
 * Usage:
 *   node scripts/check-openclaw-js-shadow.cjs [openclawDir]
 *
 * Exits 1 when a shadowing companion is found.
 */

const fs = require('fs');
const path = require('path');

const rootDir = path.resolve(__dirname, '..');
const targetArg = process.argv.slice(2).find((entry) => !entry.startsWith('--'));
const openclawDir = targetArg
  ? path.resolve(rootDir, targetArg)
  : process.env.OPENCLAW_SRC
    ? path.resolve(process.env.OPENCLAW_SRC)
    : path.resolve(rootDir, 'openclaw');

const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', '.artifacts', 'coverage']);
const SOURCE_ROOTS = ['src', 'extensions', 'packages'];

if (!fs.existsSync(path.join(openclawDir, 'package.json'))) {
  console.error(`[openclaw-js-shadow] not an OpenClaw tree: ${openclawDir}`);
  process.exit(1);
}

function listFiles(dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) listFiles(fullPath, out);
    else out.push(fullPath);
  }
  return out;
}

function toRelative(filePath) {
  return path.relative(openclawDir, filePath).split(path.sep).join('/');
}

function main() {
  const shadowed = [];
  const standalone = [];

  for (const sourceRoot of SOURCE_ROOTS) {
    const absoluteRoot = path.join(openclawDir, sourceRoot);
    if (!fs.existsSync(absoluteRoot)) continue;
    for (const jsPath of listFiles(absoluteRoot)) {
      if (!jsPath.endsWith('.js')) continue;
      const tsPath = `${jsPath.slice(0, -'.js'.length)}.ts`;
      if (fs.existsSync(tsPath)) shadowed.push(jsPath);
      else standalone.push(jsPath);
    }
  }

  for (const jsPath of shadowed) {
    console.error(`[openclaw-js-shadow] shadows its .ts sibling: ${toRelative(jsPath)}`);
  }
  console.log(
    `[openclaw-js-shadow] ${standalone.length} standalone .js asset(s) kept, ` +
      `${shadowed.length} shadowing companion(s) found.`,
  );

  if (shadowed.length > 0) {
    console.error(
      '[openclaw-js-shadow] Remove the files above. A .js companion wins module resolution over its\n' +
        '.ts sibling, which disables every tsdown/vite mechanism that relies on the .ts (see header).',
    );
    process.exit(1);
  }
}

main();