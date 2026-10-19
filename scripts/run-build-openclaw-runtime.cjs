'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

function commandExists(command) {
  const checker = process.platform === 'win32' ? 'where' : 'which';
  const result = spawnSync(checker, [command], { stdio: 'ignore' });
  return result.status === 0;
}

function isWindowsSystemBash(candidatePath) {
  if (!candidatePath) return false;
  const normalized = candidatePath.replace(/\//g, '\\').toLowerCase();
  return normalized.endsWith('\\windows\\system32\\bash.exe')
    || normalized.includes('\\appdata\\local\\microsoft\\windowsapps\\bash.exe');
}

function resolveBashExecutable(rootDir) {
  if (process.platform !== 'win32') {
    return commandExists('bash') ? 'bash' : null;
  }

  // On Windows, we must use Git Bash (MSYS2), NOT WSL's bash.
  // WSL bash (WindowsApps\bash.exe) runs in a separate Linux environment and
  // cannot access Windows-installed node, npm, pnpm, etc.

  // 1. Check all bash locations, prefer Git Bash over WSL bash.
  try {
    const result = spawnSync('where', ['bash'], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (result.status === 0 && result.stdout) {
      const paths = result.stdout.trim().split(/\r?\n/).map(p => p.trim()).filter(Boolean);
      // ⚠️ 这里按 utf-8 解 `where` 的输出，而 `where` 走的是系统 OEM 代码页
      // （中文机器上是 GBK）—— 路径里只要含中文（本仓库就在 D:\...\项目\... 下），
      // 解出来就是乱码，拿它去 spawn 必然 ENOENT。所以解出来的路径必须用
      // existsSync 再验一次，验不过就当这条不算数、继续往下找（下面第 3 段用
      // existsSync 找 bundled mingit 的那条路是安全的，不会踩这个坑）。
      // 2026-09-28：打包链在 check-js-shadow 之后「静默断」的根因就是这条。
      const gitBash = paths.find(p => !isWindowsSystemBash(p) && fs.existsSync(p));
      if (gitBash) return gitBash;
    }
  } catch {}

  // 2. Derive bash path from git installation.
  try {
    const gitResult = spawnSync('where', ['git'], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (gitResult.status === 0 && gitResult.stdout) {
      const gitPath = gitResult.stdout.trim().split(/\r?\n/)[0].trim();
      const gitRoot = path.resolve(path.dirname(gitPath), '..');
      const gitBashCandidates = [
        path.join(gitRoot, 'bin', 'bash.exe'),
        path.join(gitRoot, 'usr', 'bin', 'bash.exe'),
      ];
      for (const candidate of gitBashCandidates) {
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  } catch {}

  // 3. Bundled mingit bash.
  const candidates = [
    path.join(rootDir, 'resources', 'mingit', 'bin', 'bash.exe'),
    path.join(rootDir, 'resources', 'mingit', 'usr', 'bin', 'bash.exe'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

const targetId = (process.argv[2] || '').trim();
if (!targetId) {
  console.error('[run-build-openclaw-runtime] Missing target id (example: mac-arm64, win-x64, linux-x64).');
  process.exit(1);
}

const rootDir = path.resolve(__dirname, '..');
const bashExecutable = resolveBashExecutable(rootDir);
if (!bashExecutable) {
  console.error('[run-build-openclaw-runtime] bash is required but not found.');
  if (process.platform === 'win32') {
    console.error('[run-build-openclaw-runtime] Install Git Bash or run `npm run setup:mingit` first.');
  }
  process.exit(1);
}

// On Windows, normalise the environment for bash:
// 1. Bash expects "PATH" (uppercase) but Windows may use "Path" — merge all
//    case-variants into a single uppercase "PATH".
// 2. Prepend the directory containing the current node binary so that node,
//    npm, pnpm, etc. are findable inside the bash script even when spawned
//    through deeply-nested npm/cmd.exe process chains.
const env = { ...process.env };
env.CI = env.CI || 'true';
if (process.platform === 'win32') {
  const nodeDir = path.dirname(process.execPath);
  const pathEntries = Object.entries(env).filter(([k]) => k.toUpperCase() === 'PATH');
  const pathValue = pathEntries.map(([, v]) => v).join(path.delimiter);
  for (const [k] of pathEntries) delete env[k];
  env.PATH = `${nodeDir}${path.delimiter}${pathValue}`;
}

// Use a relative path so bash never sees Windows drive-letter paths like
// "D:/..." which can fail when invoked through nested npm/cmd.exe chains.
const scriptPath = 'scripts/build-openclaw-runtime.sh';
const result = spawnSync(bashExecutable, [scriptPath, targetId], {
  cwd: rootDir,
  env,
  stdio: 'inherit',
});

// spawnSync 失败时 status 是 null（进程根本没起来，不是脚本自己退的），真原因
// 在 error 里（ENOENT / EINVAL …）。原来这里直接 exit(1) 什么都不打，上层 npm
// 的 && 链看起来就是「上一步跑完莫名其妙断了」——2026-09-28 光这一点就耗掉了
// 用户几个小时。别再把它删掉。
if (result.error) {
  console.error('[run-build-openclaw-runtime] failed to launch bash:', result.error.message);
}

if (typeof result.status === 'number') {
  process.exit(result.status);
}

process.exit(1);
