'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const repoRoot = path.join(__dirname, '..');
const releaseDir = path.join(repoRoot, 'release');
const productExe = 'NextWork.exe';

function fail(message) {
  console.error(`[VerifyNsisPayload] ${message}`);
  process.exit(1);
}

function find7za() {
  const candidates = [
    path.join(repoRoot, 'node_modules', '7zip-bin', 'win', 'x64', '7za.exe'),
    path.join(repoRoot, 'node_modules', '7zip-bin', 'win', 'ia32', '7za.exe'),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate));
}

function findNewestSetup() {
  if (!fs.existsSync(releaseDir)) return null;
  return fs.readdirSync(releaseDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /^NextWork-Setup-.+\.exe$/i.test(entry.name))
    .map((entry) => {
      const filePath = path.join(releaseDir, entry.name);
      return { filePath, mtimeMs: fs.statSync(filePath).mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs)[0]?.filePath ?? null;
}

function getSignatureStatus(filePath) {
  const script = [
    '$ErrorActionPreference = "Stop"',
    `$sig = Get-AuthenticodeSignature -LiteralPath '${filePath.replace(/'/g, "''")}'`,
    '[PSCustomObject]@{ Status = [string]$sig.Status; StatusMessage = [string]$sig.StatusMessage } | ConvertTo-Json',
  ].join('; ');

  const output = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  ).trim();
  return JSON.parse(output);
}

if (process.platform !== 'win32') {
  fail('Windows signature verification requires Windows.');
}

const setupPath = findNewestSetup();
if (!setupPath) {
  fail('no NextWork-Setup installer found under release/.');
}

const sevenZipPath = find7za();
if (!sevenZipPath) {
  fail('7za.exe not found. Run npm install first.');
}

const extractDir = path.join(os.tmpdir(), `lobsterai-nsis-payload-${process.pid}`);
fs.rmSync(extractDir, { recursive: true, force: true });
fs.mkdirSync(extractDir, { recursive: true });

try {
  execFileSync(
    sevenZipPath,
    ['e', setupPath, productExe, `-o${extractDir}`, '-y'],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );

  const payloadExe = path.join(extractDir, productExe);
  if (!fs.existsSync(payloadExe)) {
    fail(`${productExe} was not found inside ${path.basename(setupPath)}.`);
  }

  const signature = getSignatureStatus(payloadExe);
  if (signature.Status !== 'Valid') {
    fail(
      `${productExe} inside ${path.basename(setupPath)} is ${signature.Status}: ${signature.StatusMessage}`,
    );
  }

  console.log(`[VerifyNsisPayload] ${productExe} inside ${path.basename(setupPath)} is signed.`);
} finally {
  fs.rmSync(extractDir, { recursive: true, force: true });
}
