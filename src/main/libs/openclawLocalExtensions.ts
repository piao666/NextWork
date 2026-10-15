import { app } from 'electron';
import fs from 'fs';
import path from 'path';

import { cpRecursiveSync } from '../fsCompat';
import { removeDirTreeSafely, removeDirTreeSafelyAsync } from './removeDirTreeSafely';

const LOCAL_EXTENSIONS_DIR = 'openclaw-extensions';
const THIRD_PARTY_EXTENSIONS_DIR = 'third-party-extensions';
const BUNDLED_EXTENSIONS_DIR = 'extensions';
const PREINSTALLED_PLUGIN_CACHE_DIR = 'vendor/openclaw-plugins';
const BUNDLED_THIRD_PARTY_SYNC_MARKER_FILE = '.nextwork-bundled-extensions.json';
const SDK_EXTERNALS = [
  'openclaw/plugin-sdk',
  'openclaw/plugin-sdk/*',
  'clawdbot/plugin-sdk',
  'clawdbot/plugin-sdk/*',
];
const LEGACY_EXTENSION_ID_ALIASES: Record<string, string[]> = {
  'clawemail-email': ['email'],
  'dingtalk-connector': ['dingtalk'],
  'openclaw-lark': ['feishu-openclaw-plugin'],
  'openclaw-nim-channel': ['openclaw-nim', 'nimsuite-openclaw-nim-channel', 'nim'],
};
export type OpenClawExtensionManifest = {
  directoryId: string;
  pluginId: string;
  directory: string;
  manifestPath: string;
  source: 'bundled' | 'local';
};

type OpenClawPackageJson = {
  openclaw?: {
    extensions?: unknown;
    runtimeExtensions?: unknown;
    setupEntry?: unknown;
    runtimeSetupEntry?: unknown;
    [key: string]: unknown;
  };
  [key: string]: unknown;
};

const readExtensionManifest = (
  baseDir: string,
  directoryId: string,
  source: OpenClawExtensionManifest['source'],
): OpenClawExtensionManifest | null => {
  const directory = path.join(baseDir, directoryId);
  const manifestPath = path.join(directory, 'openclaw.plugin.json');
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { id?: unknown };
    const pluginId = typeof manifest.id === 'string' ? manifest.id.trim() : '';
    if (!pluginId) {
      return null;
    }
    return {
      directoryId,
      pluginId,
      directory,
      manifestPath,
      source,
    };
  } catch {
    return null;
  }
};

const listExtensionManifests = (
  extensionsDir: string | null,
  source: OpenClawExtensionManifest['source'],
): OpenClawExtensionManifest[] => {
  if (!extensionsDir) {
    return [];
  }

  try {
    return fs.readdirSync(extensionsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => readExtensionManifest(extensionsDir, entry.name, source))
      .filter((entry): entry is OpenClawExtensionManifest => entry !== null);
  } catch {
    return [];
  }
};

const findExistingDir = (candidates: string[]): string | null => {
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isDirectory()) {
        try {
          const resolved = fs.realpathSync(candidate);
          // Reject namespaced results (see resolveRuntimeMetadata hardening,
          // 2026-09-16): a \\?\-prefixed path breaks every later plain fs call
          // in this tree on Windows.
          if (process.platform === 'win32' && /^\\\\\?\\|^\\\?\?\\/.test(resolved)) {
            return candidate;
          }
          return resolved;
        } catch {
          return candidate;
        }
      }
    } catch {
      // Ignore missing candidates.
    }
  }

  return null;
};

const samePath = (a: string, b: string): boolean => {
  try {
    const ra = fs.realpathSync(a);
    const rb = fs.realpathSync(b);
    // Namespaced results can't be compared meaningfully (2026-09-16): fall
    // through to the plain resolve() comparison instead of trusting them.
    const namespaced = /^\\\\\?\\|^\\\?\?\\/;
    if (process.platform === 'win32' && (namespaced.test(ra) || namespaced.test(rb))) {
      return path.resolve(a) === path.resolve(b);
    }
    return ra === rb;
  } catch {
    return path.resolve(a) === path.resolve(b);
  }
};

const copyExtensionDirCleanly = (sourceDir: string, targetDir: string): void => {
  if (samePath(sourceDir, targetDir)) {
    return;
  }
  removeDirTreeSafely(targetDir);
  cpRecursiveSync(sourceDir, targetDir, { force: true });
};

/**
 * True when `targetDir` already mirrors `sourceDir` (every source file exists in
 * target with an equal-or-newer mtime) AND the target is a directory. This lets
 * the startup local-extension sync skip the rm+full-copy on every launch,
 * because the source is the developer's own workspace (copyFileSync stamps the
 * target fresh, so a subsequent edit to the source makes it newer again).
 *
 * Deliberately NOT applied to bundled sources: those are build artifacts whose
 * mtimes reflect the build machine, which can be older than a target copied on
 * the user's machine — mtime comparison would wrongly skip an upgrade sync.
 */
const localExtensionDirUpToDate = (sourceDir: string, targetDir: string): boolean => {
  let targetStat: fs.Stats;
  try {
    targetStat = fs.statSync(targetDir);
  } catch {
    return false;
  }
  if (!targetStat.isDirectory()) {
    return false;
  }
  for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
    const sourcePath = path.join(sourceDir, entry.name);
    const targetPath = path.join(targetDir, entry.name);
    let sourceStat: fs.Stats;
    try {
      sourceStat = fs.lstatSync(sourcePath);
    } catch {
      return false;
    }
    if (entry.isDirectory()) {
      if (!localExtensionDirUpToDate(sourcePath, targetPath)) {
        return false;
      }
    } else if (entry.isFile()) {
      let targetFileStat: fs.Stats;
      try {
        targetFileStat = fs.lstatSync(targetPath);
      } catch {
        return false;
      }
      if (sourceStat.mtimeMs > targetFileStat.mtimeMs) {
        return false;
      }
    }
  }
  return true;
};

const getBundledThirdPartySyncFingerprint = (sourceDir: string): string => {
  const runtimeRoot = path.dirname(sourceDir);
  const buildInfoPath = path.join(runtimeRoot, 'runtime-build-info.json');
  let runtimeBuildInfo = '';

  try {
    runtimeBuildInfo = fs.readFileSync(buildInfoPath, 'utf8');
  } catch {
    runtimeBuildInfo = String(fs.statSync(sourceDir).mtimeMs);
  }

  return JSON.stringify({
    appVersion: app.getVersion(),
    runtimeBuildInfo,
  });
};

