'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const repoRoot = path.join(__dirname, '..');
const unpackedDir = path.join(repoRoot, 'release', 'win-unpacked');
const productExe = 'NextWork.exe';

function fail(message) {
  console.error(`[VerifyWinSign] ${message}`);
  process.exit(1);
}

function collectBinaries(dir) {
  const binaries = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      binaries.push(...collectBinaries(fullPath));
      continue;
    }
    if (entry.isFile() && /\.(?:exe|dll)$/i.test(entry.name)) {
      binaries.push(fullPath);
    }
  }

  return binaries;
}

function readSignatures(files) {
  const payloadPath = path.join(os.tmpdir(), `lobsterai-win-sign-files-${process.pid}.json`);
  fs.writeFileSync(payloadPath, JSON.stringify(files), 'utf8');

  try {
    const script = [
      '$ErrorActionPreference = "Stop"',
      `$files = Get-Content -LiteralPath '${payloadPath.replace(/'/g, "''")}' -Raw | ConvertFrom-Json`,
      '$files | ForEach-Object {',
      '  $sig = Get-AuthenticodeSignature -LiteralPath $_',
      '  [PSCustomObject]@{ Path = $_; Status = [string]$sig.Status; StatusMessage = [string]$sig.StatusMessage }',
      '} | ConvertTo-Json -Depth 3',
    ].join('; ');

    const output = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    ).trim();
    if (!output) return [];
    const parsed = JSON.parse(output);
    return Array.isArray(parsed) ? parsed : [parsed];
  } finally {
    fs.rmSync(payloadPath, { force: true });
  }
}

if (process.platform !== 'win32') {
  fail('Windows signature verification requires Windows.');
}

if (!fs.existsSync(unpackedDir)) {
  fail(`missing ${path.relative(repoRoot, unpackedDir)}. Run npm run dist:win:unpacked first.`);
}

const binaries = collectBinaries(unpackedDir);
if (binaries.length === 0) {
  fail(`no exe/dll files found under ${path.relative(repoRoot, unpackedDir)}.`);
}

const productExePath = path.join(unpackedDir, productExe);
if (!fs.existsSync(productExePath)) {
  fail(`missing ${path.relative(repoRoot, productExePath)}.`);
}

const signatures = readSignatures(binaries);
const invalid = signatures.filter((signature) => signature.Status !== 'Valid');

if (invalid.length > 0) {
  console.error('[VerifyWinSign] unsigned or invalid Windows binaries:');
  for (const signature of invalid) {
    console.error(`  - ${path.relative(repoRoot, signature.Path)}: ${signature.Status} ${signature.StatusMessage}`);
  }
  fail('win-unpacked must be fully signed before building the installer.');
}

console.log(`[VerifyWinSign] verified ${signatures.length} signed exe/dll file(s) in release/win-unpacked.`);
