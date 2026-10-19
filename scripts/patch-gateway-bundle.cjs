#!/usr/bin/env node
/**
 * Persistent-apply the OpenClaw gateway bundle cold-start patch (weixin true-lazy).
 *
 * WHY: vendor/openclaw-runtime/ is .gitignore'd, so the hand-rolled Patch A/B in
 *       gateway-bundle.mjs is NOT committed. This script is the source of truth:
 *       it re-derives a patched gateway-bundle.mjs from the pristine
 *       gateway-bundle.mjs.orig on every run, idempotently.
 *
 * WHAT the patches do (they take weixin's module graph off the HTTP-ready
 *      pre-bind path and load it in the background after `ready`):
 *   Patch A (in `prepareGatewayPluginBootstrap` / wo_):
 *     pre-bind `pluginIds` drops "openclaw-weixin", so pre-bind only loads
 *     browser  ->  `http server listening (1 plugin: browser; ~1.5s)`.
 *   Patch B (in boot `loadStartupPlugins` callback):
 *     when the background startup-sidecars phase runs, it narrows the startup
 *     pluginIds down to just the lazy channels present in X, so those plugins
 *     are really loaded after `ready` without blocking it (real lazy, not a hard
 *     disable — browser is already pre-bound and is skipped here).
 *
 * Only `openclaw-weixin` is listed. `dingtalk-connector` was tried and REVERTED:
 * its bot connector is started by the `starting channels and sidecars` phase,
 * which reads the same pre-bind `pluginIds` list Patch A filters — so pulling
 * dingtalk out makes channel-start skip it (the later prewarm loads the module
 * but does not start the channel → bot goes silent). dingtalk therefore stays
 * in pre-bind (~2s on the critical path) until channel-start timing is
 * re-architected. See 2026-08-10-dingtalk-channel-true-lazy.md §7.
 *
 * LAZY_CHANNEL_IDS must stay in sync with LAZY_STARTUP_CHANNEL_IDS in
 *   src/main/libs/openclawEngineManager.ts.
 *
 * See docs/engine-diagnostics/2026-08-09-pre-bind-xai-plugin-load.md (方案③) and
 *      docs/engine-diagnostics/2026-08-10-dingtalk-channel-true-lazy.md.
 *
 * USAGE:
 *   node scripts/patch-gateway-bundle.cjs            # apply (idempotent)
 *   node scripts/patch-gateway-bundle.cjs --dry-run  # report without writing
 *
 * EXIT CODES: 0 = ok / already-patched, 2 = needs .orig / mismatch (nothing written).
 */
const fs = require('node:fs');
const path = require('node:path');

const RUNTIME = path.join(__dirname, '..', 'vendor', 'openclaw-runtime', 'win-x64');
const ORIG = path.join(RUNTIME, 'gateway-bundle.mjs.orig');
const TARGET = path.join(RUNTIME, 'gateway-bundle.mjs');

// Patch A — drop every lazy third-party channel from the pre-bind startupPluginIds
//           (keeps browser). True-lazy list must stay in sync with the
//           LAZY_STARTUP_CHANNEL_IDS set in openclawEngineManager.ts — a channel here
//           is only safe to list if Patch B also re-loads it after ready AND its
//           connector actually starts via the loadStartupPlugins path (not via
//           channel-start, which reads this same pre-bind list).
//           NOTE: `dingtalk-connector` is NOT here on purpose — its bot connector
//           is started by the `starting channels and sidecars` phase, which only
//           knows about plugins in this pre-bind list. Pulling dingtalk out here
//           makes channel-start skip it entirely; the later prewarm loads the
//           module but does NOT start the channel, so the bot goes silent. So
//           dingtalk stays in pre-bind (~2s on the critical path) until channel-
//           start timing is re-architected. Only `openclaw-weixin` is true-lazy
//           (its connector starts via loadStartupPlugins, restored by Patch B).
const LAZY_CHANNEL_IDS = ['openclaw-weixin'];
// Negative: id is NOT a lazy channel. Patch A keeps only non-lazy (browser) in pre-bind.
const _lazyCondsNeg = `id!=="${LAZY_CHANNEL_IDS.join('"&&id!=="')}"`;
// Positive: id IS a lazy channel. Patch B keeps only the lazy channels in the background
// reload (browser was already pre-bound, so we must NOT reload it here).
const _lazyCondsPos = `id==="${LAZY_CHANNEL_IDS.join('"||id==="')}"`;
// Trigger: the background reload should only narrow the list when X actually contains a
// lazy channel that needs restoring; otherwise leave X untouched.
const _lazyTrigger = LAZY_CHANNEL_IDS.map((id) => `X.includes("${id}")`).join('||');
const PATCH_A_OLD = 'u=[...a?.startup.pluginIds??[]],f=u2u()';
const PATCH_A_NEW = `u=[...a?.startup.pluginIds??[]].filter(id=>${_lazyCondsNeg}),f=u2u()`;

