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
  env.PATH = [
    path.join(portableGitRoot, 'cmd'),
    path.join(portableGitRoot, 'bin'),
    path.join(portableGitRoot, 'usr', 'bin'),
    inheritedPath,
  ].filter(Boolean).join(path.delimiter);
  env.CLAUDE_CODE_GIT_BASH_PATH = health.bashPath;

  console.log(`[run-windows-openclaw-runtime] PortableGit ready: ${health.bashPath}`);
  console.log(`[run-windows-openclaw-runtime] Building OpenClaw runtime target: ${targetId}`);

  const npmCommand = process.env.npm_execpath
    ? process.execPath
    : 'npm.cmd';
  const npmArgs = process.env.npm_execpath
    ? [process.env.npm_execpath, 'run', `openclaw:runtime:${targetId}`]
    : ['run', `openclaw:runtime:${targetId}`];
  const result = spawnSync(npmCommand, npmArgs, {
    cwd: repoRoot,
    env,
    stdio: 'inherit',
    windowsHide: true,
  });

  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}

main().catch((error) => {
  console.error('[run-windows-openclaw-runtime] ERROR:', error instanceof Error ? error.message : String(error));
  process.exit(1);
});
