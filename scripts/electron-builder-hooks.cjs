'use strict';

const path = require('path');
const os = require('os');
const {
  existsSync, readdirSync, statSync, mkdirSync, readFileSync, rmSync, lstatSync, renameSync, symlinkSync,
  mkdtempSync, statfsSync, writeFileSync,
} = require('fs');
const { spawnSync } = require('child_process');
const asar = require('@electron/asar');
const { OPENCLAW_BUNDLE_ASSET_TARGETS } = require('./openclaw-bundle-assets.cjs');
const { ensurePortablePythonRuntime, checkRuntimeHealth } = require('./setup-python-runtime.js');
const { ensurePortableGit, checkPortableGitHealth } = require('./setup-mingit.js');
const { syncLocalOpenClawExtensions } = require('./sync-local-openclaw-extensions.cjs');
const { packMultipleSources } = require('./pack-openclaw-tar.cjs');
const { DIST_DIFFS_EXTENSION_DIR, DIST_EXTENSIONS_DIR, summarizeGatewayAsarEntries } = require('./openclaw-runtime-packaging.cjs');
const { collectHostPeerLeftovers, measureDirectorySize } = require('./openclaw-plugin-host-peer-leftovers.cjs');

// resedit only serves the manual Windows signing flow (NEXTWORK_MANUAL_WIN_SIGN=1).
// Requiring it at file scope made every platform — including macOS and Linux, which
// never call this — fail during electron-builder's config load with
// "Cannot find module 'resedit'" whenever the package was absent from node_modules.
// Load it lazily so only the Win32 manual-sign path depends on it.
function editWindowsExecutableResources(exePath, options) {
  return require('./edit-win-executable-resources.cjs').editWindowsExecutableResources(exePath, options);
}

function isWindowsTarget(context) {
  return context?.electronPlatformName === 'win32';
}

function isMacTarget(context) {
  return context?.electronPlatformName === 'darwin';
}

function resolveTargetArch(context) {
  if (context?.arch === 3) return 'arm64';
  if (context?.arch === 0) return 'ia32';
  if (context?.arch === 1) return 'x64';
  if (process.arch === 'arm64') return 'arm64';
  if (process.arch === 'ia32') return 'ia32';
  return 'x64';
}

function resolveOpenClawRuntimeTargetId(context) {
  const platform = context?.electronPlatformName;
  const arch = resolveTargetArch(context);

  if (platform === 'darwin') {
    return arch === 'x64' ? 'mac-x64' : 'mac-arm64';
  }
  if (platform === 'win32') {
    return arch === 'arm64' ? 'win-arm64' : 'win-x64';
  }
  if (platform === 'linux') {
    return arch === 'arm64' ? 'linux-arm64' : 'linux-x64';
  }

  return null;
}

