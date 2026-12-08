import { execFile } from 'child_process';
import { app, shell } from 'electron';
import fs from 'fs/promises';
import path from 'path';
import { promisify } from 'util';

import { MacBrandProfiles } from '../../shared/branding/mac';
import { BRAND_MIGRATION_MARKER } from '../../shared/branding/migration';
import { ProductProfileNames } from '../../shared/branding/product';
import type { NextworkAppProfile } from '../../shared/runtimeEnvironment';
import { APP_PROFILE, DB_FILENAME } from '../appConstants';
import { getAppStoragePaths } from '../appStorage';

const execFileAsync = promisify(execFile);
const RETRY_DELAY_MS = 5_000;
const MAX_ATTEMPTS = 6;

export interface MacLegacyRetirementInput {
  platform: string;
  isPackaged: boolean;
  profile: NextworkAppProfile;
  currentAppPath: string;
  userDataPath: string;
  version: string;
  reusedLegacyProfile?: boolean;
}

interface BundleMetadata {
  bundleId: string;
  executable: string;
  version: string;
}

export interface MacLegacyRetirementDependencies {
  readMetadata: (bundle: string) => Promise<BundleMetadata>;
  listProcesses: () => Promise<string[]>;
  trashItem: (bundle: string) => Promise<void>;
}

const dependencies: MacLegacyRetirementDependencies = {
  async readMetadata(bundle) {
    const plist = path.join(bundle, 'Contents', 'Info.plist');
    const values = await Promise.all(['CFBundleIdentifier', 'CFBundleExecutable', 'CFBundleShortVersionString']
      .map(async key => (await execFileAsync('/usr/bin/plutil', ['-extract', key, 'raw', plist], {
        timeout: 15_000, maxBuffer: 64 * 1024,
      })).stdout.trim()));
    return { bundleId: values[0], executable: values[1], version: values[2] };
  },
  async listProcesses() {
    // comm reports executable paths, not user-supplied command-line arguments.
    // Wide output is essential for bundles and helper paths containing spaces.
    const { stdout } = await execFileAsync('/bin/ps', ['-axo', 'comm=', '-ww'], {
      timeout: 15_000, maxBuffer: 4 * 1024 * 1024,
    });
    if (!stdout.trim()) throw new Error('Empty process snapshot; refusing to retire an application');
    return stdout.split('\n').map(line => line.trim()).filter(Boolean);
  },
  trashItem: bundle => shell.trashItem(bundle),
};

async function ordinaryDirectory(directory: string) {
  const stat = await fs.lstat(directory);
  // Reject linked bundles and linked ancestors; the caller only derives sibling paths.
  if (!stat.isDirectory() || stat.isSymbolicLink() || await fs.realpath(directory) !== path.resolve(directory)) {
    throw new Error(`Application directory is not a canonical ordinary directory: ${directory}`);
  }
  return stat;
}

async function hasVerifiedExistingData(input: MacLegacyRetirementInput): Promise<boolean> {
  try {
    const target = path.resolve(input.userDataPath);
    const profile = ProductProfileNames[input.profile];
    const reusedLegacy = input.reusedLegacyProfile === true
      && (profile.legacy as readonly string[]).includes(path.basename(target));
    if (!reusedLegacy) {
      const record = JSON.parse(await fs.readFile(path.join(target, BRAND_MIGRATION_MARKER), 'utf8'));
      if (path.basename(target) !== profile.data || record.version !== 1 || record.complete !== true
        || record.target !== target || !Array.isArray(record.mappings)) return false;
      const migrated = record.mappings.some((mapping: { source?: string; target?: string }) =>
        mapping?.target === target && profile.legacy.some(name => mapping.source === path.join(path.dirname(target), name)));
      if (!migrated) return false;
    }
    const database = await fs.open(path.join(target, DB_FILENAME), 'r');
    try {
      const header = Buffer.alloc(16);
      const { bytesRead } = await database.read(header, 0, header.length, 0);
      return bytesRead === header.length && header.toString() === 'SQLite format 3\u0000';
    } finally {
      await database.close();
    }
  } catch {
    // No proven existing profile (including fresh installs): keep the old app as a recovery option.
    return false;
  }
}

