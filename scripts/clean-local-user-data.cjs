#!/usr/bin/env node
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const PROFILES = {
  dev: {
    appName: 'KoniKoniDev',
    productName: 'KoniKoni Dev',
    aliases: ['NextWorkDev', 'NextWork Dev', 'NextClaw Dev'],
    identifiers: ['nextwork-dev', 'nextclaw-dev', 'NextWorkDev', 'NextWork Dev'],
  },
  'dev-prod': {
    appName: 'KoniKoniDevProd',
    productName: 'KoniKoni Dev Prod',
    aliases: ['NextWorkDevProd', 'NextWork Dev Prod'],
    identifiers: ['nextwork-dev-prod', 'NextWorkDevProd', 'NextWork Dev Prod'],
  },
  test: {
    appName: 'KoniKoniTest',
    productName: 'KoniKoni Test',
    aliases: ['NextWorkTest', 'NextWork Test'],
    identifiers: ['com.nextwork.test', 'nextwork-test', 'NextWorkTest', 'NextWork Test'],
  },
};

function parseArgs(argv) {
  const args = {
    profiles: [],
    yes: false,
    dryRun: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--yes' || arg === '-y') {
      args.yes = true;
      continue;
    }
    if (arg === '--dry-run') {
      args.dryRun = true;
      continue;
    }
    if (arg === '--all') {
      args.profiles = Object.keys(PROFILES);
      continue;
    }
    if (arg === '--profile') {
      const value = argv[i + 1] || '';
      i += 1;
      args.profiles.push(...splitProfiles(value));
      continue;
    }
    if (arg.startsWith('--profile=')) {
      args.profiles.push(...splitProfiles(arg.slice('--profile='.length)));
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      args.help = true;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }

  return args;
}

function splitProfiles(value) {
  return String(value)
    .split(',')
    .map(item => item.trim())
    .filter(Boolean);
}

function printHelp() {
  console.log(`Usage:
  node clean-local-user-data.cjs --profile test --dry-run
  node clean-local-user-data.cjs --profile test --yes
  node clean-local-user-data.cjs --all --yes

Profiles:
  dev       KoniKoniDev local source development data (including legacy profiles)
  dev-prod  KoniKoniDevProd local source development data using production APIs
  test      KoniKoniTest packaged test-channel data (including legacy profiles)

Safety:
  Close KoniKoni before cleaning so SQLite/OpenClaw files are not locked.
  This script intentionally does not support cleaning production profiles.
  Use --dry-run first to preview the paths before deleting.`);
}

function uniq(values) {
  return [...new Set(values.filter(Boolean))];
}

function getMacTargets(profile) {
  const home = os.homedir();
  const names = uniq([profile.appName, profile.productName, ...profile.aliases]);
  const ids = uniq(profile.identifiers);
  const updaterNames = uniq([...names, ...ids].map(name => `${name}-updater`));

  return [
    ...names.map(name => path.join(home, 'Library', 'Application Support', name)),
    ...names.map(name => path.join(home, 'Library', 'Caches', name)),
    ...updaterNames.map(name => path.join(home, 'Library', 'Caches', name)),
    ...names.map(name => path.join(home, 'Library', 'Logs', name)),
    ...ids.map(id => path.join(home, 'Library', 'Saved Application State', `${id}.savedState`)),
    ...ids.map(id => path.join(home, 'Library', 'Preferences', `${id}.plist`)),
  ];
}

function getWindowsTargets(profile) {
  const appData = process.env.APPDATA;
  const localAppData = process.env.LOCALAPPDATA;
  const names = uniq([profile.appName, profile.productName, ...profile.aliases]);
  const ids = uniq(profile.identifiers);
  const updaterNames = uniq([...names, ...ids].map(name => `${name}-updater`));

  return [
    ...names.flatMap(name => [
      appData ? path.join(appData, name) : '',
      localAppData ? path.join(localAppData, name) : '',
      localAppData ? path.join(localAppData, 'Temp', name) : '',
    ]),
    ...updaterNames.map(name => (localAppData ? path.join(localAppData, name) : '')),
    ...ids.flatMap(id => [
      localAppData ? path.join(localAppData, id) : '',
      localAppData ? path.join(localAppData, 'Temp', id) : '',
    ]),
  ];
}

function getLinuxTargets(profile) {
  const home = os.homedir();
  const names = uniq([profile.appName, profile.productName, ...profile.aliases]);
  const ids = uniq(profile.identifiers);
  const updaterNames = uniq([...names, ...ids].map(name => `${name}-updater`));

  return [
    ...names.map(name => path.join(home, '.config', name)),
    ...names.map(name => path.join(home, '.cache', name)),
    ...updaterNames.map(name => path.join(home, '.cache', name)),
    ...names.map(name => path.join(home, '.local', 'state', name)),
    ...ids.map(id => path.join(home, '.config', id)),
    ...ids.map(id => path.join(home, '.cache', id)),
  ];
}

function getTargets(profile) {
  if (process.platform === 'darwin') return getMacTargets(profile);
  if (process.platform === 'win32') return getWindowsTargets(profile);
  return getLinuxTargets(profile);
}

function ensureSafePath(target) {
  const resolved = path.resolve(target);
  const home = path.resolve(os.homedir());
  const normalizedResolved = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  const normalizedHome = process.platform === 'win32' ? home.toLowerCase() : home;

  if (!normalizedResolved.startsWith(normalizedHome + path.sep)) {
    throw new Error(`Refusing to remove path outside home directory: ${target}`);
  }

  return resolved;
}

function removeTarget(target, dryRun) {
  const resolved = ensureSafePath(target);
  if (!fs.existsSync(resolved)) {
    console.log(`[clean:user-data] missing ${resolved}`);
    return;
  }

  if (dryRun) {
    console.log(`[clean:user-data] would remove ${resolved}`);
    return;
  }

  fs.rmSync(resolved, { recursive: true, force: true });
  console.log(`[clean:user-data] removed ${resolved}`);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  const profileNames = uniq(args.profiles);
  if (profileNames.length === 0) {
    throw new Error('Missing --profile <dev|dev-prod|test> or --all.');
  }

  for (const profileName of profileNames) {
    if (!PROFILES[profileName]) {
      throw new Error(`Unsupported profile "${profileName}". Supported profiles: ${Object.keys(PROFILES).join(', ')}`);
    }
  }

  if (!args.yes && !args.dryRun) {
    throw new Error('Refusing to remove data without --yes. Use --dry-run to preview targets.');
  }

  for (const profileName of profileNames) {
    const profile = PROFILES[profileName];
    console.log(`[clean:user-data] profile=${profileName} appName=${profile.appName}`);
    for (const target of uniq(getTargets(profile))) {
      removeTarget(target, args.dryRun);
    }
  }
}

try {
  main();
} catch (error) {
  console.error(`[clean:user-data] ERROR: ${error.message}`);
  process.exit(1);
}