const hasCurrentBundledThirdPartySync = (targetDir: string, fingerprint: string): boolean => {
  try {
    return fs.readFileSync(path.join(targetDir, BUNDLED_THIRD_PARTY_SYNC_MARKER_FILE), 'utf8') === fingerprint;
  } catch {
    return false;
  }
};

const findRepoNodeModulesDir = (): string | null => findExistingDir([
  path.join(app.getAppPath(), 'node_modules'),
  path.join(process.cwd(), 'node_modules'),
]);

const pickFirstExistingRelativePath = (
  pluginDir: string,
  candidates: Array<string | null | undefined>,
): string | null => {
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim() && fs.existsSync(path.join(pluginDir, candidate))) {
      return candidate;
    }
  }
  return null;
};

const rewritePackageJson = (
  pkgPath: string,
  transform: (pkg: Record<string, any>) => boolean,
): boolean => {
  let pkg: Record<string, any>;
  try {
    pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as Record<string, any>;
  } catch {
    return false;
  }

  if (!transform(pkg)) {
    return false;
  }

  try {
    fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
};

const readPluginPackageJson = (pluginDir: string): OpenClawPackageJson | null => {
  const pkgPath = path.join(pluginDir, 'package.json');
  try {
    return JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as OpenClawPackageJson;
  } catch {
    return null;
  }
};

const normalizeOpenClawEntryList = (value: unknown): string[] => (
  Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
    : []
);

const isRunnablePluginEntry = (pluginDir: string, entryRel: string | null | undefined): boolean => {
  if (typeof entryRel !== 'string' || !entryRel.trim()) {
    return false;
  }
  if (/\.tsx?$/i.test(entryRel)) {
    return false;
  }
  return fs.existsSync(path.join(pluginDir, entryRel));
};

const hasRunnablePluginEntrypoint = (pluginDir: string): boolean => {
  const pkg = readPluginPackageJson(pluginDir);
  if (!pkg) {
    return fs.existsSync(path.join(pluginDir, 'openclaw.plugin.json'));
  }

  const openclawConfig = pkg.openclaw;
  if (!openclawConfig || typeof openclawConfig !== 'object') {
    return false;
  }

  const runtimeExtensions = normalizeOpenClawEntryList(openclawConfig.runtimeExtensions);
  if (runtimeExtensions.some((entry) => isRunnablePluginEntry(pluginDir, entry))) {
    return true;
  }

  const extensions = normalizeOpenClawEntryList(openclawConfig.extensions);
  if (extensions.some((entry) => isRunnablePluginEntry(pluginDir, entry))) {
    return true;
  }

  return isRunnablePluginEntry(
    pluginDir,
    typeof openclawConfig.runtimeSetupEntry === 'string' ? openclawConfig.runtimeSetupEntry : null,
  );
};

const compilePackagedThirdPartyEntrypoint = (
  pluginDir: string,
  entryRel: string,
): string | null => {
  const repoNodeModulesDir = findRepoNodeModulesDir();
  if (!repoNodeModulesDir) {
    return null;
  }

  if (!fs.existsSync(path.resolve(pluginDir, entryRel))) {
    return null;
  }

  try {
    const esbuild = require('esbuild') as typeof import('esbuild');
    const normalizedEntryRel = entryRel.startsWith('.') ? entryRel : `./${entryRel}`;
    const outRel = entryRel.replace(/\.tsx?$/, '.js');
    const outAbs = path.resolve(pluginDir, outRel);
    const localNodeModulesDir = path.join(pluginDir, 'node_modules');
    esbuild.buildSync({
      absWorkingDir: pluginDir,
      nodePaths: [
        ...(fs.existsSync(localNodeModulesDir) ? [localNodeModulesDir] : []),
        repoNodeModulesDir,
      ],
      entryPoints: [normalizedEntryRel],
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'es2023',
      outfile: outAbs,
      external: SDK_EXTERNALS,
      logLevel: 'silent',
    });
    return outRel;
  } catch {
    return null;
  }
};

const promoteRuntimePluginEntrypoints = (pluginDir: string): boolean => {
  const pkgPath = path.join(pluginDir, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    return false;
  }

  return rewritePackageJson(pkgPath, (pkg) => {
    const openclawConfig = pkg.openclaw;
    if (!openclawConfig || typeof openclawConfig !== 'object') {
      return false;
    }

    let changed = false;
    const runtimeExtensions = Array.isArray(openclawConfig.runtimeExtensions)
      ? openclawConfig.runtimeExtensions.filter((entry: unknown): entry is string => typeof entry === 'string' && entry.trim().length > 0)
      : [];
    const currentExtensions = Array.isArray(openclawConfig.extensions)
      ? openclawConfig.extensions.filter((entry: unknown): entry is string => typeof entry === 'string' && entry.trim().length > 0)
      : [];
    const runtimePrimaryExtension = pickFirstExistingRelativePath(pluginDir, [
      ...runtimeExtensions,
      './dist/index.js',
      './dist/index.mjs',
      './index.js',
      './index.mjs',
    ]);
    const currentPrimaryExtension = currentExtensions[0] ?? null;
    const hasTsSource = typeof currentPrimaryExtension === 'string'
      && /\.tsx?$/.test(currentPrimaryExtension)
      && fs.existsSync(path.resolve(pluginDir, currentPrimaryExtension));

    if (hasTsSource) {
      // Authoritative .ts source is present on disk (dev-synced local extension).
      // Always rebuild from it so a stale compiled artifact (renamed tools,
      // updated schemas) can never outlive the source it was built from.
      const compiledRel = compilePackagedThirdPartyEntrypoint(pluginDir, currentPrimaryExtension);
      if (compiledRel) {
        openclawConfig.extensions = [compiledRel];
        changed = true;
      }
    } else if (
      runtimePrimaryExtension
      && currentExtensions.some((entry: string) => /\.tsx?$/.test(entry))
    ) {
      openclawConfig.extensions = runtimeExtensions.length > 0 ? runtimeExtensions : [runtimePrimaryExtension];
      changed = true;
    }

    const runtimeSetupEntry = pickFirstExistingRelativePath(pluginDir, [
      typeof openclawConfig.runtimeSetupEntry === 'string' ? openclawConfig.runtimeSetupEntry : null,
      './dist/setup-entry.js',
      './setup-entry.js',
    ]);
    if (
      runtimeSetupEntry
      && (typeof openclawConfig.setupEntry !== 'string' || /\.tsx?$/.test(openclawConfig.setupEntry))
    ) {
      openclawConfig.setupEntry = runtimeSetupEntry;
      changed = true;
    }

    return changed;
  });
};

const precompileThirdPartyExtensionDir = (pluginDir: string): void => {
  const pkgPath = path.join(pluginDir, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    return;
  }

  const nodeModulesDir = findRepoNodeModulesDir();
  if (!nodeModulesDir) {
    return;
  }

  let pkg: {
    openclaw?: {
      extensions?: string[];
      [key: string]: unknown;
    };
    [key: string]: unknown;
  };
  try {
    pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as typeof pkg;
  } catch {
    return;
  }

  const declaredEntry = Array.isArray(pkg.openclaw?.extensions) ? pkg.openclaw?.extensions[0] : null;
  // Prefer an on-disk .ts source whenever one exists: a compiled entry may be
  // stale (renamed tools, updated schemas) even when package.json still points
  // at the old ./index.js.
  const entry = (
    typeof declaredEntry === 'string'
    && /\.tsx?$/.test(declaredEntry)
    && fs.existsSync(path.resolve(pluginDir, declaredEntry))
  )
    ? declaredEntry
    : fs.existsSync(path.resolve(pluginDir, 'index.ts'))
      ? './index.ts'
      : null;
  if (typeof entry !== 'string') {
    return;
  }

  const outRel = entry.replace(/\.tsx?$/, '.js');
  const outAbs = path.resolve(pluginDir, outRel);
  // Incremental: skip esbuild entirely when the compiled output already exists
  // and is at least as fresh as the .ts source. The startup path calls this per
  // plugin per launch; without this guard every launch re-runs a synchronous
  // esbuild buildSync, which freezes the main process and makes the UI report
  // "(Not Responding)" on low-end machines even when nothing changed.
  if (fs.existsSync(outAbs) && fs.statSync(outAbs).mtimeMs >= fs.statSync(path.resolve(pluginDir, entry)).mtimeMs) {
    return;
  }

  try {
    const esbuild = require('esbuild') as typeof import('esbuild');
    const normalizedEntryRel = entry.startsWith('.') ? entry : `./${entry}`;
    esbuild.buildSync({
      absWorkingDir: pluginDir,
      nodePaths: [nodeModulesDir],
      entryPoints: [normalizedEntryRel],
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'es2023',
      outfile: outAbs,
      external: SDK_EXTERNALS,
      logLevel: 'silent',
    });
    pkg.openclaw = {
      ...(pkg.openclaw ?? {}),
      extensions: [outRel],
    };
    fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
  } catch (error) {
    console.warn('[OpenClaw] failed to precompile local extension for third-party dir:', pluginDir, error);
  }
};

const findRuntimeRootDir = (): string | null => {
  const candidates = app.isPackaged
    ? [path.join(process.resourcesPath, 'cfmind')]
    : [
        path.join(app.getAppPath(), 'vendor', 'openclaw-runtime', 'current'),
        path.join(process.cwd(), 'vendor', 'openclaw-runtime', 'current'),
      ];
  return findExistingDir(candidates);
};

export const findLocalExtensionsSourceDir = (): string | null => {
  if (app.isPackaged) {
    return null;
  }

  const candidates = [
    path.join(app.getAppPath(), LOCAL_EXTENSIONS_DIR),
    path.join(process.cwd(), LOCAL_EXTENSIONS_DIR),
  ];

  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isDirectory()) {
        return candidate;
      }
    } catch {
      // Ignore missing candidates.
    }
  }

  return null;
};