/** Called only after main initialization AND the real renderer's first paint.
 * Returns true when another bounded attempt is useful. Never touches user data.
 */
export async function retireLegacyMacAppsAfterStartup(
  input: MacLegacyRetirementInput,
  deps: MacLegacyRetirementDependencies = dependencies,
): Promise<boolean> {
  if (input.platform !== 'darwin' || !input.isPackaged
    || (input.profile !== 'prod' && input.profile !== 'test')) return false;
  const profile = MacBrandProfiles[input.profile];
  const current = path.resolve(input.currentAppPath);
  if (path.basename(current) !== profile.bundleName || current.startsWith(`${path.resolve('/Volumes')}${path.sep}`)
    || current.split(path.sep).includes('AppTranslocation') || !await hasVerifiedExistingData(input)) return false;

  await ordinaryDirectory(current);
  const installed = await deps.readMetadata(current);
  if (installed.bundleId !== profile.bundleId || installed.version !== input.version
    || !installed.executable || path.basename(installed.executable) !== installed.executable
    || installed.executable === '.' || installed.executable === '..') return false;
  await fs.access(path.join(current, 'Contents', 'MacOS', installed.executable), fs.constants.X_OK);

  let retry = false;
  for (const [name, bundleId] of Object.entries(profile.legacyBundles)) {
    const legacy = path.join(path.dirname(current), name);
    try {
      const before = await ordinaryDirectory(legacy);
      const metadata = await deps.readMetadata(legacy);
      if (metadata.bundleId !== bundleId) {
        console.warn(`[MacLegacyRetirement] Keeping bundle with unexpected identity: ${legacy}`);
        continue;
      }
      const processes = await deps.listProcesses();
      if (!processes.length) throw new Error('Empty process snapshot');
      if (processes.some(executable => executable === legacy || executable.startsWith(`${legacy}${path.sep}`))) {
        retry = true;
        continue;
      }
      // Recheck both paths after metadata/process I/O; do not retire a replaced candidate.
      await ordinaryDirectory(current);
      const after = await ordinaryDirectory(legacy);
      if (before.dev !== after.dev || before.ino !== after.ino) throw new Error('Legacy bundle changed during verification');
      await deps.trashItem(legacy);
      console.log(`[MacLegacyRetirement] Retired legacy app to Trash: ${legacy}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      retry = true;
      console.warn(`[MacLegacyRetirement] Keeping legacy app; will retry: ${legacy}`, error);
    }
  }
  return retry;
}

/** Two independent gates handle either startup/paint ordering. One run per process;
 * failed attempts are retried on the next launch as well (no destructive done marker).
 */
export function createMacLegacyRetirementStartupGate(
  run: () => Promise<boolean> = () => retireLegacyMacAppsAfterStartup({
    platform: process.platform,
    isPackaged: app.isPackaged,
    profile: APP_PROFILE,
    currentAppPath: path.resolve(process.resourcesPath, '..', '..'),
    userDataPath: app.getPath('userData'),
    version: app.getVersion(),
    reusedLegacyProfile: getAppStoragePaths().reusedLegacyProfile,
  }),
) {
  let initialized = false;
  let painted = false;
  let started = false;
  let attempts = 0;
  const attempt = async () => {
    let retry = false;
    try {
      retry = await run();
    } catch (error) {
      retry = true;
      console.warn('[MacLegacyRetirement] Startup compatibility check failed; preserving old applications', error);
    }
    attempts++;
    if (retry && attempts < MAX_ATTEMPTS) {
      setTimeout(() => { void attempt(); }, RETRY_DELAY_MS).unref();
    } else if (retry) {
      console.warn('[MacLegacyRetirement] Deferred retirement until next successful startup');
    }
  };
  const start = () => {
    if (!initialized || !painted || started) return;
    started = true;
    setTimeout(() => { void attempt(); }, RETRY_DELAY_MS).unref();
  };
  return {
    onStartupComplete() { initialized = true; start(); },
    onFirstPaint() { painted = true; start(); },
  };
}
