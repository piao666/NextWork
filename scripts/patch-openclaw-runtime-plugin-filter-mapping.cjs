'use strict';

/**
 * Hot-fix the compiled runtime's missing attempt `pluginFilter` mapping
 * (M1-03 root cause, permanent fix in
 *  scripts/patches/v2026.8.1/zzz-openclaw-chat-send-plugin-filter.patch).
 *
 * The formal fix lands with the next `npm run openclaw:runtime:win-x64`
 * rebuild; this script makes the already-built artifacts consistent today so
 * dev/isolated engines pick the mapping up on their next restart. Same
 * convention as scripts/patch-gateway-bundle-tool-json-args.cjs: anchor
 * uniqueness is asserted, `--dry-run` verifies without writing, every write
 * leaves a `.bak-plugin-filter-<stamp>` backup, and already-hot-fixed files
 * are skipped as no-ops. Rebuilders regenerate everything — this script never
 * runs automatically and re-running it after a rebuild is expected.
 *
 * Usage:
 *   node scripts/patch-openclaw-runtime-plugin-filter-mapping.cjs [--dry-run]
 */
const fs = require('fs');
const path = require('path');

const appRoot = path.resolve(__dirname, '..');
const dryRun = process.argv.includes('--dry-run');

const TARGETS = [
  // Unminified dist chunks carry the exact source shape of the attemptParams
  // literal: `toolsAllow: params.toolsAllow,` immediately followed by
  // `toolExecutionAllow: params.toolExecutionAllow,`.
  { dir: path.join(appRoot, 'openclaw', 'dist'), glob: 'embedded-agent-*.js', kind: 'unmin' },
  { dir: path.join(appRoot, 'vendor', 'openclaw-runtime', 'win-x64', 'dist'), glob: 'embedded-agent-*.js', kind: 'unmin' },
  // Minified artifacts compress the property lists but keep property names.
  { dir: path.join(appRoot, 'openclaw', 'dist', 'worker'), glob: 'worker.mjs', kind: 'min' },
  { dir: path.join(appRoot, 'vendor', 'openclaw-runtime', 'win-x64', 'dist', 'worker'), glob: 'worker.mjs', kind: 'min' },
  { dir: path.join(appRoot, 'vendor', 'openclaw-runtime', 'win-x64'), glob: 'gateway-bundle.mjs', kind: 'min' },
];

// Unminified: one property pair per line, any indentation.
// Captures: (\n + indent)(toolsAllow line)(\n + toolExecutionAllow line)
const UNMIN_RE = /(\n([ \t]*)toolsAllow: params\.toolsAllow,)(\n[ \t]*toolExecutionAllow: params\.toolExecutionAllow,)/g;
// Minified: `toolsAllow:X.toolsAllow,toolExecutionAllow:X.toolExecutionAllow`
const MIN_RE = /toolsAllow:([A-Za-z_$][\w$]*)\.toolsAllow,toolExecutionAllow:\1\.toolExecutionAllow/g;

const UNMIN_DONE = 'pluginFilter: params.pluginFilter,';
const UNMIN_DONE_RE = /toolsAllow: params\.toolsAllow,\s*\n[ \t]*pluginFilter: params\.pluginFilter,/;
const MIN_DONE_RE = /toolsAllow:([A-Za-z_$][\w$]*)\.toolsAllow,pluginFilter:\1\.pluginFilter,/;

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
let patched = 0;
let skipped = 0;
let untouched = 0;

for (const target of TARGETS) {
  let files = [];
  try {
    files = fs.readdirSync(target.dir).filter((f) => {
      if (!f.endsWith('.mjs') && !f.endsWith('.js')) return false;
      if (target.glob.includes('*')) {
        const prefix = target.glob.split('*')[0];
        const suffix = target.glob.split('*').pop();
        return f.startsWith(prefix) && f.endsWith(suffix);
      }
      return f === target.glob;
    });
  } catch {
    console.log(`[plugin-filter-mapping] SKIP missing dir: ${target.dir}`);
    continue;
  }

  for (const file of files) {
    const filePath = path.join(target.dir, file);
    let content;
    try {
      content = fs.readFileSync(filePath, 'utf8');
    } catch {
      continue;
    }
    const doneRe = target.kind === 'unmin' ? UNMIN_DONE_RE : MIN_DONE_RE;
    if (doneRe.test(content)) {
      skipped += 1;
      console.log(`[plugin-filter-mapping] already-hot-fixed: ${target.dir}${path.sep}${file}`);
      continue;
    }
    const re = target.kind === 'unmin' ? UNMIN_RE : MIN_RE;
    re.lastIndex = 0;
    const matches = [...content.matchAll(re)];
    if (matches.length === 0) {
      untouched += 1;
      continue;
    }
    if (matches.length !== 1) {
      console.error(
        `[plugin-filter-mapping] ABORT ${filePath}: expected exactly 1 ${target.kind} anchor, found ${matches.length}. No write performed.`,
      );
      process.exitCode = 1;
      continue;
    }
    if (target.kind === 'unmin' && content.includes(UNMIN_DONE) && !doneRe.test(content)) {
      // Mapping text exists somewhere but not at our anchor — refuse to guess.
      console.error(`[plugin-filter-mapping] ABORT ${filePath}: mapping text present but not adjacent to toolsAllow.`);
      process.exitCode = 1;
      continue;
    }
    const replacement = target.kind === 'unmin'
      ? '$1\n$2pluginFilter: params.pluginFilter,$3'
      : 'toolsAllow:$1.toolsAllow,pluginFilter:$1.pluginFilter,toolExecutionAllow:$1.toolExecutionAllow';
    const next = content.replace(re, replacement);
    if (dryRun) {
      console.log(`[plugin-filter-mapping] dry-run would patch: ${target.dir}${path.sep}${file} (${matches.length} site)`);
      patched += 1;
      continue;
    }
    const backup = `${filePath}.bak-plugin-filter-${stamp}`;
    fs.copyFileSync(filePath, backup);
    fs.writeFileSync(filePath, next, 'utf8');
    const verify = fs.readFileSync(filePath, 'utf8');
    if (!doneRe.test(verify)) {
      console.error(`[plugin-filter-mapping] ABORT ${filePath}: post-write verification failed; backup at ${backup}`);
      process.exitCode = 1;
      continue;
    }
    patched += 1;
    console.log(`[plugin-filter-mapping] patched: ${target.dir}${path.sep}${file} (backup: ${path.basename(backup)})`);
  }
}

console.log(
  `[plugin-filter-mapping] done: patched=${patched} already=${skipped} untouched=${untouched}${dryRun ? ' (dry-run)' : ''}`,
);
if (patched === 0 && skipped === 0) {
  console.error('[plugin-filter-mapping] no artifact changed — anchors not found in any local runtime copy.');
  process.exitCode = 1;
}
