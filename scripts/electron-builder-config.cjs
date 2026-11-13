'use strict';

const fs = require('fs');
const path = require('path');

const { BuildEnv } = require('./build-env.cjs');
const { readBuildKeyfrom } = require('./build-keyfrom.cjs');

function parseEnvValue(value) {
  const trimmed = value.trim();
  const quote = trimmed[0];
  if (
    (quote === '"' || quote === "'")
    && trimmed.endsWith(quote)
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function loadLocalEnv() {
  const envPath = path.resolve(__dirname, '..', '.env');
  if (!fs.existsSync(envPath)) return;

  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match) continue;

    const [, key, rawValue] = match;
    if (process.env[key] == null) {
      process.env[key] = parseEnvValue(rawValue);
    }
  }
}

loadLocalEnv();

const config = require('../electron-builder.json');

const WEB_INSTALLER_ENVS = ['NEXTWORK_WEB_INSTALLER', BuildEnv.WebInstaller];
const WEB_PKG_BASE_URL_ENVS = ['NEXTWORK_WEB_PKG_BASE_URL', BuildEnv.WebPkgBaseUrl];
const WEB_PKG_URL_ENVS = ['NEXTWORK_WEB_PKG_URL', BuildEnv.WebPkgUrl];

function readFirstEnv(envNames) {
  for (const envName of envNames) {
    const value = process.env[envName];
    if (value != null && String(value).trim()) {
      return String(value).trim();
    }
  }
  return '';
}

function isWebInstallerEnabled() {
  const value = readFirstEnv(WEB_INSTALLER_ENVS).toLowerCase();
  return value === '1' || value === 'true';
}

function normalizeProfile(value) {
  const normalized = String(value || '').trim().toLowerCase();
  if (normalized === 'test' || normalized === 'testing') return 'test';
  if (normalized === 'dev' || normalized === 'development') return 'dev';
  if (normalized === 'dev-prod' || normalized === 'development-prod') return 'dev-prod';
  if (normalized === 'prod' || normalized === 'production') return 'prod';
  return 'prod';
}

function isTruthyBuildEnv(name) {
  const value = (process.env[name] || '').trim().toLowerCase();
  return value === '1' || value === 'true';
}

// Name of the .nsis.7z app package that electron-builder produces; must match
// dist-win-web.cjs's webPackageFileName() so the base-url flow uploads the
// exact payload the WebSetup stub will fetch.
function expectedPackageFileName() {
  const version = require('../package.json').version;
  return `nextwork-${version}-x64.nsis.7z`;
}

function normalizeBooleanEnv(value) {
  const normalized = String(value || '').trim().toLowerCase();
  if (['1', 'true', 'yes', 'y', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'n', 'off'].includes(normalized)) return false;
  return null;
}

