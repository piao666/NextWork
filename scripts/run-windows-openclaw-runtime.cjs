'use strict';

const path = require('path');
const { spawnSync } = require('child_process');
const { ensurePortableGit, checkPortableGitHealth } = require('./setup-mingit.js');

const repoRoot = path.join(__dirname, '..');
const portableGitRoot = path.join(repoRoot, 'resources', 'mingit');
const targetId = (process.argv[2] || 'win-x64').trim();

if (process.platform !== 'win32') {
  console.error('[run-windows-openclaw-runtime] Windows OpenClaw runtime builds must run on Windows.');
  process.exit(1);
}

async function main() {
  await ensurePortableGit({ required: true });
  const health = checkPortableGitHealth(portableGitRoot, { execute: true });
  if (!health.ok) {
    throw new Error(`PortableGit health check failed before OpenClaw runtime build. ${health.reason}`);
  }

  const env = { ...process.env };
  const pathKeys = Object.keys(env).filter((key) => key.toUpperCase() === 'PATH');
  const inheritedPath = pathKeys.map((key) => env[key]).filter(Boolean).join(path.delimiter);
  for (const key of pathKeys) delete env[key];
  // ⚠️ 只前置 mingit 的 cmd（git.exe 在那里）。**不要再把 bin / usr/bin 也前置**：
  // 那样 bash 仍解析到系统 Git 的（mingit 的 bash 路径含中文时会被 existsSync
  // 挡掉，见 run-build-openclaw-runtime.cjs），但 mktemp / ls 这些 coreutils 却
  // 被 mingit 的抢走 —— 两套 MSYS 运行时对 /tmp 的解析不一致，mingit 的 mktemp
  // 在那里写不进去，构建脚本第一行 `mktemp -d "${TMPDIR:-/tmp}/..."` 就直接
  // EACCES（2026-09-28 打包链断在这里）。bash 由绝对路径解析，本来也不靠 PATH。
  env.PATH = [path.join(portableGitRoot, 'cmd'), inheritedPath].filter(Boolean).join(path.delimiter);
  env.CLAUDE_CODE_GIT_BASH_PATH = health.bashPath;

  console.log(`[run-windows-openclaw-runtime] PortableGit ready: ${health.bashPath}`);
  console.log(`[run-windows-openclaw-runtime] Building OpenClaw runtime target: ${targetId}`);

  const useNpmCli = Boolean(process.env.npm_execpath);
  const npmCommand = useNpmCli ? process.execPath : 'npm.cmd';
  const npmArgs = useNpmCli
    ? [process.env.npm_execpath, 'run', `openclaw:runtime:${targetId}`]
    : ['run', `openclaw:runtime:${targetId}`];
  const result = spawnSync(npmCommand, npmArgs, {
    cwd: repoRoot,
    env,
    stdio: 'inherit',
    windowsHide: true,
    // Node ≥22.15 / 24 起，Windows 上 spawn 一个 .cmd/.bat 必须显式过 shell，
    // 否则直接 EINVAL（CVE-2024-27980 的连带收紧）。由 npm 拉起我们时
    // npm_execpath 有值、走 process.execPath（node.exe），本来就不受影响；
    // 只有 `node scripts/run-windows-openclaw-runtime.cjs win-x64` 这种直跑才会
    // 落到 npm.cmd 分支 —— 2026-09-28 用户直跑报的就是这条 EINVAL。
    shell: !useNpmCli,
  });

  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}

main().catch((error) => {
  console.error('[run-windows-openclaw-runtime] ERROR:', error instanceof Error ? error.message : String(error));
  process.exit(1);
});
