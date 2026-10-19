#!/usr/bin/env node
// Patch E: force UTF-8 for PowerShell file redirection in exec.
// Source twin: openclaw/src/agents/shell-utils.ts        (getShellEncodingPrelude)
//              openclaw/src/agents/bash-tools.exec-runtime.ts (commandWithShellEncoding)
// Patch twin:  scripts/patches/v2026.8.1/openclaw-windows-shell-redirect-utf8.patch
//
// Why an anchored in-place patch: vendor/openclaw-runtime is gitignored and
// win-x64 has no gateway-bundle.mjs.orig — a full re-bundle would wash out the
// manual cold-start patches (only .bak-* copies exist). Same convention as
// scripts/patch-gateway-bundle-tool-json-args.cjs (Patch D).
//
// The two anchors are unique in the current build; the minified names
// (ne/ce/ve/le/o) are build-specific — re-derive them if the bundle is
// regenerated.
//
// Usage: node scripts/patch-gateway-bundle-powershell-utf8.cjs [--dry-run]

const fs = require("node:fs");
const path = require("node:path");

const bundlePath = path.join(
  __dirname, "..", "vendor", "openclaw-runtime", "win-x64", "gateway-bundle.mjs",
);

const HELPER_NAME = "__lobsterUtf8FileEncodingPrelude";

// `ne` is the shell path resolved a few statements earlier; the regex split
// stands in for path.basename (the bundle-local binding for it is build
// specific, so we do not depend on it).
// Two layers, both required (see getShellEncodingPrelude for the full story):
// the decode layer ([Console]::OutputEncoding, OEM/GBK by default on 5.1) and the
// write layer ($PSDefaultParameterValues, UTF-16LE by default). Fixing only one
// still yields mojibake.
const HELPER = [
  "function " + HELPER_NAME + "(e){",
  "if(process.platform!==\"win32\")return;",
  "let t=String(e).split(/[\\\\/]/).pop().toLowerCase();",
  "if(t!==\"powershell.exe\"&&t!==\"pwsh.exe\")return;",
  "return \"[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false);",
  "$OutputEncoding=[System.Text.UTF8Encoding]::new($false);",
  "$PSDefaultParameterValues['Out-File:Encoding']='utf8';",
  "$PSDefaultParameterValues['Set-Content:Encoding']='utf8';",
  "$PSDefaultParameterValues['Add-Content:Encoding']='utf8';",
  "$PSDefaultParameterValues['Export-Csv:Encoding']='utf8'\"}",
].join("");

const PATCHES = [
  {
    name: "E1 helper definition",
    find: "let{shell:ne,args:ce}=bRi(),ve=await TPS(",
    replace: HELPER + "let{shell:ne,args:ce}=bRi(),ve=await TPS(",
  },
  {
    // `ve` is the wrapped command and `le` the argv tail. Both carry it, so
    // both must be refreshed — otherwise the PTY-failure fallback argv would
    // still run without the prelude.
    name: "E2 prepend prelude to the wrapped command",
    find: "le=[ne,...ce,ve];return o.usePty?",
    replace:
      "le=[ne,...ce,ve];if(" + HELPER_NAME + "(ne)){ve=" + HELPER_NAME + "(ne)+\"; \"+ve;le=[ne,...ce,ve]}return o.usePty?",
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

  if (source.includes(HELPER_NAME)) {
    console.log("[patch-powershell-utf8] already applied, nothing to do");
    return;
  }
  if (!source.includes("let{shell:ne,args:ce}=bRi()")) {
    console.error("[patch-powershell-utf8] anchor `let{shell:ne,args:ce}=bRi()` missing — bundle build changed");
    process.exit(1);
  }

  let patched = source;
  for (const patch of PATCHES) {
    const hits = countOccurrences(patched, patch.find);
    if (hits !== 1) {
      console.error(`[patch-powershell-utf8] anchor not unique (count=${hits}): ${patch.name}`);
      console.error("  Bundle regenerated? Re-derive anchors per the README section.");
      process.exit(1);
    }
    patched = patched.replace(patch.find, patch.replace);
  }

  if (dryRun) {
    console.log("[patch-powershell-utf8] dry-run OK — both anchors unique, helper absent");
    return;
  }

  const stamp = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 17);
  const backup = `${bundlePath}.bak-powershell-utf8-${stamp}`;
  fs.copyFileSync(bundlePath, backup);
  fs.writeFileSync(bundlePath, patched);
  console.log(`[patch-powershell-utf8] patched ${bundlePath}`);
  console.log(`[patch-powershell-utf8] backup  ${backup}`);
  console.log("[patch-powershell-utf8] restart the app so the gateway re-spawns from the patched bundle");
}

main();