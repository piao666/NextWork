'use strict';

/**
 * install-openclaw-channel-deps.cjs
 *
 * Workaround for OpenClaw v2026.4.5–v2026.4.8 packaging bug:
 * Top-level dist/ chunk files use bare specifiers to import channel extension
 * dependencies (@buape/carbon, grammy, @larksuiteoapi/node-sdk, etc.), but
 * these packages only exist under dist/extensions/<ext>/node_modules/.
 * Node's module resolution cannot find them from the dist/ directory.
 *
 * This script installs the missing packages into the runtime's root
 * node_modules/ so that bare requires resolve correctly.
 *
 * Fixed upstream in OpenClaw v2026.4.9 (#63065).  Remove this script and its
 * pipeline step after upgrading past v2026.4.8.
 *
 * Usage:
 *   node scripts/install-openclaw-channel-deps.cjs [runtime-root]
 *
 * Defaults to vendor/openclaw-runtime/current if runtime-root is not specified.
 */

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const LABEL = '[install-openclaw-channel-deps]';

// TODO(openclaw-upgrade): Remove the CHANNEL_DEPS part and the "openclaw:channel-deps"
// pipeline step in package.json after upgrading OpenClaw past v2026.4.8.
// ⚠️ LOCAL_EXTENSION_DEPS 那部分**不能**跟着删：它治的是我们在 precompile 阶段引入的
// 外置依赖缺口，与 OpenClaw 版本无关。届时把脚本改名保留即可。
//
// Packages that dist/ chunks import via bare specifiers but are only shipped
// inside individual extension node_modules.
const CHANNEL_DEPS = [
  '@buape/carbon',                  // discord
  '@larksuiteoapi/node-sdk',        // feishu / lark
  'grammy',                         // telegram
  '@grammyjs/runner',               // telegram
  '@grammyjs/transformer-throttler', // telegram
];

// ---------------------------------------------------------------------------
// third-party-extensions 插件的外部依赖（与 CHANNEL_DEPS 同类，但走本地拷贝）
// ---------------------------------------------------------------------------
//
// precompile-openclaw-extensions.cjs 对「目录里有 node_modules 的插件」启用 esbuild
// 的 packages:'external'，把 @sinclair/typebox 这类裸包 import 原样留在产物里
// （插件入口因此从 146KB 缩到 33KB）。而这些插件的 node_modules 里只有一个指回
// runtime 的 openclaw 链接，并没有 typebox；runtime 根的 node_modules 里也没有。
// 于是打包版**没有任何一层**能解析到它 —— 插件整体加载失败，工具全部消失。
// 开发机看不出问题，是因为仓库根的 node_modules/@sinclair/typebox 兜住了查找。
// （2026-09-28 客户机现场：nextclaw_video_generate / nextclaw_image_generate 全查不到）
//
// 这里把副本补进 runtime 根 node_modules —— 插件向上查找两级即可命中，与开发机一致。
// 优先取 third-party-extensions 里现成的实体副本而不是 npm install：既避免 registry
// 抖动，也保证版本与插件 package.json 的声明严格一致。
//
// ⚠️ 这只是补上当前已知的缺口。触发条件是构建机上插件目录里存在 node_modules
// （构建前跑过 dev 就会由 junction 重挂产生），届时**所有**裸包 import 都会被外置。
// 将来若又出现「插件加载失败 / 工具消失」，先查产物里插件入口的体积是否骤降，
// 再对照它的 import 语句往这里加条目。
const LOCAL_EXTENSION_DEPS = [
  { name: '@sinclair/typebox', version: '0.34.49' },
];

/** npm 参数里带版本号，过滤已装状态时需要还原成纯包名。 */
const stripVersion = (spec) => spec.replace(/@[^@/]+$/, '');

const readPackageVersion = (dir) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf-8')).version || null;
  } catch {
    return null;
  }
};

/**
 * 在 third-party-extensions/<plugin>/node_modules/ 下找一份版本匹配的实体副本。
 * 跳过 symlink/junction —— pack-openclaw-tar.cjs 打包时会忽略它们，拷了也传不下去。
 */