export const findBundledExtensionsDir = (): string | null => {
  const runtimeRoot = findRuntimeRootDir();
  return runtimeRoot ? findExistingDir([path.join(runtimeRoot, BUNDLED_EXTENSIONS_DIR)]) : null;
};

export const findBundledThirdPartyExtensionsDir = (): string | null => {
  const runtimeRoot = findRuntimeRootDir();
  return runtimeRoot ? findExistingDir([path.join(runtimeRoot, THIRD_PARTY_EXTENSIONS_DIR)]) : null;
};

export const findPreinstalledPluginCacheDir = (): string | null => {
  if (app.isPackaged) {
    return null;
  }

  return findExistingDir([
    path.join(app.getAppPath(), PREINSTALLED_PLUGIN_CACHE_DIR),
    path.join(process.cwd(), PREINSTALLED_PLUGIN_CACHE_DIR),
  ]);
};

/**
 * Directory of OpenClaw's own runtime-bundled extensions (dist/extensions/…),
 * as opposed to the third-party dir above which holds LobsterAI-synced local
 * plugins. Bundled extensions surviving prune-openclaw-runtime.cjs live here.
 */
export const findRuntimeBundledExtensionsDir = (): string | null => {
  const runtimeRoot = findRuntimeRootDir();
  return runtimeRoot ? findExistingDir([path.join(runtimeRoot, 'dist', 'extensions')]) : null;
};

export const hasRuntimeBundledOpenClawExtension = (extensionId: string): boolean => {
  const dir = findRuntimeBundledExtensionsDir();
  if (!dir) {
    return false;
  }
  return fs.existsSync(path.join(dir, extensionId, 'openclaw.plugin.json'));
};

/**
 * Whether the engine runtime actually loads an extension — checks ONLY the
 * runtime's own plugin dirs (dist/extensions + third-party-extensions), NOT the
 * dev-local source dir. Dev mode's openclaw-extensions/ mirrors plugins into the
 * runtime, so a plugin existing there does NOT mean the runtime ships it (e.g.
 * 8.1 runtime dropped lobsterai-model-compat: kimi-k3 is natively supported).
 * Gate config decisions (compat api writes, plugin availability) on this.
 */
