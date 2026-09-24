#!/usr/bin/env node
// Patch D: tolerate JSON-stringified array/object arguments at the deferred
// tool-call schema-validation boundary of gateway-bundle.mjs.
// Source twin: openclaw/src/agents/tool-search-runtime.ts
//              (relaxStringifiedJsonArguments)
// Patch twin:  scripts/patches/v2026.8.1/openclaw-tool-call-stringified-json-args.patch
//
// Why an anchored in-place patch: vendor/openclaw-runtime is gitignored and
// win-x64 has no gateway-bundle.mjs.orig — a full re-bundle would wash out the
// manual cold-start patches (only .bak-* copies exist). Same convention as
// scripts/patch-gateway-bundle-fileurl.cjs (Patch C).
//
// The anchor is unique in the current build; the minified names (EpA/aGc/_o/
// IpA/ae) are build-specific — re-derive them if the bundle is ever regenerated.
//
// Usage: node scripts/patch-gateway-bundle-tool-json-args.cjs [--dry-run]

const fs = require("node:fs");
const path = require("node:path");

const bundlePath = path.join(
  __dirname, "..", "vendor", "openclaw-runtime", "win-x64", "gateway-bundle.mjs",
);

const HELPER_NAME = "__lobsterRelaxStringifiedJsonArgs";

// `ae` is the bundle-local isRecord; `_o`/`IpA` are ToolInputError and its
// message formatter — both already in scope at the anchor.
const HELPER = [
  "function " + HELPER_NAME + "(e,t){",
  "if(!ae(t))return!1;",
  "let n=ae(e.parameters)&&ae(e.parameters.properties)?e.parameters.properties:void 0;",
  "if(!n)return!1;",
  "let o=!1;",
  "let r=function(s){if(!ae(s))return!1;if(s.type===\"array\"||s.type===\"object\")return!0;",
  "return [\"anyOf\",\"oneOf\",\"allOf\"].some(function(k){return Array.isArray(s[k])&&s[k].some(r)})};",
  "let p=function(s){let a=s.trim();",
  "if(a.indexOf(\"```\")===0){a=a.replace(/^```[a-zA-Z0-9_-]*\\s*/,\"\").replace(/```$/,\"\").trim()}",
  "if(a.charAt(0)!==\"[\"&&a.charAt(0)!==\"{\")return void 0;",
  "try{let l=JSON.parse(a);return l&&typeof l==\"object\"?l:void 0}catch{return void 0}};",
  "for(let[s,a]of Object.entries(n)){let c=t[s];",
  "if(typeof c!=\"string\")continue;",
  "if(!r(a))continue;",
  "let l=p(c);",
  "if(l===void 0)continue;",
  "t[s]=l;o=!0}",
  "return o}",
].join("");

const PATCHES = [
  {
    name: "D1 assertCatalogInputMatchesSchema tolerant retry",
    find: 'async function EpA(e,t){let n=await aGc(e,"inputSchema",t);if(n&&!n.ok)throw new _o(IpA(e,n.errors,t))}',
    replace: HELPER + [
      'async function EpA(e,t){let n=await aGc(e,"inputSchema",t);',
      'if(n&&!n.ok){if(' + HELPER_NAME + '(e,t)){',
      'let r=await aGc(e,"inputSchema",t);',
      'if(r&&r.ok)return}',
      'throw new _o(IpA(e,n.errors,t))}}',
    ].join(""),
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
    console.log("[patch-tool-json-args] already applied, nothing to do");
    return;
  }
  if (!source.includes('async function EpA(e,t){')) {
    console.error("[patch-tool-json-args] anchor function EpA missing — bundle build changed");
    process.exit(1);
  }

  let patched = source;
  for (const patch of PATCHES) {
    const hits = countOccurrences(patched, patch.find);
    if (hits !== 1) {
      console.error(`[patch-tool-json-args] anchor not unique (count=${hits}): ${patch.name}`);
      console.error("  Bundle regenerated? Re-derive anchors per the README section.");
      process.exit(1);
    }
    patched = patched.replace(patch.find, patch.replace);
  }

  if (dryRun) {
    console.log("[patch-tool-json-args] dry-run OK — anchor unique, helper absent");
    return;
  }

  const stamp = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 17);
  const backup = `${bundlePath}.bak-tool-json-args-${stamp}`;
  fs.copyFileSync(bundlePath, backup);
  fs.writeFileSync(bundlePath, patched);
  console.log(`[patch-tool-json-args] patched ${bundlePath}`);
  console.log(`[patch-tool-json-args] backup  ${backup}`);
  console.log("[patch-tool-json-args] restart the app so the gateway re-spawns from the patched bundle");
}

main();