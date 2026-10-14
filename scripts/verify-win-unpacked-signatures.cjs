'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { checkPortableGitHealth } = require('./setup-mingit.js');

const repoRoot = path.join(__dirname, '..');
const packageVersion = require('../package.json').version;
const unpackedDir = path.join(repoRoot, 'release', 'win-unpacked');
const productExe = 'NextWork.exe';
const portableGitRoot = path.join(unpackedDir, 'resources', 'mingit');
const portableGitBashCandidates = [
  path.join(portableGitRoot, 'bin', 'bash.exe'),
  path.join(portableGitRoot, 'usr', 'bin', 'bash.exe'),
];
const portableGitRuntimeDirs = [
  path.join(unpackedDir, 'resources', 'mingit', 'dev', 'shm'),
  path.join(unpackedDir, 'resources', 'mingit', 'dev', 'mqueue'),
];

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
      '  [PSCustomObject]@{ Path = $_; Status = [string]$sig.Status; StatusMessage = [string]$sig.StatusMessage; Timestamped = [bool]$sig.TimeStamperCertificate }',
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

const portableGitBash = portableGitBashCandidates.find((candidate) => fs.existsSync(candidate));
if (!portableGitBash) {
  fail(
    'win-unpacked is missing PortableGit bash.exe. Expected one of: '
    + portableGitBashCandidates.map((candidate) => path.relative(repoRoot, candidate)).join(', ')
    + '. Run npm run dist:win:unpacked again before signing.'
  );
}

const missingPortableGitRuntimeDirs = portableGitRuntimeDirs.filter((dir) => !fs.existsSync(dir));
if (missingPortableGitRuntimeDirs.length > 0) {
  fail(
    'win-unpacked is missing PortableGit runtime directories: '
    + missingPortableGitRuntimeDirs.map((dir) => path.relative(repoRoot, dir)).join(', ')
    + '. Run npm run dist:win:unpacked again before signing.'
  );
}
const portableGitHealth = checkPortableGitHealth(portableGitRoot, { execute: true });
if (!portableGitHealth.ok) {
  fail(`win-unpacked PortableGit health check failed: ${portableGitHealth.reason}`);
}
console.log(`[VerifyWinSign] verified packaged PortableGit health: ${path.relative(repoRoot, portableGitBash)}.`);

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
const missingTimestamps = signatures.filter((signature) => !signature.Timestamped);

if (invalid.length > 0) {
  console.error('[VerifyWinSign] unsigned or invalid Windows binaries:');
  for (const signature of invalid) {
    console.error(`  - ${path.relative(repoRoot, signature.Path)}: ${signature.Status} ${signature.StatusMessage}`);
  }
  fail('win-unpacked must be fully signed before building the installer.');
}

if (missingTimestamps.length > 0) {
  console.error('[VerifyWinSign] Windows binaries missing timestamps:');
  for (const signature of missingTimestamps) {
    console.error(`  - ${path.relative(repoRoot, signature.Path)}`);
  }
  fail('win-unpacked must be fully timestamped before building the installer.');
}

const versionInfo = JSON.parse(execFileSync(
  'powershell.exe',
  [
    '-NoProfile', '-NonInteractive', '-Command',
    `$info = (Get-Item -LiteralPath '${productExePath.replace(/'/g, "''")}').VersionInfo; [PSCustomObject]@{ FileDescription = $info.FileDescription; ProductName = $info.ProductName; CompanyName = $info.CompanyName; FileVersion = $info.FileVersion } | ConvertTo-Json`,
  ],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
));
if (versionInfo.FileDescription !== 'NextWork' || versionInfo.ProductName !== 'NextWork'
  || versionInfo.CompanyName !== 'NextWork' || versionInfo.FileVersion !== `${packageVersion}.0`) {
  fail(`NextWork.exe has incorrect release metadata: ${JSON.stringify(versionInfo)}`);
}

console.log(`[VerifyWinSign] verified ${signatures.length} signed exe/dll file(s) in release/win-unpacked.`);