export const hasRuntimeOpenClawExtension = (extensionId: string): boolean => {
  if (hasRuntimeBundledOpenClawExtension(extensionId)) {
    return true;
  }
  const dir = findBundledExtensionsDir();
  if (!dir) {
    return false;
  }
  return fs.existsSync(path.join(dir, extensionId, 'openclaw.plugin.json'));
};

export const syncLocalOpenClawExtensionsIntoRuntime = (
  runtimeRoot: string,
): { sourceDir: string | null; copied: string[] } => {
  const sourceDir = findLocalExtensionsSourceDir();
  if (!sourceDir) {
    return { sourceDir: null, copied: [] };
  }

  const targetExtensionsDir = path.join(runtimeRoot, THIRD_PARTY_EXTENSIONS_DIR);
  try {
    if (!fs.statSync(targetExtensionsDir).isDirectory()) {
      return { sourceDir, copied: [] };
    }
  } catch {
    return { sourceDir, copied: [] };
  }

  const copied: string[] = [];
  // 2026-09-16 incident: one poisoned extension copy (namespaced link target
  // propagated by cpRecursiveSync) threw ERROR_INVALID_NAME here — and because
  // this loop had no try/catch (unlike its sibling
  // syncLocalOpenClawExtensionsIntoThirdPartyDir), the error killed
  // ensureReady → startGateway on EVERY subsequent launch: the engine could
  // never boot again until manual repair. One bad plugin must never gate the
  // whole runtime sync.
  console.log(`[OpenClaw] syncLocalOpenClawExtensionsIntoRuntime: runtimeRoot=${JSON.stringify(runtimeRoot)} sourceDir=${JSON.stringify(sourceDir)}`);
  for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    const sourceEntry = path.join(sourceDir, entry.name);
    const targetEntry = path.join(targetExtensionsDir, entry.name);
    if (localExtensionDirUpToDate(sourceEntry, targetEntry)) {
      // Nothing changed since the last launch — avoid rm+full-copy on startup.
      continue;
    }
    try {
      copyExtensionDirCleanly(
        sourceEntry,
        targetEntry,
      );
      copied.push(entry.name);
    } catch (err) {
      console.warn(`[OpenClaw] local extension sync failed for ${entry.name} (left as-is, engine start continues):`, err);
    }
  }

  return { sourceDir, copied };
};

export const syncLocalOpenClawExtensionsIntoThirdPartyDir = (): { sourceDir: string | null; targetDir: string | null; copied: string[] } => {
  const sourceDir = findLocalExtensionsSourceDir();
  const targetDir = findThirdPartyExtensionsDir();
  if (!sourceDir || !targetDir) {
    return { sourceDir, targetDir, copied: [] };
  }

  const copied: string[] = [];
  try {
    for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue;
      }
      const sourceEntry = path.join(sourceDir, entry.name);
      const targetEntry = path.join(targetDir, entry.name);
      if (localExtensionDirUpToDate(sourceEntry, targetEntry)) {
        // Nothing changed since the last launch — avoid rm+re-copy and the
        // synchronous esbuild precompile on the startup path.
        continue;
      }
      copyExtensionDirCleanly(
        sourceEntry,
        targetEntry,
      );
      precompileThirdPartyExtensionDir(targetEntry);
      copied.push(entry.name);
    }
  } catch {
    return { sourceDir, targetDir, copied: [] };
  }

  return { sourceDir, targetDir, copied };
};

/**
 * Heal missing `node_modules/openclaw` peer links in third-party-extensions.
 *
 * The engine's own plugin-peer-link (linkOpenClawPeerDependencies) only runs
 * during the plugin INSTALL flow. Runtime-tree rebuilds (patch re-apply /
 * payload re-bundle / tar restore) rewrite third-party-extensions wholesale,
 * which silently drops those junctions — market-installed plugins (e.g.
 * dingtalk-connector) then die on load with ERR_MODULE_NOT_FOUND for their
 * top-level `import "openclaw/plugin-sdk/..."` and the gateway gives up after
 * its restart budget (2026-09-15: 234 consecutive failures, connector channel
 * dead all day). Runs on every engine start; existsSync makes it ~free when
 * nothing changed. The junction points back at `runtimeRoot` itself, whose
 * package.json name is "openclaw" — same host root resolveOpenClawPackageRootSync
 * would pick from the plugin's perspective.
 *
 * 2026-09-23 复现补记：丢链接的不只是运行期重建——打包期的
 * scripts/openclaw-plugin-host-peer-leftovers.cjs（经 prune-openclaw-runtime /
 * ensure-openclaw-plugins / electron-builder-hooks 调用）会主动 rmSync 掉它，
 * 打包产物里本来就没有。所以"每次启动都跑"是必需而非优化；稳态靠 lstatSync 短路。
 *
 * 2026-09-23 为什么这一条不能挪到打包期（别再试图"优化"它）：macOS codesign
 * 拒绝 app bundle 内的 symlink，正因如此 electron-builder-hooks.cjs 才必须在
 * 签名前用 removeAllBinDirsInCfmind 删掉 .bin/。在 vendor 树里预置 peer link
 * 只有两种下场——链接被保留 → 签名失败；链接被解引用 → 每个插件各复制一份
 * 完整引擎，安装包爆炸。所以 peer link 只能在签名完成之后、由本函数在运行期
 * 建。同目录的 dist SDK 别名改写则没有这个问题（纯文本），那半已在打包期的
 * healBundledPluginSdkSubpaths 里预置，本文件的 healThirdPartyPluginSdkSubpaths
 * 只作为重建运行树的兜底。
 */
