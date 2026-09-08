'use strict';

const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

function readJsonFile(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch {
    return null;
  }
}

function writeJsonFile(filePath, value) {
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf-8');
}

function pickFirstExisting(pluginDir, candidates) {
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(path.join(pluginDir, candidate))) {
      return candidate;
    }
  }
  return null;
}

function compileTsEntrypoint(pluginDir, entryRel) {
  const entryAbs = path.join(pluginDir, entryRel);
  if (!fs.existsSync(entryAbs)) {
    return null;
  }

  const normalizedEntryRel = entryRel.startsWith('.') ? entryRel : `./${entryRel}`;
  const outRel = entryRel.replace(/\.tsx?$/, '.js');
  const outAbs = path.join(pluginDir, outRel);
  const nodePaths = [
    path.join(pluginDir, 'node_modules'),
    path.join(process.cwd(), 'node_modules'),
  ].filter(fs.existsSync);

  esbuild.buildSync({
    absWorkingDir: pluginDir,
    nodePaths,
    entryPoints: [normalizedEntryRel],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'es2023',
    outfile: outAbs,
    external: [
      'openclaw/plugin-sdk',
      'openclaw/plugin-sdk/*',
      'clawdbot/plugin-sdk',
      'clawdbot/plugin-sdk/*',
    ],
    logLevel: 'silent',
  });

  return outRel;
}

function patchRuntimePluginEntrypoints(pluginDir, log) {
  const packageJsonPath = path.join(pluginDir, 'package.json');
  const packageJson = readJsonFile(packageJsonPath);
  if (!packageJson?.openclaw || typeof packageJson.openclaw !== 'object') {
    return false;
  }

  const openclawConfig = packageJson.openclaw;
  let changed = false;

  const runtimeExtensions = Array.isArray(openclawConfig.runtimeExtensions)
    ? openclawConfig.runtimeExtensions.filter(entry => typeof entry === 'string' && entry.trim())
    : [];
  const currentExtensions = Array.isArray(openclawConfig.extensions)
    ? openclawConfig.extensions.filter(entry => typeof entry === 'string' && entry.trim())
    : [];
  const currentPrimaryExtension = currentExtensions[0] || null;
  const runtimePrimaryExtension = pickFirstExisting(pluginDir, [
    ...runtimeExtensions,
    './dist/index.js',
    './dist/index.mjs',
    './index.js',
    './index.mjs',
  ]);

  if (
    runtimePrimaryExtension &&
    currentExtensions.some(entry => /\.tsx?$/.test(entry))
  ) {
    openclawConfig.extensions = runtimeExtensions.length > 0 ? runtimeExtensions : [runtimePrimaryExtension];
    changed = true;
  } else if (currentPrimaryExtension && /\.tsx?$/.test(currentPrimaryExtension)) {
    try {
      const compiledRel = compileTsEntrypoint(pluginDir, currentPrimaryExtension);
      if (compiledRel) {
        openclawConfig.extensions = [compiledRel];
        changed = true;
      }
    } catch (error) {
      log(`Failed to compile ${path.relative(process.cwd(), packageJsonPath)} entry ${currentPrimaryExtension}: ${error.message || error}`);
    }
  }

  const runtimeSetupEntry = pickFirstExisting(pluginDir, [
    openclawConfig.runtimeSetupEntry,
    './dist/setup-entry.js',
    './setup-entry.js',
  ]);
  if (
    runtimeSetupEntry &&
    (typeof openclawConfig.setupEntry !== 'string' || /\.tsx?$/.test(openclawConfig.setupEntry))
  ) {
    openclawConfig.setupEntry = runtimeSetupEntry;
    changed = true;
  }

  if (!changed) {
    return false;
  }

  writeJsonFile(packageJsonPath, packageJson);
  log(`Patched ${path.relative(process.cwd(), packageJsonPath)}: promoted runtime OpenClaw entrypoints`);
  return true;
}

function patchRuntimePluginEntrypointsInDir(runtimeExtensionsDir, log) {
  if (!fs.existsSync(runtimeExtensionsDir)) {
    return [];
  }

  const patched = [];
  for (const entry of fs.readdirSync(runtimeExtensionsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    const pluginDir = path.join(runtimeExtensionsDir, entry.name);
    if (patchRuntimePluginEntrypoints(pluginDir, log)) {
      patched.push(entry.name);
    }
  }
  return patched;
}

module.exports = {
  patchRuntimePluginEntrypoints,
  patchRuntimePluginEntrypointsInDir,
  readJsonFile,
  writeJsonFile,
};