function readRuntimeBuildInfo(runtimeRoot) {
  const buildInfoPath = path.join(runtimeRoot, 'runtime-build-info.json');
  if (!existsSync(buildInfoPath)) {
    return null;
  }

  try {
    const parsed = JSON.parse(readFileSync(buildInfoPath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function getOpenClawRuntimeBuildHint(targetId) {
  if (!targetId) {
    return 'npm run openclaw:runtime:host';
  }
  return `npm run openclaw:runtime:${targetId}`;
}

function syncCurrentOpenClawRuntimeForTarget(context) {
  const runtimeBase = path.join(__dirname, '..', 'vendor', 'openclaw-runtime');
  const currentRoot = path.join(runtimeBase, 'current');
  const targetId = resolveOpenClawRuntimeTargetId(context);

  if (!targetId) {
    return { runtimeRoot: currentRoot, targetId: null };
  }

  const targetRoot = path.join(runtimeBase, targetId);
  if (!existsSync(targetRoot)) {
    return { runtimeRoot: currentRoot, targetId };
  }

  const currentBuildInfo = readRuntimeBuildInfo(currentRoot);
  if (currentBuildInfo?.target !== targetId) {
    // `current` is normally a symlink/junction to the matching target dir,
    // created by scripts/sync-openclaw-runtime-current.cjs. On arch mismatch
    // (e.g. building x64 after arm64) it must be swapped. Never rmSync + cpSync
    // a real copy here: recursively removing a multi-GB node_modules tree races
    // with scanners/holders (macOS ENOTEMPTY), and a real copy defeats the
    // symlink design the packaging relies on.
    // 1) Remove the old `current`. For a symlink this unlinks it; for a stale
    //    real directory it retries on transient ENOTEMPTY.
    let staleRoot = null;
    if (existsSync(currentRoot)) {
      try {
        rmSync(currentRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } catch {
        // Deletion in place refused — rename is atomic and never requires the
        // dir to be empty. Move it aside rather than failing the pack.
        staleRoot = `${currentRoot}.stale.${process.pid}`;
        renameSync(currentRoot, staleRoot);
        console.warn(`[electron-builder-hooks] current runtime held, moved stale copy to ${staleRoot}`);
      }
    }
    // 2) Re-link `current` to the freshly built target (same approach as
    //    sync-openclaw-runtime-current.cjs). Near-instant, no full copy.
    if (!existsSync(currentRoot)) {
      const linkType = process.platform === 'win32' ? 'junction' : 'dir';
      symlinkSync(targetRoot, currentRoot, linkType);
    }
    // 3) Best-effort cleanup of the stale copy; never fail the build over it.
    if (staleRoot) {
      try {
        rmSync(staleRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } catch { /* leftover collected on a later build */ }
    }
    console.log(`[electron-builder-hooks] Synced OpenClaw runtime ${targetId} -> current`);
  }

  return { runtimeRoot: currentRoot, targetId };
}

function verifyPreinstalledPlugins(runtimeRoot, buildHint) {
  const pkgPath = path.join(__dirname, '..', 'package.json');
  let plugins = [];
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    plugins = (pkg.openclaw && pkg.openclaw.plugins) || [];
  } catch {
    return; // Cannot read package.json — skip verification
  }

  if (!Array.isArray(plugins) || plugins.length === 0) {
    return;
  }

  const extensionsDir = path.join(runtimeRoot, 'third-party-extensions');
  const missing = [];
  const skippedOptional = [];

  for (const plugin of plugins) {
    if (!plugin.id) continue;
    const pluginDir = path.join(extensionsDir, plugin.id);
    if (!existsSync(pluginDir)) {
      if (plugin.optional) {
        skippedOptional.push(plugin.id);
        continue;
      }
      missing.push(plugin.id);
    }
  }

  if (missing.length > 0) {
    throw new Error(
      '[electron-builder-hooks] Preinstalled OpenClaw plugins missing from runtime: '
      + missing.join(', ')
      + `. Run \`${buildHint}\` (which includes openclaw:plugins) before packaging.`,
    );
  }

verifyNoHostPeerLeftovers(extensionsDir, plugins);

  if (skippedOptional.length > 0) {
    console.log(
      `[electron-builder-hooks] Optional OpenClaw plugins not bundled from this network: ${skippedOptional.join(', ')}`
    );
  }

  console.log(
    `[electron-builder-hooks] Verified ${plugins.length - skippedOptional.length} required OpenClaw plugin(s).`
  );
}

// A plugin whose node_modules still carries the openclaw peer dependency tree
// adds hundreds of MB to the installer (see openclaw-plugin-host-peer-leftovers.cjs).
// openclaw:prune removes it; anything left here means the runtime was not
// rebuilt through the normal chain, so fail instead of shipping it silently.
const PLUGIN_SIZE_WARN_BYTES = 100 * 1024 * 1024;

function verifyNoHostPeerLeftovers(extensionsDir, plugins) {
  const problems = [];
  for (const plugin of plugins) {
    if (!plugin.id) continue;
    const pluginDir = path.join(extensionsDir, plugin.id);
    if (!existsSync(pluginDir)) continue;

    const leftovers = collectHostPeerLeftovers(pluginDir);
    if (leftovers.length > 0) {
      const preview = leftovers.slice(0, 3).map((item) => item.location).join(', ');
      const more = leftovers.length > 3 ? ` and ${leftovers.length - 3} more` : '';
      problems.push(`${plugin.id}: ${preview}${more}`);
    }

    const sizeBytes = measureDirectorySize(pluginDir);
    if (sizeBytes > PLUGIN_SIZE_WARN_BYTES) {
      console.warn(
        `[electron-builder-hooks] Preinstalled OpenClaw plugin ${plugin.id} is `
        + `${(sizeBytes / 1024 / 1024).toFixed(1)} MB; check its node_modules before shipping.`,
      );
    }
  }

  if (problems.length > 0) {
    throw new Error(
      '[electron-builder-hooks] Preinstalled OpenClaw plugins still contain openclaw peer dependency trees: '
      + problems.join('; ')
      + '. Run `npm run openclaw:prune`, or delete vendor/openclaw-plugins/<id> and re-run `npm run openclaw:plugins`.',
    );
  }
}

// Plugin-dist SDK subpaths this runtime no longer exports, mapped to the module
// that now provides the same symbols. Kept in step with
// PLUGIN_DIST_SDK_SUBPATH_ALIASES in src/main/libs/openclawLocalExtensions.ts,
// which re-applies the same rewrite at engine start as a safety net for
// runtimes rebuilt after packaging (idempotent: no match, no write).
//
// Applying it here — on the vendor runtime tree, before the mac extraResources
// copy and the Windows tar pack — means both artifacts ship already rewritten,
// so the channel never depends on a runtime write into the bundle. The
// rewrite is plain text inside an already-signed-later payload, so codesign
// covers the fixed content either way.
//
// NOT here: the `node_modules/openclaw` peer link. macOS codesign rejects
// symlinks inside app bundles — that is exactly why removeAllBinDirsInCfmind()
// has to delete .bin/ before signing — so a link planted in the vendor tree
// would either break signing (preserved by the copy) or balloon the installer
// (dereferenced into a full engine copy per plugin). It stays a runtime heal;
// see ensureThirdPartyPluginPeerLinks() in openclawLocalExtensions.ts.
const PLUGIN_DIST_SDK_SUBPATH_ALIASES = {
  'openclaw/plugin-sdk/channel-runtime': 'openclaw/plugin-sdk/channel-message',
};

function healBundledPluginSdkSubpaths(runtimeRoot) {
  const thirdPartyDir = path.join(runtimeRoot, 'third-party-extensions');
  let entries;
  try {
    entries = readdirSync(thirdPartyDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const patchedFiles = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const pluginDir = path.join(thirdPartyDir, entry.name);
    // Only touch directories that declare the openclaw plugin contract.
    if (!existsSync(path.join(pluginDir, 'openclaw.plugin.json'))) continue;

    const distDir = path.join(pluginDir, 'dist');
    let distEntries;
    try {
      distEntries = readdirSync(distDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const distEntry of distEntries) {
      if (!distEntry.isFile() || !/\.(?:js|mjs|cjs)$/.test(distEntry.name)) continue;
      const filePath = path.join(distDir, distEntry.name);
      let source;
      try {
        source = readFileSync(filePath, 'utf8');
      } catch {
        continue;
      }
      let next = source;
      for (const [legacy, replacement] of Object.entries(PLUGIN_DIST_SDK_SUBPATH_ALIASES)) {
        // Match the subpath only inside quotes, so a plain comment mention
        // can never be rewritten.
        next = next.replaceAll(`"${legacy}"`, `"${replacement}"`).replaceAll(`'${legacy}'`, `'${replacement}'`);
      }
      if (next === source) continue;
      writeFileSync(filePath, next, 'utf8');
      patchedFiles.push(`${entry.name}/dist/${distEntry.name}`);
    }
  }

  if (patchedFiles.length > 0) {
    console.log(`[electron-builder-hooks] Healed plugin SDK subpaths in: ${patchedFiles.join(', ')}`);
  }
  return patchedFiles;
}

function hasCompiledLocalExtension(runtimeRoot, extensionId) {
  const pluginDir = path.join(runtimeRoot, 'third-party-extensions', extensionId);
  if (!existsSync(path.join(pluginDir, 'openclaw.plugin.json'))
    || !existsSync(path.join(pluginDir, 'index.js'))) {
    return false;
  }

  const packageJsonPath = path.join(pluginDir, 'package.json');
  if (!existsSync(packageJsonPath)) {
    return false;
  }

  try {
    const pkg = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
    return Array.isArray(pkg.openclaw?.extensions)
      && pkg.openclaw.extensions.includes('./index.js');
  } catch {
    return false;
  }
}

function precompileLocalExtensions(runtimeRoot, buildHint) {
  const scriptPath = path.join(__dirname, 'precompile-openclaw-extensions.cjs');
  const result = spawnSync(process.execPath, [scriptPath, runtimeRoot], {
    cwd: path.join(__dirname, '..'),
    stdio: 'inherit',
  });

  if (result.status !== 0) {
    throw new Error(
      '[electron-builder-hooks] Failed to precompile local OpenClaw extensions. '
      + `Run \`${buildHint}\` before packaging.`,
    );
  }
}

// precompile-openclaw-extensions.cjs 对「目录里有 node_modules 的插件」启用 esbuild
// 的 packages:'external'，插件入口里的 @sinclair/typebox 这类裸包 import 会被原样保留，
// 必须由 runtime 根的 node_modules 提供（开发机靠仓库根兜底，打包版没有那一层，
// 于是插件整体加载失败、工具全部消失 —— 2026-09-28 客户机现场）。
//
// 为什么必须挂在这里而不是只靠 openclaw:runtime:* 那条链：
//   1. dist:win / dist:win:unpacked 不重跑 openclaw:runtime:*，只吃 vendor 树的现状；
//   2. 上面的 ensureBundledLocalExtensions 在 index.js 缺失时会重跑 precompile，
//      把裸包 import 重新外置，而它自己不会跟着补依赖；
//   3. runtime 树一旦被 openclaw:ensure 重建，手工补过的依赖就没了。
// 脚本幂等（已就位即打印 already present 并返回），零网络，可无条件每轮跑。
function ensureBundledExternalDeps(runtimeRoot, buildHint) {
  const scriptPath = path.join(__dirname, 'install-openclaw-channel-deps.cjs');
  const result = spawnSync(process.execPath, [scriptPath, runtimeRoot], {
    cwd: path.join(__dirname, '..'),
    stdio: 'inherit',
  });

  if (result.status !== 0) {
    throw new Error(
      '[electron-builder-hooks] Failed to install bundled OpenClaw external deps. '
      + `Run \`${buildHint}\` before packaging.`,
    );
  }
}

function ensureBundledLocalExtensions(runtimeRoot, buildHint) {
  const requiredLocalExtensions = ['mcp-bridge', 'ask-user-question', 'lobster-media-generation'];
  const missingCompiledExtensions = requiredLocalExtensions.filter(
    (extensionId) => !hasCompiledLocalExtension(runtimeRoot, extensionId),
  );

  if (missingCompiledExtensions.length === 0) {
    return;
  }

  console.log(
    '[electron-builder-hooks] Restoring local OpenClaw extensions before packaging: '
    + missingCompiledExtensions.join(', '),
  );
  syncLocalOpenClawExtensions(runtimeRoot);
  precompileLocalExtensions(runtimeRoot, buildHint);

  const stillMissing = requiredLocalExtensions.filter(
    (extensionId) => !hasCompiledLocalExtension(runtimeRoot, extensionId),
  );
  if (stillMissing.length > 0) {
    throw new Error(
      '[electron-builder-hooks] Bundled OpenClaw runtime is missing compiled local extensions: '
      + stillMissing.join(', ')
      + `. Run \`${buildHint}\` before packaging.`,
    );
  }
}

function ensureBundledOpenClawRuntime(context) {
  const { runtimeRoot, targetId } = syncCurrentOpenClawRuntimeForTarget(context);
  const buildHint = getOpenClawRuntimeBuildHint(targetId);

  ensureBundledLocalExtensions(runtimeRoot, buildHint);
  // 紧跟在可能重跑 precompile 的步骤之后：只要插件入口里还有被外置的裸包 import，
  // 就在这里把依赖补齐，后续所有平台的 extraResources / tar 打包都拿得到。
  ensureBundledExternalDeps(runtimeRoot, buildHint);

  const requiredExternalPaths = [
    path.join(runtimeRoot, 'node_modules'),
  ];
  const missingExternal = requiredExternalPaths.filter((candidate) => !existsSync(candidate));
  if (missingExternal.length > 0) {
    throw new Error(
      '[electron-builder-hooks] Bundled OpenClaw runtime is incomplete. Missing: '
      + missingExternal.join(', ')
      + `. Run \`${buildHint}\` before packaging.`,
    );
  }

  // Verify preinstalled plugins are present in the runtime extensions directory
  verifyPreinstalledPlugins(runtimeRoot, buildHint);

  // Rewrite plugin dist imports of retired plugin-sdk subpaths on the vendor
  // tree, so the packaged runtime ships already fixed instead of healing
  // itself in place on every launch (see the alias table below).
  healBundledPluginSdkSubpaths(runtimeRoot);

  // Verify gateway-bundle.mjs exists and is reasonably sized.
  // Without it, Windows first-launch falls back to loading ~1100 ESM modules
  // individually, causing 80-100s startup delay.
  const gatewayBundlePath = path.join(runtimeRoot, 'gateway-bundle.mjs');
  if (!existsSync(gatewayBundlePath)) {
    throw new Error(
      '[electron-builder-hooks] gateway-bundle.mjs is missing from '
      + runtimeRoot
      + '. Run `npm run openclaw:bundle` before packaging.',
    );
  }
  const gatewayBundleStat = statSync(gatewayBundlePath);
  if (gatewayBundleStat.size < 1_000_000) {
    throw new Error(
      '[electron-builder-hooks] gateway-bundle.mjs is suspiciously small ('
      + gatewayBundleStat.size
      + ' bytes, expected ~27MB). Rebuild with: `npm run openclaw:bundle`.',
    );
  }

  const missingBundleAssets = OPENCLAW_BUNDLE_ASSET_TARGETS
    .map((target) => path.join(runtimeRoot, target.targetFile))
    .filter((candidate) => !existsSync(candidate));
  if (missingBundleAssets.length > 0) {
    throw new Error(
      '[electron-builder-hooks] Bundled OpenClaw runtime is missing gateway bundle assets: '
      + missingBundleAssets.join(', ')
      + '. Run `npm run openclaw:bundle` before packaging.',
    );
  }

  const gatewayAsarPath = path.join(runtimeRoot, 'gateway.asar');
  if (existsSync(gatewayAsarPath)) {
    let summary;
    try {
      summary = summarizeGatewayAsarEntries(asar.listPackage(gatewayAsarPath));
    } catch (error) {
      throw new Error(
        '[electron-builder-hooks] Failed to read OpenClaw gateway.asar: '
        + `${gatewayAsarPath}. ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (!summary.hasOpenClawEntry || !summary.hasControlUiIndex || !summary.hasGatewayEntry || summary.hasBundledExtensions) {
      throw new Error(
        '[electron-builder-hooks] OpenClaw gateway.asar is incomplete. '
        + `openclaw.mjs=${summary.hasOpenClawEntry}, control-ui=${summary.hasControlUiIndex}, entry=${summary.hasGatewayEntry}, extensions=${summary.hasBundledExtensions}.`,
      );
    }

    const bundledExtensionsDir = path.join(runtimeRoot, DIST_EXTENSIONS_DIR);
    if (!existsSync(bundledExtensionsDir)) {
      throw new Error(
        '[electron-builder-hooks] Bundled OpenClaw runtime is missing bare dist/extensions. '
        + `Expected ${bundledExtensionsDir} after gateway.asar packing.`,
      );
    }

    const diffsExtensionDir = path.join(runtimeRoot, DIST_DIFFS_EXTENSION_DIR);
    if (existsSync(diffsExtensionDir)) {
      throw new Error(
        '[electron-builder-hooks] Bundled OpenClaw runtime still contains the diffs extension. '
        + `Expected ${diffsExtensionDir} to be removed before packaging.`,
      );
    }

    return;
  }

  const legacyRequiredPaths = [
    path.join(runtimeRoot, 'openclaw.mjs'),
    path.join(runtimeRoot, 'dist', 'control-ui', 'index.html'),
  ];

  const hasLegacyEntry = existsSync(path.join(runtimeRoot, 'dist', 'entry.js'))
    || existsSync(path.join(runtimeRoot, 'dist', 'entry.mjs'));
  if (!hasLegacyEntry) {
    throw new Error(
      '[electron-builder-hooks] Missing OpenClaw runtime entry. '
      + `Expected ${path.join(runtimeRoot, 'dist', 'entry.js')} or ${path.join(runtimeRoot, 'dist', 'entry.mjs')}, `
      + `or ${path.join(runtimeRoot, 'gateway.asar')}.`,
    );
  }

  const missingLegacy = legacyRequiredPaths.filter((candidate) => !existsSync(candidate));
  if (missingLegacy.length > 0) {
    throw new Error(
      '[electron-builder-hooks] Bundled OpenClaw legacy runtime is incomplete. Missing: '
      + missingLegacy.join(', ')
      + `. Run \`${buildHint}\` before packaging.`,
    );
  }
}

function findPackagedBash(appOutDir) {
  const candidates = [
    path.join(appOutDir, 'resources', 'mingit', 'bin', 'bash.exe'),
    path.join(appOutDir, 'resources', 'mingit', 'usr', 'bin', 'bash.exe'),
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

function verifyPackagedPortableGitRuntimeDirs(appOutDir) {
  const requiredDirs = [
    path.join(appOutDir, 'resources', 'mingit', 'dev', 'shm'),
    path.join(appOutDir, 'resources', 'mingit', 'dev', 'mqueue'),
  ];
  const createdDirs = [];

  for (const dir of requiredDirs) {
    if (existsSync(dir)) continue;
    mkdirSync(dir, { recursive: true });
    createdDirs.push(dir);
  }

  const missingDirs = requiredDirs.filter((dir) => !existsSync(dir));
  if (missingDirs.length > 0) {
    throw new Error(
      'Windows package is missing required PortableGit runtime directories. '
      + `Missing: ${missingDirs.join(', ')}`
    );
  }

  if (createdDirs.length > 0) {
    console.log(
      '[electron-builder-hooks] Created missing PortableGit runtime directories: '
      + createdDirs.join(', ')
    );
  }

  console.log(
    '[electron-builder-hooks] Verified PortableGit runtime directories: '
    + requiredDirs.join(', ')
  );
}

function findPackagedPythonExecutable(appOutDir) {
  const candidates = [
    path.join(appOutDir, 'resources', 'python-win', 'python.exe'),
    path.join(appOutDir, 'resources', 'python-win', 'python3.exe'),
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

function applyMacIconFix(appPath) {
  console.log('[electron-builder-hooks] Applying macOS icon fix for Apple Silicon compatibility...');

  const infoPlistPath = path.join(appPath, 'Contents', 'Info.plist');
  const resourcesPath = path.join(appPath, 'Contents', 'Resources');
  const iconPath = path.join(resourcesPath, 'icon.icns');

  if (!existsSync(infoPlistPath)) {
    console.warn(`[electron-builder-hooks] Info.plist not found at ${infoPlistPath}`);
    return;
  }

  if (!existsSync(iconPath)) {
    console.warn(`[electron-builder-hooks] icon.icns not found at ${iconPath}`);
    return;
  }

  // Check if CFBundleIconName already exists
  const checkResult = spawnSync('plutil', [
    '-extract', 'CFBundleIconName', 'raw', infoPlistPath
  ], { encoding: 'utf-8' });

  if (checkResult.status !== 0) {
    // CFBundleIconName doesn't exist, add it
    console.log('[electron-builder-hooks] Adding CFBundleIconName to Info.plist...');
    const addResult = spawnSync('plutil', [
      '-insert', 'CFBundleIconName', '-string', 'icon', infoPlistPath
    ], { encoding: 'utf-8' });

    if (addResult.status === 0) {
      console.log('[electron-builder-hooks] ✓ CFBundleIconName added successfully');
    } else {
      console.warn('[electron-builder-hooks] Failed to add CFBundleIconName:', addResult.stderr);
    }
  } else {
    console.log('[electron-builder-hooks] ✓ CFBundleIconName already present');
  }

  // Clear extended attributes
  spawnSync('xattr', ['-cr', appPath], { encoding: 'utf-8' });

  // Touch the app to update modification time
  spawnSync('touch', [appPath], { encoding: 'utf-8' });
  spawnSync('touch', [resourcesPath], { encoding: 'utf-8' });

  console.log('[electron-builder-hooks] ✓ macOS icon fix applied');
}

/**
 * Remove all node_modules/.bin directories from the cfmind tree.
 *
 * macOS codesign rejects symlinks inside app bundles (even valid relative ones).
 * .bin/ directories contain only CLI wrapper symlinks that are never used at
 * runtime, so removing them entirely is safe and fixes signing.
 */
function removeAllBinDirsInCfmind(appOutDir) {
  const cfmindDir = path.join(appOutDir, 'Contents', 'Resources', 'cfmind');

  if (!existsSync(cfmindDir)) {
    return;
  }

  console.log('[electron-builder-hooks] Removing node_modules/.bin directories from cfmind...');

  let removedCount = 0;
  const walk = (dir) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (!entry.isDirectory()) continue;
      if (entry.name === '.bin' && path.basename(path.dirname(full)) === 'node_modules') {
        rmSync(full, { recursive: true, force: true });
        removedCount++;
        continue;
      }
      walk(full);
    }
  };
  walk(cfmindDir);

  console.log(`[electron-builder-hooks] ✓ Removed ${removedCount} .bin director${removedCount === 1 ? 'y' : 'ies'} from cfmind`);
}

/**
 * Check if a command exists in the system PATH.
 */
function hasCommand(command) {
  const checker = process.platform === 'win32' ? 'where' : 'which';
  const result = spawnSync(checker, [command], { stdio: 'ignore' });
  return result.status === 0;
}

/**
 * Install dependencies for all skills in the SKILLs directory.
 * This ensures bundled skills include node_modules for users without npm.
 */
function installSkillDependencies() {
  // Check if npm is available (should be available during build)
  if (!hasCommand('npm')) {
    console.warn('[electron-builder-hooks] npm not found in PATH, skipping skill dependency installation');
    console.warn('[electron-builder-hooks]   (This is only a warning - skills will be installed at runtime if needed)');
    return;
  }

  const skillsDir = path.join(__dirname, '..', 'SKILLs');
  if (!existsSync(skillsDir)) {
    console.log('[electron-builder-hooks] SKILLs directory not found, skipping skill dependency installation');
    return;
  }

  console.log('[electron-builder-hooks] Installing skill dependencies...');

  const entries = readdirSync(skillsDir);
  let installedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;

  for (const entry of entries) {
    const skillPath = path.join(skillsDir, entry);
    const stat = statSync(skillPath);
    if (!stat.isDirectory()) continue;

    const packageJsonPath = path.join(skillPath, 'package.json');
    const nodeModulesPath = path.join(skillPath, 'node_modules');

    if (!existsSync(packageJsonPath)) {
      continue; // No package.json, skip
    }

    if (existsSync(nodeModulesPath)) {
      console.log(`[electron-builder-hooks]   ${entry}: node_modules exists, skipping`);
      skippedCount++;
      continue;
    }

    console.log(`[electron-builder-hooks]   ${entry}: installing dependencies...`);
    // On Windows, use shell: true so cmd.exe resolves npm.cmd correctly
    const isWin = process.platform === 'win32';
    const result = spawnSync('npm', ['install'], {
      cwd: skillPath,
      encoding: 'utf-8',
      stdio: 'pipe',
      timeout: 5 * 60 * 1000, // 5 minute timeout
      shell: isWin,
    });

    if (result.status === 0) {
      console.log(`[electron-builder-hooks]   ${entry}: ✓ installed`);
      installedCount++;
    } else {
      console.error(`[electron-builder-hooks]   ${entry}: ✗ failed`);
      if (result.error) {
        console.error(`[electron-builder-hooks]     Error: ${result.error.message}`);
      }
      if (result.stderr) {
        console.error(`[electron-builder-hooks]     ${result.stderr.substring(0, 200)}`);
      }
      failedCount++;
    }
  }

  console.log(`[electron-builder-hooks] Skill dependencies: ${installedCount} installed, ${skippedCount} skipped, ${failedCount} failed`);
}

function directoryTotalFileBytes(rootDir) {
  let total = 0;
  const stack = [rootDir];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;
      try {
        total += statSync(fullPath).size;
      } catch {
        // Unreadable entries are ignored; the result feeds an MB-granularity
        // estimate that already carries an explicit safety margin.
      }
    }
  }
  return total;
}

/**
 * Emit the build-time payload size metadata consumed by scripts/nsis-installer.nsh
 * (via `!include "${PROJECT_DIR}\build-tar\win-installer-payload-size.nsh"`).
 *
 * The NSIS installer needs two numbers that only exist at packaging time:
 *  - the exact byte size of win-resources.tar, so the installer can detect a
 *    silently truncated Nsis7z staging tree before committing anything
 *    (field case 2026-08-25: a full temp drive truncated the tar mid-file
 *    while Nsis7z::Extract reported nothing);
 *  - the total unpacked payload size in MB, so the installer can preflight
 *    free space on the staging drive and relocate staging to the install
 *    drive when the temp drive cannot hold the extracted tree.
 *
 * MB values are used for the space math because NSIS integers are 32-bit
 * signed and the unpacked tree exceeds 2 GB in bytes. The exact tar byte
 * size stays a string compared verbatim (System::Call reads the on-disk
 * size as a 64-bit decimal string).
 */
function writeWindowsPayloadSizeFragment(context) {
  const toMb = (bytes) => Math.ceil(bytes / (1024 * 1024));
  const buildTarDir = path.join(__dirname, '..', 'build-tar');
  const tarPath = path.join(buildTarDir, 'win-resources.tar');
  if (!existsSync(tarPath)) {
    throw new Error(
      `[electron-builder-hooks] ${tarPath} is missing in afterPack; beforePack should have packed it. `
      + 'The NSIS installer cannot be built without its payload size metadata.',
    );
  }
  const tarBytes = statSync(tarPath).size;

  // The copy electron-builder placed into the app directory (via
  // win.extraResources) is what actually ships inside the 7z payload. A size
  // mismatch here means the build machine itself truncated the copy — fail
  // the build instead of baking the wrong "expected" size into the installer.
  const packagedTarPath = path.join(context.appOutDir, 'resources', 'win-resources.tar');
  if (!existsSync(packagedTarPath)) {
    throw new Error(
      `[electron-builder-hooks] ${packagedTarPath} is missing from the packed app; `
      + 'win.extraResources should have copied build-tar/win-resources.tar there.',
    );
  }
  const packagedTarBytes = statSync(packagedTarPath).size;
  if (packagedTarBytes !== tarBytes) {
    throw new Error(
      `[electron-builder-hooks] win-resources.tar size mismatch: build-tar copy is ${tarBytes} bytes `
      + `but the packed app copy is ${packagedTarBytes} bytes. The build machine likely ran out of disk `
      + 'space while copying extraResources.',
    );
  }

  const unpackedBytes = directoryTotalFileBytes(context.appOutDir);
  if (tarBytes <= 0 || unpackedBytes < tarBytes) {
    throw new Error(
      `[electron-builder-hooks] Implausible payload sizes (tar=${tarBytes} bytes, unpacked=${unpackedBytes} bytes); `
      + 'the app directory must contain at least the tar it ships.',
    );
  }

  const fragmentPath = path.join(buildTarDir, 'win-installer-payload-size.nsh');
  const fragment = [
    '; Generated by scripts/electron-builder-hooks.cjs (afterPack). Do not edit or commit.',
    '; Consumed by scripts/nsis-installer.nsh for staging preflight and payload validation.',
    `!define LOBSTER_WIN_RESOURCES_TAR_BYTES "${tarBytes}"`,
    `!define LOBSTER_WIN_RESOURCES_TAR_MB "${toMb(tarBytes)}"`,
    `!define LOBSTER_PAYLOAD_UNPACKED_MB "${toMb(unpackedBytes)}"`,
    '',
  ].join('\r\n');
  writeFileSync(fragmentPath, fragment);
  console.log(
    '[electron-builder-hooks] Wrote NSIS payload size fragment: '
    + `tar=${tarBytes} bytes (${toMb(tarBytes)} MB), unpacked=${toMb(unpackedBytes)} MB -> ${fragmentPath}`,
  );
}

// ── macOS dmg 构建预检 ─────────────────────────────────────────────────────
//
// 背景：arm Mac 打 x64 包时 `hdiutil create` 会以 exit 1、零输出连挂 6 次，
// electron-builder 只报 ERR_ELECTRON_BUILDER_CANNOT_EXECUTE 并吞掉 hdiutil 的
// 原始 stderr，事后无从定位（2026-09-14/16 两次实锤；09-15 同机成功 = 环境性、
// 间歇性）。在 beforePack 最前做三件事，能清的提前清、能暴露的提前暴露：
//   1. 卸掉上次失败构建残留在 /Volumes 上的产品卷（残留卷让 attach 挂出
//      "NextWork 1" 之类的副本，是 hdiutil 反复失败的头号原因）；
//   2. 检查输出盘剩余空间（dmg 需要约 2× app 体积的临时空间，不足同样静默失败）；
//   3. 用与 dmg-builder 相同的参数做一次 1MB 冒烟 dmg（create/attach/detach），
//      失败时把 hdiutil 的原始输出打到构建日志——快速失败并留下唯一真实证据，
//      而不是等几分钟跑到最后一步再吞掉报错。
// 冒烟失败直接 throw：此时 .app 尚未打包，早失败省时间；zip 保底产物同样依赖
// hdiutil 之外的路（zip 不走 hdiutil），不受影响。

function detachStaleProductVolumes() {
  let volumes;
  try {
    volumes = readdirSync('/Volumes');
  } catch {
    return;
  }
  const stale = volumes.filter(name => /^(NextWork|NextClaw|LobsterAI)/.test(name));
  for (const name of stale) {
    const volPath = path.join('/Volumes', name);
    console.log(`[electron-builder-hooks] Detaching stale dmg volume: ${volPath}`);
    let result = spawnSync('hdiutil', ['detach', volPath], { encoding: 'utf-8' });
    if (result.status !== 0) {
      result = spawnSync('hdiutil', ['detach', '-force', volPath], { encoding: 'utf-8' });
    }
    if (result.status !== 0) {
      console.warn(
        `[electron-builder-hooks] ⚠️ 无法卸载 ${volPath}（${String(result.stderr || '').trim() || '无输出'}）`
        + ' — 残留卷可能导致本次 dmg 构建继续失败，建议手动处理后重试',
      );
    }
  }
}

function ensureDiskSpaceForDmg() {
  if (typeof statfsSync !== 'function') return;
  let freeGB = null;
  try {
    const projectRoot = path.join(__dirname, '..');
    const releaseDir = path.join(projectRoot, 'release');
    const st = statfsSync(existsSync(releaseDir) ? releaseDir : projectRoot);
    freeGB = (Number(st.bavail) * Number(st.bsize)) / 1024 ** 3;
  } catch {
    return; // statfs 不可用或路径不存在，跳过
  }
  // 峰值需求 ≈ app 体积的 UDRW 临时镜像 + 最终 dmg（app ~1.2GB 时 ≈ 2GB）。
  // 低于 2GB 时 hdiutil create 必挂且报错被 -quiet 吞掉（2026-09-16 实锤：
  // 剩 0.6GB 时静默 exit 1 连挂 6 次）——直接中断，别浪费十几分钟跑到最后一步。
  if (freeGB < 2) {
    throw new Error(
      `[electron-builder-hooks] 输出盘剩余空间仅 ${freeGB.toFixed(1)}GB —`
      + ' dmg 构建需要约 2× app 体积的临时空间（UDRW 临时镜像 + 最终 dmg ≈ 2GB），'
      + '不足时 hdiutil 会以 exit 1 零输出静默失败。'
      + '请先清理磁盘（release/ 下的历史 dmg/blockmap 通常就有 2GB+）再重新打包。',
    );
  }
  if (freeGB < 6) {
    console.warn(
      `[electron-builder-hooks] ⚠️ 输出盘剩余空间仅 ${freeGB.toFixed(1)}GB，接近 dmg 构建临时空间下限（≈2GB），建议清理`,
    );
  } else {
    console.log(`[electron-builder-hooks] 输出盘剩余 ${freeGB.toFixed(0)}GB，满足 dmg 构建临时空间`);
  }
}

function runHdiutilSmokeTest() {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'eb-dmg-preflight-'));
  try {
    // 与 dmg-builder createStageDmg 同参数：-srcfolder + -fs APFS + -format UDRW。
    // 不能用 -size 裸建空盘——新 macOS 的 hdiutil 要求 -format 必须搭配
    // -srcfolder/-srcdevice，否则 create 直接拒绝（首轮预检在这上面误报过一次）。
    const srcDir = path.join(tmpDir, 'src');
    mkdirSync(srcDir, { recursive: true });
    writeFileSync(path.join(srcDir, 'preflight.txt'), 'dmg-preflight');
    const dmgPath = path.join(tmpDir, 'preflight.dmg');
    const volName = 'eb-preflight';
    const run = (args) => {
      const r = spawnSync('hdiutil', args, { encoding: 'utf-8', timeout: 30_000 });
      return { ok: r.status === 0, output: `${r.stdout || ''}${r.stderr || ''}`.trim() };
    };
    const create = run([
      'create', '-srcfolder', srcDir, '-volname', volName,
      '-anyowners', '-nospotlight', '-fs', 'APFS', '-format', 'UDRW', dmgPath,
    ]);
    if (!create.ok) {
      throw new Error(
        '[electron-builder-hooks] hdiutil 冒烟测试失败 — hdiutil 在这台机器上造不出 dmg，'
        + '正式构建的 dmg 步骤必然失败（electron-builder 会吞掉原始报错，这里是唯一能看到真实原因的地方）：\n'
        + `  hdiutil create 输出：${create.output || '(空 — 无输出的 exit 1 通常是 diskimages 后台服务卡死或磁盘满，重启/清空间后重试)'}\n`
        + '  注意：.app 签名公证不受此影响。',
      );
    }
    const attach = run(['attach', '-noverify', '-noautoopen', dmgPath]);
    if (attach.ok) {
      const deviceMatch = /^(\/dev\/\w+)/m.exec(attach.output);
      if (deviceMatch) {
        run(['detach', '-force', deviceMatch[1]]);
      }
    }
    console.log('[electron-builder-hooks] ✓ hdiutil 冒烟测试通过（create/attach/detach）');
  } finally {
    try {
      rmSync(tmpDir, { recursive: true, force: true });
    } catch { /* 临时目录清理失败不影响构建 */ }
  }
}

function preflightDmgBuild() {
  detachStaleProductVolumes();
  ensureDiskSpaceForDmg();
  runHdiutilSmokeTest();
}

async function beforePack(context) {
  // dmg 预检放最前：hdiutil 冒烟不过时 .app 还没开始打，几分钟的构建时间直接省下。
  if (isMacTarget(context)) {
    preflightDmgBuild();
  }
  ensureBundledOpenClawRuntime(context);
  // Install skill dependencies first (for all platforms)
  installSkillDependencies();

  if (isWindowsTarget(context)) {
    // Pack all large resource directories into a single tar for faster NSIS
    // installation.  NSIS extracts thousands of small files very slowly on NTFS;
    // a single tar archive is extracted by 7z almost instantly, and we unpack
    // it in the NSIS customInstall macro using Electron's Node runtime.
    const buildTarDir = path.join(__dirname, '..', 'build-tar');
    mkdirSync(buildTarDir, { recursive: true });

    const outputTar = path.join(buildTarDir, 'win-resources.tar');
    const sources = [
      {
        label: 'OpenClaw runtime',
        dir: path.join(__dirname, '..', 'vendor', 'openclaw-runtime', 'current'),
        prefix: 'cfmind',
      },
      {
        label: 'SKILLs',
        dir: path.join(__dirname, '..', 'SKILLs'),
        prefix: 'SKILLs',
      },
      {
        label: 'Python runtime',
        dir: path.join(__dirname, '..', 'resources', 'python-win'),
        prefix: 'python-win',
      },
    ];

    console.log(`[electron-builder-hooks] Packing combined Windows tar: ${outputTar}`);
    const t0 = Date.now();

    // Remove old tar if exists
    if (existsSync(outputTar)) rmSync(outputTar);

    const { totalFiles, skipped } = packMultipleSources(sources, outputTar);
    const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
    const sizeMB = (statSync(outputTar).size / (1024 * 1024)).toFixed(1);
    console.log(
      `[electron-builder-hooks] Combined tar packed in ${elapsed}s: `
      + `${totalFiles} files, ${skipped} skipped, ${sizeMB} MB`
    );
  }

  if (!isWindowsTarget(context)) {
    return;
  }

  console.log('[electron-builder-hooks] Windows target detected, ensuring PortableGit is prepared...');
  await ensurePortableGit({ required: true });

  console.log('[electron-builder-hooks] Windows target detected, ensuring portable Python runtime is prepared...');
  await ensurePortablePythonRuntime({ required: true });
  const runtimeRoot = path.join(__dirname, '..', 'resources', 'python-win');
  const runtimeHealth = checkRuntimeHealth(runtimeRoot, { requirePip: true });
  if (!runtimeHealth.ok) {
    throw new Error(
      'Portable Python runtime health check failed before pack. Missing files: '
      + runtimeHealth.missing.join(', ')
    );
  }

}

async function afterPack(context) {
  if (isWindowsTarget(context)) {
    const packagedPortableGitRoot = path.join(context.appOutDir, 'resources', 'mingit');
    const packagedBash = findPackagedBash(context.appOutDir);
    if (!packagedBash) {
      throw new Error(
        '[electron-builder-hooks] Windows package is missing PortableGit bash.exe. '
        + `Expected ${path.join(packagedPortableGitRoot, 'bin', 'bash.exe')} `
        + `or ${path.join(packagedPortableGitRoot, 'usr', 'bin', 'bash.exe')}.`
      );
    }
    verifyPackagedPortableGitRuntimeDirs(context.appOutDir);
    const packagedPortableGitHealth = checkPortableGitHealth(packagedPortableGitRoot, {
      execute: process.platform === 'win32',
    });
    if (!packagedPortableGitHealth.ok) {
      throw new Error(
        '[electron-builder-hooks] Packaged PortableGit health check failed. '
        + packagedPortableGitHealth.reason
      );
    }
    console.log(`[electron-builder-hooks] Verified packaged PortableGit health: ${packagedBash}`);

    // afterPack runs after extraResources are in place and before the NSIS
    // targets archive appOutDir, so the sizes measured here are exactly what
    // the installer will stage at install time.
    if (process.env.NEXTWORK_MANUAL_WIN_SIGN === '1') {
      const appInfo = context.packager.appInfo;
      editWindowsExecutableResources(path.join(context.appOutDir, `${appInfo.productFilename}.exe`), {
        productName: appInfo.productName,
        version: appInfo.version,
        companyName: appInfo.companyName || appInfo.productName,
        copyright: appInfo.copyright,
        iconPath: path.join(__dirname, '..', 'build', 'icons', 'win', 'icon.ico'),
      });
    }
    writeWindowsPayloadSizeFragment(context);
  }

  if (isMacTarget(context)) {
    const appName = context.packager.appInfo.productFilename;
    const appPath = path.join(context.appOutDir, `${appName}.app`);

    if (existsSync(appPath)) {
      // Remove all .bin directories (symlinks) before signing to prevent codesign failures
      removeAllBinDirsInCfmind(appPath);
      applyMacIconFix(appPath);
    } else {
      console.warn(`[electron-builder-hooks] App not found at ${appPath}, skipping icon fix`);
    }
  }

  // The manual Windows signing flow edits the exe above before signing.
  // Other Windows builds continue using electron-builder's resource editor
  // and scripts/win-sign.cjs for signing.
}

module.exports = {
  beforePack,
  afterPack,
};