function formatBuildTimestamp(date = new Date()) {
  const pad = value => String(value).padStart(2, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join('');
}

function formatArtifactProductName(value) {
  return String(value || '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (value == null) return [];
  return [value];
}

function resourceKey(resource) {
  if (typeof resource === 'string') return `string:${resource}`;
  return `${resource?.from || ''}->${resource?.to || ''}`;
}

function mergeExtraResources(platformName) {
  const baseResources = asArray(config.extraResources);
  const platformConfig = config[platformName] || {};
  const platformResources = asArray(platformConfig.extraResources);
  const merged = [];
  const seen = new Set();

  for (const resource of [...baseResources, ...platformResources]) {
    const key = resourceKey(resource);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(resource);
  }

  config[platformName] = {
    ...platformConfig,
    extraResources: merged,
  };
}

const keyfrom = readBuildKeyfrom();
const profile = normalizeProfile(process.env.NEXTWORK_APP_PROFILE);
const isTestProfile = profile === 'test';

// 2026-11-13 海总拍板：test 包「双击图标即 laya 全量」——llm key 必须随包
// 发放（extraResources），main 侧的 applyTestLayaDefaults 读取
// Resources/laya-test/New_api_key.txt 注入 NEXTWORK_LAYA_ACTIVE_API_KEY /
// COWORK_L2_LAYA_API_KEY。默认从仓库 .work/l2-chain/New_api_key.txt 读（该
// 目录被 .gitignore 掩护，key 永不入库）；构建机可用 NEXTWORK_LAYA_TEST_KEY
// 指向任意路径。test 构建 fail-fast：缺 key 直接终止——半条链的包违背
// 「双击即全量」的产品承诺，宁可不产。
// prod/dev 构建不烤 key，applyTestLayaDefaults 的 profile 门也不会读它。
const layaTestKeySource = process.env.NEXTWORK_LAYA_TEST_KEY
  || path.resolve(__dirname, '..', '.work', 'l2-chain', 'New_api_key.txt');
if (isTestProfile) {
  if (!fs.existsSync(layaTestKeySource)) {
    throw new Error(
      `[LayaTestKey] test build requires the Laya API key file (default ${layaTestKeySource}; `
      + 'override with NEXTWORK_LAYA_TEST_KEY). A test package without the bundled key '
      + 'breaks the double-click full-laya contract on purpose — refusing to build.',
    );
  }
  const keyPreview = fs.readFileSync(layaTestKeySource, 'utf8').trim();
  if (!keyPreview || /\s/.test(keyPreview)) {
    throw new Error('[LayaTestKey] key file is empty or contains whitespace — refusing to build.');
  }
  config.extraResources = [
    ...asArray(config.extraResources),
    // `to` must be the full relative DESTINATION PATH, not a directory name —
    // a bare directory name makes electron-builder write a single stray file
    // at resources/laya-test (51 bytes of key text), and main's reader at
    // Resources/laya-test/New_api_key.txt finds nothing. Verified the hard
    // way on the 20261113155949 build.
    { from: layaTestKeySource, to: 'laya-test/New_api_key.txt' },
  ];
  console.log(`[LayaTestKey] bundled Laya test key into extraResources -> laya-test/New_api_key.txt (from ${layaTestKeySource})`);
}
const explicitMacNotarize = normalizeBooleanEnv(process.env.NEXTWORK_MAC_NOTARIZE);
const shouldNotarizeMac = explicitMacNotarize ?? !isTestProfile;
const productName = isTestProfile ? 'NextWork Test' : config.productName;
const executableName = isTestProfile ? 'NextWork Test' : config.executableName;
const artifactProductName = formatArtifactProductName(productName);
const artifactBuildTimestamp = formatBuildTimestamp();

const isChannelBuild = isTruthyBuildEnv(BuildEnv.ChannelBuild);
const silentOnDoubleClick = isChannelBuild && isTruthyBuildEnv(BuildEnv.SilentOnDoubleClick);

function resolveWebPackageUrl() {
  const fullUrl = readFirstEnv(WEB_PKG_URL_ENVS).replace(/\/+$/, '');
  if (fullUrl) {
    if (fullUrl.includes('?')) {
      throw new Error(
        `[WebInstaller] ${WEB_PKG_URL_ENVS.join('/')} must be a permanent public URL without query parameters; `
        + 'signed/expiring links cannot be baked into the installer.',
      );
    }
    return fullUrl;
  }

  const raw = readFirstEnv(WEB_PKG_BASE_URL_ENVS).replace(/\/+$/, '');
  if (!raw) {
    throw new Error(
      `[WebInstaller] either ${WEB_PKG_URL_ENVS.join('/')} or ${WEB_PKG_BASE_URL_ENVS.join('/')} `
      + `is required when ${WEB_INSTALLER_ENVS.join('/')} is enabled.`,
    );
  }
  return `${raw}/${keyfrom}/${expectedPackageFileName()}`;
}

for (const platformName of ['mac', 'win', 'linux']) {
  mergeExtraResources(platformName);
}

config.win = {
  ...config.win,
  sign: path.join(__dirname, 'win-sign.cjs'),
};

if (process.env.NEXTWORK_MANUAL_WIN_SIGN === '1') {
  config.win.signAndEditExecutable = false;
  console.log('[electron-builder-config] Editing Windows executable resources in afterPack; manual signing is expected.');
}

delete config.extraResources;

if (isTestProfile) {
  config.appId = 'com.nextwork.test';
  config.productName = productName;
  config.executableName = executableName;
  config.linux = {
    ...(config.linux || {}),
    desktop: {
      ...(config.linux?.desktop || {}),
      Name: productName,
    },
  };
  config.protocols = [
    {
      name: productName,
      schemes: ['nextwork-test'],
    },
  ];
}

config.dmg = {
  ...(config.dmg || {}),
  artifactName: `${artifactProductName}-\${version}-\${arch}-${artifactBuildTimestamp}.\${ext}`,
};

config.mac = {
  ...(config.mac || {}),
  // Keep electron-builder's built-in notarization disabled. We notarize through
  // scripts/notarize.js so test builds can opt out predictably.
  notarize: false,
};

if (!shouldNotarizeMac) {
  delete config.afterSign;
}

config.nsis = {
  ...(config.nsis || {}),
artifactName: `${artifactProductName}-Setup-\${version}-\${arch}-${artifactBuildTimestamp}.\${ext}`,
  warningsAsErrors: false,
};

if (process.env.LOBSTERAI_PREPACKAGED_SIGNED_WIN === '1') {
  config.nsis.packElevateHelper = false;
}

config.linux = {
  ...(config.linux || {}),
  artifactName: `${artifactProductName}-\${version}-\${arch}-${artifactBuildTimestamp}.\${ext}`,
};

if (isWebInstallerEnabled()) {
  config.win = {
    ...config.win,
    target: ['nsis', 'nsis-web'],
  };
  config.nsisWeb = {
appPackageUrl: resolveWebPackageUrl(keyfrom),
    artifactName: `${artifactProductName}-WebSetup-\${version}-\${arch}-${keyfrom}${silentOnDoubleClick ? '-silent' : ''}.\${ext}`,
  };
  console.log(`[WebInstaller] nsis-web target enabled, app package url: ${config.nsisWeb.appPackageUrl}`);
}

console.log(`[Keyfrom] configured artifact keyfrom as ${keyfrom}`);
console.log(`[ChannelBuild] silentOnDoubleClick=${silentOnDoubleClick}`);

module.exports = config;
