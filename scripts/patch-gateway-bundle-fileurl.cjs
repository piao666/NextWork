#!/usr/bin/env node
// Patch C: normalize file:// URL targets back to native paths at the plugin
// native-require boundary of gateway-bundle.mjs.
// Doc: docs/development/2026-09-10-plugin-loader-fileurl-rootcause.md
//
// Why an anchored in-place patch: vendor/openclaw-runtime is gitignored and
// win-x64 has no gateway-bundle.mjs.orig — a full re-bundle would wash out the
// manual cold-start patches (only .bak-* copies exist). Anchors were verified
// unique in the current build; the minified names (Ovv/Mvv/Nga) are
// build-specific — re-derive them if the bundle is ever regenerated.
//
// Usage: node scripts/patch-gateway-bundle-fileurl.cjs [--dry-run]

const fs = require("node:fs");
const path = require("node:path");

const bundlePath = path.join(
  __dirname, "..", "vendor", "openclaw-runtime", "win-x64", "gateway-bundle.mjs",
);

const URL_GUARD = 'if(e.startsWith("file://")){try{e=__bundleFileURLToPath(e)}catch{}}';
const PATCHES = [
  {
    name: "C1 tryNativeRequireJavaScriptModule URL->path",
    find: 'if(!Nga(e))return{ok:!1};try{return{ok:!0,moduleExport:Nvv(e,t.aliasMap)}}',
    replace: URL_GUARD + 'if(!Nga(e))return{ok:!1};try{return{ok:!0,moduleExport:Nvv(e,t.aliasMap)}}',
  },
  {
    name: "C2 clearPluginModuleRequireCache URL->path",
    find: 'function Mvv(e,t={}){try{let n=Oga.resolve(e);',
    replace: 'function Mvv(e,t={}){' + URL_GUARD + 'try{let n=Oga.resolve(e);',
  },
];

function countOccurrences(haystack, needle) {
  let count = 0, i = 0;
  while ((i = haystack.indexOf(needle, i)) !== -1) { count++; i += needle.length; }
  return count;
}

function main() {
  const dryRun = process.argv.includes("--dry-run");
  const source = fs.readFileSync(bundlePath, "utf8");

  if (source.includes(URL_GUARD)) {
    console.log("[patch-fileurl] already applied, nothing to do");
    return;
  }
  if (!source.includes("__bundleFileURLToPath")) {
    console.error("[patch-fileurl] banner helper __bundleFileURLToPath missing — bundle build changed");
    process.exit(1);
  }

  let patched = source;
  for (const patch of PATCHES) {
    const hits = countOccurrences(patched, patch.find);
    if (hits !== 1) {
      console.error(`[patch-fileurl] anchor not unique (count=${hits}): ${patch.name}`);
      console.error("  Bundle regenerated? Re-derive anchors per doc §通道A.");
      process.exit(1);
    }
    patched = patched.replace(patch.find, patch.replace);
  }

  if (dryRun) {
    console.log("[patch-fileurl] dry-run OK — anchors unique, banner helper present");
    return;
  }

  const stamp = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 17);
  const backup = `${bundlePath}.bak-fileurl-${stamp}`;
  fs.copyFileSync(bundlePath, backup);
  fs.writeFileSync(bundlePath, patched);
  console.log(`[patch-fileurl] patched ${bundlePath}`);
  console.log(`[patch-fileurl] backup  ${backup}`);
  console.log("[patch-fileurl] restart the app so the gateway re-spawns from the patched bundle");
}

main();