export const ensureThirdPartyPluginPeerLinks = (runtimeRoot: string): string[] => {
  const thirdPartyDir = path.join(runtimeRoot, THIRD_PARTY_EXTENSIONS_DIR);
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(thirdPartyDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const linked: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }
    const pluginDir = path.join(thirdPartyDir, entry.name);
    // Only touch directories that declare the openclaw plugin contract, so we
    // never disturb unrelated packages dropped next to the plugins.
    if (!fs.existsSync(path.join(pluginDir, 'openclaw.plugin.json'))) {
      continue;
    }
    const nodeModulesDir = path.join(pluginDir, 'node_modules');
    const linkPath = path.join(nodeModulesDir, 'openclaw');
    try {
      let linkStat: fs.Stats;
      try {
        linkStat = fs.lstatSync(linkPath);
      } catch {
        // No entry at all — the common case after a runtime-tree rebuild.
        linkStat = undefined as unknown as fs.Stats;
      }
      if (linkStat && !linkStat.isSymbolicLink()) {
        // Real directory or file (a packed copy, not a link) — leave it alone.
        continue;
      }
      if (linkStat) {
        try {
          if (fs.statSync(linkPath).isDirectory()) {
            // Live link (junction follows statSync) — already healthy.
            continue;
          }
        } catch {
          // statSync threw: dangling link — fall through to recreate.
        }
        fs.rmSync(linkPath, { force: true });
      }
      fs.mkdirSync(nodeModulesDir, { recursive: true });
      fs.symlinkSync(runtimeRoot, linkPath, 'junction');
      linked.push(entry.name);
    } catch (err) {
      // Startup must never die here — a broken plugin stays broken, warn only.
      // The usual cause on macOS is an unwritable install location: an .app
      // opened straight from the .dmg runs translocated off a read-only mount,
      // and /Applications can be read-only under MDM. Both leave the connector
      // dying on ERR_MODULE_NOT_FOUND, so log the path that failed instead of
      // only the errno.
      console.warn(
        `[OpenClaw] peer link heal failed for ${entry.name} (${linkPath}):`,
        err,
      );
    }
  }

  if (linked.length > 0) {
    console.log(`[OpenClaw] healed openclaw peer links for: ${linked.join(', ')}`);
  }
  return linked;
};

/**
 * Plugin-dist SDK subpaths that this runtime no longer exports, mapped to the
 * module that now provides the same symbols. Market-installed plugins are
 * compiled against whatever engine the marketplace built with — e.g.
 * dingtalk-connector's message-handler does a top-level
 * `await import("openclaw/plugin-sdk/channel-runtime")`, a barrel the
 * v2026.8.1 runtime never shipped (createReplyPrefixOptions /
 * createTypingCallbacks / logTypingFailure live in channel-message). The
 * channel monitor loads that file the moment the plugin starts, so the
 * subpath gap kills the channel even once the peer link exists.
 * Applied to the vendored runtime tree only (gitignored, rebuilt often) —
 * a re-install from the marketplace restores the original dist, and this
 * pass simply re-applies. Idempotent: no match, no write.
 *
 * 2026-09-23：打包期的 healBundledPluginSdkSubpaths（electron-builder-hooks.cjs
 * 的 beforePack → ensureBundledOpenClawRuntime）已在 vendor 树上做过同一处改写，
 * 所以正常产物到这里就是 "no match, no write"。本函数真正写盘的场合只剩运行树
 * 在打包之后又被重建（补丁重打 / 载荷重铺 / tar 还原）或插件被重新安装。
 *
 * 2026-09-23 全量核对：逐插件扫 dist 下的 js/mjs/cjs，只取其中真正会被解析的
 * import/require 说明符，对照引擎 package.json 的 323 条显式 exports，
 * 未导出项只有 channel-runtime 这一条（仅存在于 dingtalk-connector 的
 * message-handler）。所以这张表保持单条即可，别按 src/ 或 *.d.ts 里的
 * 残留字符串去扩表——那些不是运行时会解析的说明符。
 */
const PLUGIN_DIST_SDK_SUBPATH_ALIASES: Record<string, string> = {
  'openclaw/plugin-sdk/channel-runtime': 'openclaw/plugin-sdk/channel-message',
};

export const healThirdPartyPluginSdkSubpaths = (runtimeRoot: string): string[] => {
  const thirdPartyDir = path.join(runtimeRoot, THIRD_PARTY_EXTENSIONS_DIR);
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(thirdPartyDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const patchedFiles: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }
    const pluginDir = path.join(thirdPartyDir, entry.name);
    if (!fs.existsSync(path.join(pluginDir, 'openclaw.plugin.json'))) {
      continue;
    }
    const distDir = path.join(pluginDir, 'dist');
    let distEntries: fs.Dirent[];
    try {
      distEntries = fs.readdirSync(distDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const distEntry of distEntries) {
      if (!distEntry.isFile() || !/\.(?:js|mjs|cjs)$/.test(distEntry.name)) {
        continue;
      }
      const filePath = path.join(distDir, distEntry.name);
      let source: string;
      try {
        source = fs.readFileSync(filePath, 'utf8');
      } catch {
        continue;
      }
      let next = source;
      for (const [legacy, replacement] of Object.entries(PLUGIN_DIST_SDK_SUBPATH_ALIASES)) {
        // Match the subpath only inside quotes, so a plain comment mention
        // can never be rewritten.
        next = next.replaceAll(`"${legacy}"`, `"${replacement}"`).replaceAll(`'${legacy}'`, `'${replacement}'`);
      }
      if (next !== source) {
        try {
          fs.writeFileSync(filePath, next, 'utf8');
          patchedFiles.push(`${entry.name}/dist/${distEntry.name}`);
        } catch (err) {
          console.warn(`[OpenClaw] SDK subpath heal failed for ${entry.name}/dist/${distEntry.name}:`, err);
        }
      }
    }
  }

  if (patchedFiles.length > 0) {
    console.log(`[OpenClaw] healed plugin SDK subpaths in: ${patchedFiles.join(', ')}`);
  }
  return patchedFiles;
};

