import fs from 'fs';
import path from 'path';

import { BRAND_MIGRATION_MARKER } from '../../shared/branding/migration';
import { ProductBrand, ProductProfileNames } from '../../shared/branding/product';
import type { NextworkAppProfile } from '../../shared/runtimeEnvironment';

const STAGING_SUFFIX = '.konikoni-migration-stage';
const BROWSER_MARKER = '.konikoni-browser-profile.json';

interface RecordData {
  version?: number;
  complete?: boolean;
  source?: string;
  target?: string;
  mappings?: { source: string; target: string }[];
  publication?: { id?: string };
  directoryPublication?: { id?: string };
}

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

function readRecord(directory: string, name = BRAND_MIGRATION_MARKER): RecordData | null {
  const file = path.join(directory, name);
  if (!exists(file)) return null;
  if (!fs.lstatSync(file).isFile()) throw new Error(`Unrecognized storage marker: ${file}`);
  const record: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error(`Invalid storage marker: ${file}`);
  return record as RecordData;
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

/** Interrupted publication can leave a readable but mixed profile. Never start
 * on it, roll it back, or remove its stage/backup automatically in this release. */
function assertNoPendingPublication(target: string): void {
  const stage = target + STAGING_SUFFIX;
  assertDirectory(stage);
  const staged = readRecord(stage);
  if (!staged?.publication && !staged?.directoryPublication) return;
  const current = readRecord(target);
  const publicationId = staged.publication?.id ?? staged.directoryPublication?.id;
  const publishedId = current?.publication?.id ?? current?.directoryPublication?.id;
  if (publicationId && current?.version === 1 && current.complete === true
    && current.target === target && publicationId === publishedId) return;
  throw new Error(`Interrupted data publication requires recovery; all files preserved: ${stage}`);
}

/** Read-only selection. Branding must never copy, merge, rewrite or delete data.
 * A proven completed migration wins over its retained legacy copy. Independent
 * databases are ambiguous: do not guess by mtime or silently pick an empty one. */
export function resolveBrandStoragePaths(input: {
  profile: NextworkAppProfile;
  appDataRoot: string;
  homePath: string;
  dbFilename: string;
}): BrandStoragePaths {
  const profile = ProductProfileNames[input.profile];
  const legacy = profile.legacy.map(name => path.resolve(input.appDataRoot, name));
  const renamed = path.resolve(input.appDataRoot, profile.data);
  const oldProject = path.resolve(input.homePath, ProductBrand.LegacyName, 'project');
  const newProject = path.resolve(input.homePath, ProductBrand.Name, 'project');
  for (const directory of [...legacy, renamed]) assertDirectory(directory);
  assertNoPendingPublication(renamed);
  const record = readRecord(renamed);
  if (record && (record.version !== 1 || record.complete !== true || record.target !== renamed
    || !Array.isArray(record.mappings))) {
    throw new Error(`Incomplete or invalid profile migration; preserved: ${renamed}`);
  }
  const renamedHasDb = hasDatabase(renamed, input.dbFilename);
  if (record && !renamedHasDb) throw new Error(`Migrated database is missing: ${renamed}`);
  const provenSource = record?.mappings?.find(mapping => mapping?.target === renamed
    && legacy.includes(mapping.source))?.source;
  // A known completed copy is authoritative; its old backup need not still be readable.
  const oldDatabases = provenSource ? [] : legacy.filter(dir => hasDatabase(dir, input.dbFilename));
  if ((!provenSource && renamedHasDb && oldDatabases.length) || oldDatabases.length > 1) {
    throw new Error(`Multiple independent data profiles; no data was changed: ${[...oldDatabases, ...(renamedHasDb ? [renamed] : [])].join(', ')}`);
  }
  const userData = renamedHasDb ? renamed : oldDatabases[0] ?? legacy[0];
  // Do not turn a damaged/partially restored profile into a fresh install.
  if (!renamedHasDb && !oldDatabases.length) {
    for (const directory of [...legacy, renamed]) {
      if ([input.dbFilename + '-wal', input.dbFilename + '-shm', 'openclaw', 'openclaw-8.1', 'SKILLs']
        .some(item => exists(path.join(directory, item)))) {
        throw new Error(`Existing application data has no database; preserved: ${directory}`);
      }
    }
  }
  let project = oldProject;
  let sessionData = userData;
  if (userData === renamed) {
    const projectWasMigrated = record?.mappings?.some(mapping => mapping?.source === oldProject && mapping.target === newProject);
    // Existing branded builds used this fallback even when no project mapping
    // was needed. Explicit per-session/configured work directories stay in SQLite
    // unchanged; do not change a migrated user's fallback back to the old brand.
    project = newProject;
    if (project === newProject) {
      assertNoPendingPublication(newProject);
      assertDirectory(newProject);
      if (projectWasMigrated && !exists(newProject)) throw new Error(`Migrated project is missing; preserved: ${newProject}`);
    }
    const browser = renamed + '.chromium';
    assertDirectory(browser);
    if (exists(browser)) {
      const browserRecord = readRecord(browser, BROWSER_MARKER);
      if (browserRecord?.version !== 1 || browserRecord.target !== renamed) {
        throw new Error(`Unrecognized browser profile; preserved: ${browser}`);
      }
      sessionData = browser;
    }
  }
  // Match the previous migration bootstrap's lock while retaining the selected
  // userData/sessionData pair. Never release and reacquire the lock mid-startup.
  const lockPath = provenSource && exists(provenSource) ? provenSource : userData;
  return { userData, sessionData, project, lockPath, reusedLegacyProfile: oldDatabases.includes(userData) };
}
