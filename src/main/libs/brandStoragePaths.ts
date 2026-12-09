import fs from 'fs';
import path from 'path';

import { ProductBrand, ProductProfileNames } from '../../shared/branding/product';
import type { NextworkAppProfile } from '../../shared/runtimeEnvironment';

export interface BrandStoragePaths {
  userData: string;
  sessionData: string;
  project: string;
  lockPath: string;
  /** Captured BEFORE startup creates a database; used by macOS app retirement. */
  reusedLegacyProfile: boolean;
}

function exists(entry: string): boolean {
  return fs.lstatSync(entry, { throwIfNoEntry: false }) !== undefined;
}

function assertDirectory(directory: string): void {
  if (!exists(directory)) return;
  if (!fs.lstatSync(directory).isDirectory()) {
    throw new Error(`Storage directory is not an ordinary directory; preserved: ${directory}`);
  }
}

function hasDatabase(directory: string, filename: string): boolean {
  const file = path.join(directory, filename);
  if (!exists(file)) return false;
  if (!fs.lstatSync(file).isFile()) throw new Error(`Database is not an ordinary file: ${file}`);
  const fd = fs.openSync(file, 'r');
  try {
    const header = Buffer.alloc(16);
    if (fs.readSync(fd, header, 0, 16, 0) !== 16 || header.toString() !== 'SQLite format 3\0') {
      throw new Error(`Invalid database; refusing to switch profiles: ${file}`);
    }
  } finally {
    fs.closeSync(fd);
  }
  return true;
}

/** Branding is display-only in this release. Use the exact per-channel storage
 * identity shipped before the rename; never inspect or adopt experimental
 * KoniKoni profiles, migration markers, staging directories or NextClaw backups.
 * Selection is read-only and never merges, rewrites or removes user data. */
export function resolveBrandStoragePaths(input: {
  profile: NextworkAppProfile;
  appDataRoot: string;
  homePath: string;
  dbFilename: string;
}): BrandStoragePaths {
  const userData = path.resolve(input.appDataRoot, ProductProfileNames[input.profile].legacy[0]);
  assertDirectory(userData);
  const reusedLegacyProfile = hasDatabase(userData, input.dbFilename);
  // Keep the existing SQLite filename-upgrade path available for older profiles.
  const hasOlderDatabase = !reusedLegacyProfile && hasDatabase(userData, 'lobsterai.sqlite');
  if (!reusedLegacyProfile && !hasOlderDatabase
    && [input.dbFilename + '-wal', input.dbFilename + '-shm', 'openclaw', 'openclaw-8.1', 'SKILLs']
      .some(item => exists(path.join(userData, item)))) {
    throw new Error(`Existing application data has no database; preserved: ${userData}`);
  }
  return {
    userData,
    sessionData: userData,
    project: path.resolve(input.homePath, ProductBrand.LegacyName, 'project'),
    lockPath: userData,
    reusedLegacyProfile: reusedLegacyProfile || hasOlderDatabase,
  };
}
