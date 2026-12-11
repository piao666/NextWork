'use strict';

const fs = require('fs');
const path = require('path');

function syncLocalOpenClawExtensions(runtimeRoot) {
  const rootDir = path.resolve(__dirname, '..');
  const sourceDir = path.join(rootDir, 'openclaw-extensions');
  const targetRoot = runtimeRoot
    ? path.resolve(runtimeRoot)
    : path.join(rootDir, 'vendor', 'openclaw-runtime', 'current');
  const targetExtensionsDir = path.join(targetRoot, 'third-party-extensions');

  if (!fs.existsSync(sourceDir)) {
    return { sourceDir, targetRoot, copied: [] };
  }
  if (!fs.existsSync(targetExtensionsDir)) {
    throw new Error(`Runtime extensions directory does not exist: ${targetExtensionsDir}`);
  }

  const copied = [];
  const entries = fs.readdirSync(sourceDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }
    const src = path.join(sourceDir, entry.name);
    const dest = path.join(targetExtensionsDir, entry.name);
    fs.cpSync(src, dest, { recursive: true, force: true });
    copied.push(entry.name);
  }

  // 拷贝源码后必须编译 TS 入口：否则目录缺 index.js，启动期 heal 会把它当
  // 残缺目录清掉，插件（如 nextwork-requirements-guard 的 before_tool_call 钩子）
  // 静默不加载。编译放在 sync 内、heal 之前，保证启动路径自洽。
  if (copied.length > 0) {
    const { spawnSync } = require('child_process');
    const precompile = path.join(__dirname, 'precompile-openclaw-extensions.cjs');
    const result = spawnSync(process.execPath, [precompile, targetRoot], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      encoding: 'utf8',
    });
    if (result.status !== 0) {
      console.warn(
        `[sync-local-openclaw-extensions] precompile failed (exit ${result.status}):`,
        (result.stderr || result.stdout || '').slice(0, 300),
      );
    }
  }

  return { sourceDir, targetRoot, copied };
}

function main() {
  try {
    const runtimeRoot = (process.argv[2] || '').trim() || undefined;
    const result = syncLocalOpenClawExtensions(runtimeRoot);
    if (result.copied.length === 0) {
      console.log('[sync-local-openclaw-extensions] No local extensions to sync.');
      return;
    }
    console.log(
      `[sync-local-openclaw-extensions] Synced ${result.copied.join(', ')} -> ${path.join(result.targetRoot, 'third-party-extensions')}`,
    );
  } catch (error) {
    console.error(
      `[sync-local-openclaw-extensions] ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  syncLocalOpenClawExtensions,
};