// Patch B — on the background loadStartupPlugins callback, restore the actual
//           enabled lazy channels as the plugins to load (so they load after
//           ready without blocking). Patch A already pre-bound browser, so here
//           we keep ONLY the lazy channels present in X (positive filter), not
//           all of X — re-using the negative condition here would invert the
//           logic and reload browser while dropping weixin/dingtalk (hard disable).
const _lazyPayload = `X.filter(id=>${_lazyCondsPos})`;
const PATCH_B_OLD = 'startupPluginIds:X,pluginLookUpTable:Z,startupTrace:o';
const PATCH_B_NEW = `startupPluginIds:${_lazyTrigger}?${_lazyPayload}:X,pluginLookUpTable:Z,startupTrace:o`;

function fail(msg) {
  console.error(`[patch-gateway-bundle] ✖ ${msg}`);
  process.exit(2);
}

const dryRun = process.argv.includes('--dry-run');

if (!fs.existsSync(ORIG)) {
  fail(`pristine ${path.relative(process.cwd(), ORIG)} not found — cannot patch`);
}

// Load current target (may not exist yet / may already be patched).
let current = '';
try { current = fs.readFileSync(TARGET, 'utf8'); } catch { /* first run */ }

// Already patched -> verify BOTH new markers present and no-op. Match the exact
// PATCH_A_NEW / PATCH_B_NEW strings, not stale weixin-only substrings — otherwise a
// target patched with the older single-channel version would be misdetected as
// "already patched" and the multi-channel patches would never land.
const patched = current.includes(PATCH_A_NEW) && current.includes(PATCH_B_NEW);
if (patched) {
  console.log(`[patch-gateway-bundle] ✓ already patched (Patch A/B present): ${path.relative(process.cwd(), TARGET)}`);
  process.exit(0);
}

// Otherwise: re-derive from .orig (pristine base).
let out = fs.readFileSync(ORIG, 'utf8');

// If the target was previously patched but markers are missing (partial/old), ignore TARGET —
// we always rebuild from .orig here. Sanity-check that .orig still has BOTH old strings.
if (!out.includes(PATCH_A_OLD)) fail('Patch A source anchor missing in .orig — .orig was modified?');
if (!out.includes(PATCH_B_OLD)) fail('Patch B source anchor missing in .orig — .orig was modified?');

out = out.split(PATCH_A_OLD).join(PATCH_A_NEW);
out = out.split(PATCH_B_OLD).join(PATCH_B_NEW);

// Safety: both new markers must now be present exactly once.
for (const m of [PATCH_A_NEW, PATCH_B_NEW]) {
  const n = out.split(m).length - 1;
  if (n !== 1) fail(`expected patch marker to occur exactly once, found ${n}: ${m.slice(0, 40)}…`);
}

if (dryRun) {
  console.log(`[patch-gateway-bundle] --dry-run: would apply Patch A + Patch B to ${path.relative(process.cwd(), TARGET)} (no write)`);
  process.exit(0);
}

fs.writeFileSync(TARGET, out, 'utf8');
console.log(`[patch-gateway-bundle] ✓ applied Patch A + Patch B (true-lazy: ${LAZY_CHANNEL_IDS.join(', ')}) -> ${path.relative(process.cwd(), TARGET)} (${out.length} bytes)`);