export const syncBundledThirdPartyOpenClawExtensionsIntoThirdPartyDir = async (): Promise<{ sourceDir: string | null; targetDir: string | null; copied: string[] }> => {
  const sourceDir = findBundledThirdPartyExtensionsDir();
  const targetDir = findThirdPartyExtensionsDir();
  if (!sourceDir || !targetDir) {
    return { sourceDir, targetDir, copied: [] };
  }

  if (samePath(sourceDir, targetDir)) {
    return { sourceDir, targetDir, copied: [] };
  }

  const fingerprint = getBundledThirdPartySyncFingerprint(sourceDir);
  if (hasCurrentBundledThirdPartySync(targetDir, fingerprint)) {
    return { sourceDir, targetDir, copied: [] };
  }

  const copied: string[] = [];
  try {
    for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue;
      }
      if (!fs.existsSync(path.join(sourceDir, entry.name, 'openclaw.plugin.json'))) {
        continue;
      }
      const sourcePluginDir = path.join(sourceDir, entry.name);
      const targetPluginDir = path.join(targetDir, entry.name);
      // Never fs.promises.rm(recursive) here: the target plugin dir carries a
      // `node_modules/openclaw` junction pointing back at the runtime root, so a
      // recursive rm deletes the engine instead of the plugin (see
      // removeDirTreeSafely for the 2026-09-26 incident).
      await removeDirTreeSafelyAsync(targetPluginDir);
      await fs.promises.cp(sourcePluginDir, targetPluginDir, { recursive: true, force: true });
      copied.push(entry.name);
    }
    await fs.promises.mkdir(targetDir, { recursive: true });
    await fs.promises.writeFile(path.join(targetDir, BUNDLED_THIRD_PARTY_SYNC_MARKER_FILE), fingerprint, 'utf8');
  } catch {
    return { sourceDir, targetDir, copied: [] };
  }

  return { sourceDir, targetDir, copied };
};

/** True for source entrypoints that need compiled JavaScript to be usable. */
const isTypeScriptPluginEntry = (entry: string): boolean =>
  ['.ts', '.mts', '.cts'].includes(path.extname(entry).toLowerCase());

/**
 * Built runtime candidates for a TypeScript package entry — mirrored from the
 * engine's `listBuiltRuntimeEntryCandidates`
 * (openclaw/src/plugins/package-entrypoints.ts). Kept in sync by hand: the
 * engine owns the contract, this copy only has to answer "is this entry
 * satisfiable in the target dir".
 */
