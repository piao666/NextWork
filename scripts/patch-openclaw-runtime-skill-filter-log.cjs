'use strict';

/**
 * Post-build runtime patch: one log line per chat.send for the skill filter.
 *
 * Why this exists
 * ---------------
 * The gateway only logs `Applying skill filter: <ids>` from
 * `filterSkillEntries()` (subsystem `skills`, DEBUG) and only when a filter is
 * actually resolved for that prompt build. In the P3/B1 run (34 groups / 74
 * turns) that line covered just 21/74 turns (28%), so the Skill Injection Rate
 * could not be measured per turn — most turns had no gateway-side record at all.
 *
 * This patch inserts a single `[skill-filter-turn]` line at the entry of
 * `startChatDispatch()` (right before the inbound dispatch closure), which runs
 * exactly once per chat.send. It records:
 *   - runId (matches the App's adapter trace / ledger)
 *   - sessionKey
 *   - ids: the skillFilter the gateway actually received (array or null)
 *   - omitted: true when the client sent no skillFilter at all
 *   - empty: true when the client explicitly sent []
 *
 * It does not change routing behaviour: the log is informational only and
 * wrapped in try/catch, so a logging failure can never break a turn.
 *
 * The vendored runtime under vendor/openclaw-runtime/ is a build artifact (not
 * tracked by git); this script is the reproducible, tracked source of the edit.
 * Run it after `npm run openclaw:runtime:host` / any runtime refresh.
 *
 * Usage:
 *   node scripts/patch-openclaw-runtime-skill-filter-log.cjs <target-id>   # default win-x64
 */

const fs = require('fs');
const path = require('path');

const targetId = (process.argv[2] || 'win-x64').trim();
const rootDir = path.resolve(__dirname, '..');
const runtimesRoot = path.join(rootDir, 'vendor', 'openclaw-runtime');
const MARKER = '[skill-filter-turn]';
const NEEDLE = 'const dispatchInbound = () => {';
const NEEDLE_PATTERN = /^([ \t]*)const dispatchInbound = \(\) => \{/m;

const INSERT_LINES = [
  '// [p3-patch] one line per chat.send so Injection Rate is measurable per turn.',
  'try {',
  '\tconst __p3SkillFilter = typeof p !== "undefined" ? p.skillFilter : void 0;',
  '\tconsole.info("[skill-filter-turn] " + JSON.stringify({',
  '\t\trunId: clientRunId,',
  '\t\tsessionKey,',
  '\t\tids: Array.isArray(__p3SkillFilter) ? __p3SkillFilter : null,',
  '\t\tomitted: __p3SkillFilter === void 0,',
  '\t\tempty: Array.isArray(__p3SkillFilter) && __p3SkillFilter.length === 0',
  '\t}));',
  '} catch (__p3SkillFilterError) {',
  '\t// logging must never break a turn',
  '}',
];

function findHandlerFiles() {
  const distDir = path.join(runtimesRoot, targetId, 'dist');
  if (!fs.existsSync(distDir)) return [];
  const out = [];
  for (const file of fs.readdirSync(distDir)) {
    if (/^chat-send-handler-.*\.js$/.test(file)) out.push(path.join(distDir, file));
  }
  return out;
}

const REGION_HEAD = 'applyChatSendManagedMedia(ctx, pluginBoundMedia);';
const REGION_PATTERN = /(applyChatSendManagedMedia\(ctx, pluginBoundMedia\);)([\s\S]*?)([ \t]*)const dispatchInbound = \(\) => \{/;

/**
 * Restore the pristine region between `applyChatSendManagedMedia(...)` and
 * `const dispatchInbound`, i.e. remove any previously inserted block (old
 * indentation included). Lets the patch stay idempotent across revisions of
 * this script and repairs a partially applied file.
 */
function normalizeRegion(source) {
  const headIndex = source.indexOf(REGION_HEAD);
  if (headIndex < 0) return source;
  const tailIndex = source.indexOf('const dispatchInbound = () => {', headIndex);
  if (tailIndex < 0) return source;
  const lineStart = source.lastIndexOf('\n', headIndex) + 1;
  const indent = (/^[ \t]*/.exec(source.slice(lineStart)) || [''])[0];
  return source.slice(0, headIndex + REGION_HEAD.length) + '\n' + indent + source.slice(tailIndex);
}

function patchFile(file) {
  const original = fs.readFileSync(file, 'utf8');
  const normalized = normalizeRegion(original);
  const match = NEEDLE_PATTERN.exec(normalized);
  if (!match) {
    if (!normalized.includes('startChatDispatch') || normalized.length < 5000) {
      return { file, status: 'skipped-shim' };
    }
    return { file, status: 'needle-missing' };
  }
  const indent = match[1];
  const block = INSERT_LINES.map((line) => (line ? indent + line : line)).join('\n') + '\n';
  const patched = normalized.slice(0, match.index) + block + normalized.slice(match.index);
  if (patched === original) {
    return { file, status: 'already-patched' };
  }
  fs.writeFileSync(file, patched, 'utf8');
  return { file, status: original === normalized ? 'patched' : 'repaired-and-patched' };
}

const files = findHandlerFiles();
if (files.length === 0) {
  // 与 patch-openclaw-runtime-fs-safe.cjs 同约定：目标 runtime 尚未构建/布局变化时
  // 不把整条 build 链打挂，留给后续 sync 后再跑。
  console.warn(`[patch-openclaw-runtime-skill-filter-log] no chat-send-handler-*.js under vendor/openclaw-runtime/${targetId}/dist (skipped)`);
  process.exit(0);
}

let failed = false;
for (const file of files) {
  const result = patchFile(file);
  const rel = path.relative(rootDir, file);
  console.log(`[patch-openclaw-runtime-skill-filter-log] ${result.status}: ${rel}`);
  if (result.status === 'needle-missing') failed = true;
}
if (failed) {
  console.error('[patch-openclaw-runtime-skill-filter-log] one or more runtime bundles did not match the expected layout; patch not applied.');
  process.exit(1);
}