function findLocalCopy(extensionsDir, dep) {
  let entries;
  try {
    entries = fs.readdirSync(extensionsDir, { withFileTypes: true });
  } catch {
    return null;
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const candidate = path.join(extensionsDir, entry.name, 'node_modules', ...dep.name.split('/'));
    if (readPackageVersion(candidate) !== dep.version) continue;
    try {
      if (fs.lstatSync(candidate).isSymbolicLink()) continue;
    } catch {
      continue;
    }
    return candidate;
  }

  return null;
}

/**
 * 把 LOCAL_EXTENSION_DEPS 补进 runtime 根 node_modules。
 * 本地找不到副本的返回 "name@version"，交给外层走 npm install 兜底。
 */
function installLocalExtensionDeps(runtimeRoot, nodeModulesDir) {
  const extensionsDir = path.join(runtimeRoot, 'third-party-extensions');
  const needNpm = [];

  for (const dep of LOCAL_EXTENSION_DEPS) {
    const targetDir = path.join(nodeModulesDir, ...dep.name.split('/'));
    if (readPackageVersion(targetDir) === dep.version) {
      console.log(`${LABEL} ${dep.name}@${dep.version} already present in runtime node_modules.`);
      continue;
    }

    const sourceDir = findLocalCopy(extensionsDir, dep);
    if (!sourceDir) {
      console.warn(`${LABEL} No usable local copy of ${dep.name}@${dep.version}; deferring to npm.`);
      needNpm.push(`${dep.name}@${dep.version}`);
      continue;
    }

    fs.mkdirSync(path.dirname(targetDir), { recursive: true });
    fs.cpSync(sourceDir, targetDir, { recursive: true });

    const copied = readPackageVersion(targetDir);
    if (copied !== dep.version) {
      console.error(`${LABEL} Copy of ${dep.name} landed at ${copied}, expected ${dep.version}.`);
      process.exit(1);
    }
    console.log(`${LABEL} Copied ${dep.name}@${copied} into runtime node_modules.`);
  }

  return needNpm;
}

function main() {
  const projectRoot = path.resolve(__dirname, '..');
  const runtimeRoot = process.argv[2]
    || path.join(projectRoot, 'vendor', 'openclaw-runtime', 'current');

  if (!fs.existsSync(runtimeRoot)) {
    console.error(`${LABEL} Runtime root not found: ${runtimeRoot}`);
    process.exit(1);
  }

  const nodeModulesDir = path.join(runtimeRoot, 'node_modules');
  if (!fs.existsSync(nodeModulesDir)) {
    console.error(`${LABEL} node_modules not found in runtime root: ${nodeModulesDir}`);
    process.exit(1);
  }

  // 第三方插件的外置依赖先补（本地拷贝优先），本地没有的并入 npm 兜底列表。
  const noLocalCopy = installLocalExtensionDeps(runtimeRoot, nodeModulesDir);

  // Filter out packages that are already present in root node_modules.
  const missing = [...CHANNEL_DEPS, ...noLocalCopy].filter((dep) => {
    const depDir = path.join(nodeModulesDir, ...stripVersion(dep).split('/'));
    return !fs.existsSync(depDir);
  });

  if (missing.length === 0) {
    console.log(`${LABEL} All channel deps already present, nothing to install.`);
    return;
  }

  console.log(`${LABEL} Installing ${missing.length} missing channel dep(s): ${missing.join(', ')}`);

  const isWin = process.platform === 'win32';
  const npmCmd = isWin ? 'npm.cmd' : 'npm';
  const result = spawnSync(npmCmd, ['install', '--no-save', ...missing], {
    cwd: runtimeRoot,
    encoding: 'utf-8',
    stdio: 'pipe',
    shell: isWin,
    windowsVerbatimArguments: isWin,
    timeout: 5 * 60 * 1000,
  });

  if (result.error) {
    console.error(`${LABEL} npm install failed: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    console.error(`${LABEL} npm install failed (exit ${result.status})`);
    if (result.stderr) {
      console.error(result.stderr.substring(0, 1000));
    }
    process.exit(1);
  }

  // Verify installation
  const stillMissing = missing.filter((dep) => {
    const depDir = path.join(nodeModulesDir, ...stripVersion(dep).split('/'));
    return !fs.existsSync(depDir);
  });

  if (stillMissing.length > 0) {
    console.error(`${LABEL} Failed to install: ${stillMissing.join(', ')}`);
    process.exit(1);
  }

  console.log(`${LABEL} Done. Installed ${missing.length} package(s).`);
}

main();