const listBuiltRuntimeEntryCandidates = (entry: string): string[] => {
  if (!isTypeScriptPluginEntry(entry)) {
    return [];
  }
  const normalized = entry.replace(/\\/g, '/');
  const withoutExtension = normalized.replace(/\.[^.]+$/u, '');
  const normalizedRelative = normalized.replace(/^\.\//u, '');
  const distWithoutExtension = normalizedRelative.startsWith('src/')
    ? `./dist/${normalizedRelative.slice('src/'.length).replace(/\.[^.]+$/u, '')}`
    : `./dist/${withoutExtension.replace(/^\.\//u, '')}`;
  const withJavaScriptExtensions = (basePath: string) => [
    `${basePath}.js`,
    `${basePath}.mjs`,
    `${basePath}.cjs`,
  ];
  const candidates = [
    ...withJavaScriptExtensions(distWithoutExtension),
    ...withJavaScriptExtensions(withoutExtension),
  ];
  return [...new Set(candidates)].filter((candidate) => candidate !== normalized);
};

const readPluginManifestMetadata = (pluginDir: string): Record<string, unknown> | null => {
  try {
    const parsed = JSON.parse(
      fs.readFileSync(path.join(pluginDir, 'package.json'), 'utf8'),
    ) as { openclaw?: unknown } | null;
    const openclaw = parsed?.openclaw;
    return openclaw && typeof openclaw === 'object' && !Array.isArray(openclaw)
      ? (openclaw as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

const readManifestStringList = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : [];

const readManifestString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;

/** A source entry → the set of paths of which at least ONE must exist. */
const pluginEntryCandidateGroup = (entry: string): string[] => {
  const built = listBuiltRuntimeEntryCandidates(entry);
  return built.length > 0 ? built : [entry];
};

/**
 * Entry files the engine INSISTS on finding, as "at least one of these" groups.
 *
 * Mirrors `validatePackageExtensionEntriesForInstall`
 * (openclaw/src/plugins/package-entry-resolution.ts): `openclaw.runtimeExtensions[i]`
 * and `openclaw.runtimeSetupEntry` are `requireExisting: true`; without a runtime
 * pair the engine falls back to the source entry `openclaw.extensions[i]` /
 * `openclaw.setupEntry` and accepts it when the file itself exists (TypeScript
 * source instead needs one of its built candidates).
 *
 * One missing entry is enough for the engine to declare the WHOLE openclaw.json
 * invalid and refuse to start the gateway — which is why this list, not the
 * mere presence of `openclaw.plugin.json`, is the right completeness check.
 */
const listRequiredPluginEntryGroups = (pluginDir: string): string[][] => {
  const openclaw = readPluginManifestMetadata(pluginDir);
  if (!openclaw) {
    return [];
  }

  const extensions = readManifestStringList(openclaw.extensions);
  const runtimeExtensions = readManifestStringList(openclaw.runtimeExtensions);

  const groups: string[][] = [];
  extensions.forEach((entry, index) => {
    const runtimeEntry = runtimeExtensions[index];
    groups.push(runtimeEntry ? [runtimeEntry] : pluginEntryCandidateGroup(entry));
  });

  const setupEntry = readManifestString(openclaw.setupEntry);
  if (setupEntry) {
    const runtimeSetupEntry = readManifestString(openclaw.runtimeSetupEntry);
    groups.push(runtimeSetupEntry ? [runtimeSetupEntry] : pluginEntryCandidateGroup(setupEntry));
  }

  return groups;
};

/**
 * Which of the source plugin dir's engine-required files the target is missing.
 * Empty array = the target is good enough for the gateway to accept the config.
 */
const findMissingPluginFiles = (sourceEntry: string, targetEntry: string): string[] => {
  const missing: string[] = [];

  // Without the manifest the plugin is not even discovered — the pre-2026-10-15
  // failure mode, still covered.
  if (!fs.existsSync(path.join(targetEntry, 'openclaw.plugin.json'))) {
    missing.push('openclaw.plugin.json');
  }

  for (const group of listRequiredPluginEntryGroups(sourceEntry)) {
    if (!group.some((relative) => fs.existsSync(path.join(targetEntry, relative)))) {
      missing.push(group.join(' | '));
    }
  }

  return missing;
};

/**
 * Heal third-party plugin dirs left incomplete by an interrupted copy
 * (`copyExtensionDirCleanly` / `syncBundledThirdPartyOpenClawExtensionsIntoThirdPartyDir`
 * rm first and re-copy second; a killed process or a full disk cuts that pair
 * short, leaving a dir with SOME files but not all). The gateway then rejects
 * the whole config as invalid and startup dies BEFORE the background lazy sync
 * gets a chance to run — so recovery must live on the startup path itself.
 *
 * The completeness check is `findMissingPluginFiles`: it asks for every entry
 * the engine demands, not just for the manifest. 2026-10-15 现场驱动 —— 客户机
 * `third-party-extensions/openclaw-lark` 的 manifest 与 index.js 都在、唯独
 * `setup-entry.js` 丢了，引擎报 `plugins.entries.openclaw-lark: plugin
 * openclaw-lark: setup entry not found: setup-entry.js` 并拒绝启动。旧判据只看
 * `openclaw.plugin.json` 在不在，正好把这一整类「manifest 在、入口丢」的残骸
 * 全部跳过 —— 那次自愈因此没生效，只能人工 robocopy。
 *
 * Deliberately cheap in the common case: a `readFileSync` + an `existsSync` per
 * declared entry, per bundled plugin dir. A copy only fires for a dir that is
 * actually broken, and it never rm's — missing files are copied in, existing
 * ones preserved, so an interrupted heal cannot make things worse. Being a
 * little eager is safe for the same reason: a false positive just backfills
 * files that the bundled copy was supposed to own anyway.
 *
 * See docs/engine-diagnostics/2026-08-14-bundled-plugin-sync-lazy-fix.md §2.5.
 */
export const healBrokenThirdPartyExtensionDirs = (): string[] => {
  const sourceDir = findBundledThirdPartyExtensionsDir();
  const targetDir = findThirdPartyExtensionsDir();
  if (!sourceDir || !targetDir) {
    return [];
  }
  if (samePath(sourceDir, targetDir)) {
    return [];
  }

  // Critical manifests must come fresh from source even when partially written;
  // everything else is backfilled only if missing (no overwrite), so healing a
  // broken dir never rewrites e.g. a full node_modules tree on the startup path.
  const healOne = (
    sourceEntry: string,
    targetEntry: string,
    name: string,
    missing: string[],
  ): boolean => {
    try {
      for (const critical of ['openclaw.plugin.json', 'package.json']) {
        const s = path.join(sourceEntry, critical);
        const t = path.join(targetEntry, critical);
        if (fs.existsSync(s)) {
          fs.mkdirSync(path.dirname(t), { recursive: true });
          fs.copyFileSync(s, t);
        }
      }
      cpRecursiveSync(sourceEntry, targetEntry, { force: false });
      console.log(
        `[OpenClaw] healed incomplete third-party extension dir ${name} (was missing: ${missing.join(', ')})`,
      );
      return true;
    } catch (err) {
      console.warn(`[OpenClaw] failed to heal broken extension dir ${name}:`, err);
      return false;
    }
  };

  const healed: string[] = [];
  for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    const sourceEntry = path.join(sourceDir, entry.name);
    if (!fs.existsSync(path.join(sourceEntry, 'openclaw.plugin.json'))) {
      continue;
    }
    const targetEntry = path.join(targetDir, entry.name);
    const missing = findMissingPluginFiles(sourceEntry, targetEntry);
    if (missing.length > 0 && healOne(sourceEntry, targetEntry, entry.name, missing)) {
      healed.push(entry.name);
    }
  }
  return healed;
};

export const promoteRuntimePluginEntrypointsInDir = (extensionsDir: string | null): string[] => {
  if (!extensionsDir) {
    return [];
  }

  try {
    return fs.readdirSync(extensionsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .filter((entry) => promoteRuntimePluginEntrypoints(path.join(extensionsDir, entry.name)))
      .map((entry) => entry.name);
  } catch {
    return [];
  }
};

export const listRunnableOpenClawPluginIds = (): string[] => {
  const manifests = listAvailableOpenClawExtensionManifests();
  const runnable = new Set<string>();
  for (const manifest of manifests) {
    if (hasRunnablePluginEntrypoint(manifest.directory)) {
      runnable.add(manifest.pluginId);
    }
  }
  return Array.from(runnable);
};

export const isRunnableOpenClawPlugin = (pluginId: string): boolean => {
  const normalized = pluginId.trim();
  if (!normalized) {
    return false;
  }

  const idsToTry = [normalized, ...(LEGACY_EXTENSION_ID_ALIASES[normalized] ?? [])];
  const manifest = listAvailableOpenClawExtensionManifests()
    .find((entry) => idsToTry.includes(entry.directoryId) || idsToTry.includes(entry.pluginId));
  return manifest ? hasRunnablePluginEntrypoint(manifest.directory) : false;
};

export const listLocalOpenClawExtensionIds = (): string[] => {
  const sourceDir = findLocalExtensionsSourceDir();
  if (!sourceDir) {
    return [];
  }

  try {
    return fs.readdirSync(sourceDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .filter((entry) => fs.existsSync(path.join(sourceDir, entry.name, 'openclaw.plugin.json')))
      .map((entry) => entry.name);
  } catch {
    return [];
  }
};

export const listLocalOpenClawExtensionManifests = (): OpenClawExtensionManifest[] => (
  listExtensionManifests(findLocalExtensionsSourceDir(), 'local')
);

export const listBundledOpenClawExtensionIds = (): string[] => {
  return listBundledOpenClawExtensionManifests().map((entry) => entry.directoryId);
};

export const listBundledOpenClawExtensionManifests = (): OpenClawExtensionManifest[] => (
  [
    ...listExtensionManifests(findRuntimeBundledExtensionsDir(), 'bundled'),
    ...listExtensionManifests(findBundledExtensionsDir(), 'bundled'),
    ...listExtensionManifests(findBundledThirdPartyExtensionsDir(), 'bundled'),
    ...listExtensionManifests(findPreinstalledPluginCacheDir(), 'bundled'),
  ]
);

export const listAvailableOpenClawExtensionManifests = (): OpenClawExtensionManifest[] => [
  ...listBundledOpenClawExtensionManifests(),
  ...listLocalOpenClawExtensionManifests(),
];

export const resolveOpenClawExtensionPluginId = (extensionId: string): string | null => {
  const normalized = extensionId.trim();
  if (!normalized) {
    return null;
  }

  const idsToTry = [normalized, ...(LEGACY_EXTENSION_ID_ALIASES[normalized] ?? [])];
  const manifest = listAvailableOpenClawExtensionManifests()
    .find((entry) => idsToTry.includes(entry.directoryId) || idsToTry.includes(entry.pluginId));
  return manifest?.pluginId ?? null;
};

export const hasBundledOpenClawExtension = (extensionId: string): boolean => {
  return resolveOpenClawExtensionPluginId(extensionId) !== null;
};

/**
 * Returns the absolute path to the third-party plugins directory.
 *
 * Third-party plugins (declared in package.json openclaw.plugins) are placed
 * in a separate `extensions/` directory — NOT in `dist/extensions/` which is
 * reserved for runtime-bundled plugins that satisfy the bundled-channel-entry
 * contract.  The gateway discovers these via `plugins.load.paths`.
 *
 * The directory is located under userData so that user-installed plugins
 * persist across application upgrades / reinstalls.
 */
export const findThirdPartyExtensionsDir = (): string | null => {
  const dir = path.join(app.getPath('userData'), THIRD_PARTY_EXTENSIONS_DIR);
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    return null;
  }
  return dir;
};

/**
 * Remove third-party plugins that may linger in directories scanned by the
 * gateway's bundled-channel metadata loader.  Two locations are cleaned:
 *
 * 1. `dist/extensions/{id}` — legacy overlay installs placed plugins here.
 * 2. `extensions/{id}` — prior versions of LobsterAI installed plugins here.
 *    Because gateway-bundle.mjs runs from the package root (not dist/),
 *    `RUNNING_FROM_BUILT_ARTIFACT` is false and `resolveBundledPluginScanDir`
 *    falls back to `extensions/`.  Third-party plugins there fail the
 *    bundled-channel-entry contract check and waste startup time.
 */
export const cleanupStaleThirdPartyPluginsFromBundledDir = (
  runtimeRoot: string,
  thirdPartyPluginIds: readonly string[],
): string[] => {
  const staleDirs = [
    path.join(runtimeRoot, 'dist', 'extensions'),
    path.join(runtimeRoot, 'extensions'),
  ];
  const removed: string[] = [];

  for (const id of thirdPartyPluginIds) {
    for (const baseDir of staleDirs) {
      const staleDir = path.join(baseDir, id);
      try {
        // lstat, not stat: a link here must be unlinked, never entered — a
        // recursive rm would follow it out of this directory (see
        // removeDirTreeSafely for the 2026-09-26 incident).
        const stat = fs.lstatSync(staleDir);
        if (stat.isSymbolicLink()) {
          fs.unlinkSync(staleDir);
          removed.push(id);
        } else if (stat.isDirectory()) {
          removeDirTreeSafely(staleDir);
          removed.push(id);
        }
      } catch {
        // Directory doesn't exist or can't be accessed — nothing to clean up.
      }
    }
  }

  return removed;
};

// ---------------------------------------------------------------------------
// Upgrade-gated, background sync of bundled third-party extensions.
//
// chenjin's original `syncBundledThirdPartyOpenClawExtensionsIntoThirdPartyDir`
// ran synchronously inside ensureReady() on the startup critical path, doing a
// full rmSync + re-copy of every bundled plugin on EVERY launch — deadly on
// low-end machines (512MB VRAM, disk full/slow): startup froze at the loading
// bar. The requirement itself is sound (bundled plugins must land in userData
// after an upgrade, resolving plugins.load.paths), so we keep it but move it
// off the critical path: it now runs only AFTER the gateway is HTTP-ready,
// only when the app version actually changed, and never awaited
// (fire-and-forget). Ordinary starts read a ~40-byte json gate and return.
// See docs/engine-diagnostics/2026-08-14-bundled-plugin-sync-lazy-fix.md
// ---------------------------------------------------------------------------

const LAST_BUNDLED_SYNC_VERSION_FILE = 'last-bundled-sync-version.json';

type BundledSyncState = { version: string; syncedAt: number };

let bundledSyncInFlight = false;

const readBundledSyncState = (): BundledSyncState | null => {
  const stateFile = path.join(app.getPath('userData'), LAST_BUNDLED_SYNC_VERSION_FILE);
  try {
    const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as { version?: unknown; syncedAt?: unknown };
    if (typeof raw.version !== 'string') {
      return null;
    }
    return { version: raw.version, syncedAt: typeof raw.syncedAt === 'number' ? raw.syncedAt : 0 };
  } catch {
    return null;
  }
};

const writeBundledSyncState = (state: BundledSyncState): void => {
  const stateFile = path.join(app.getPath('userData'), LAST_BUNDLED_SYNC_VERSION_FILE);
  try {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2), 'utf8');
  } catch (err) {
    console.warn('[OpenClaw] failed to persist bundled ext sync marker:', err);
  }
};

/**
 * Schedule the upgrade-gated bundled-extension sync off the startup path.
 *
 * Call AFTER the gateway is HTTP-ready (`setStatus({ phase: 'running' })`) and
 * do NOT await it. Same app version (no state file, or a file recording the
 * current version) → no-op. Version changed (app upgraded) → defer one second,
 * run the sync in the background, and only write the version marker back on
 * success — a failure leaves the old version so the next launch retries.
 */
export const scheduleBundledThirdPartySync = (delayMs = 1000): void => {
  const appVersion = app.getVersion();
  const synced = readBundledSyncState();
  if (synced?.version === appVersion) {
    return;
  }
  if (bundledSyncInFlight) {
    return;
  }
  bundledSyncInFlight = true;
  setTimeout(async () => {
    try {
      // `syncBundledThirdPartyOpenClawExtensionsIntoThirdPartyDir` is async
      // (chenjin's 2e9e28ef: fs.promises rm/cp + fingerprint marker gate).
      const result = await syncBundledThirdPartyOpenClawExtensionsIntoThirdPartyDir();
      if (result.copied.length > 0) {
        console.log(`[OpenClaw] refreshed bundled third-party extensions after upgrade: ${result.copied.join(', ')}`);
      }
      writeBundledSyncState({ version: appVersion, syncedAt: Date.now() });
    } catch (err) {
      // Never throw on the background path. Version marker is NOT written on
      // failure, so the next launch retries the sync.
      console.warn('[OpenClaw] bundled ext sync skipped/deferred:', err);
    } finally {
      bundledSyncInFlight = false;
    }
  }, delayMs);
};
