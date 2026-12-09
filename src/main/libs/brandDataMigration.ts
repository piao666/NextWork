import Database from 'better-sqlite3';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

import { BRAND_MIGRATION_MARKER, BrandMigrationScope, BrandMigrationStep } from '../../shared/branding/migration';
import { ProductProfileNames } from '../../shared/branding/product';
import { LEGACY_OPENCLAW_ENGINE_HOME_DIRNAME, OPENCLAW_ENGINE_HOME_DIRNAME } from '../../shared/openclawEngineHome';
import { CHROMIUM_PROFILE_ITEMS } from './brandBrowserSession';
import { type BrandPathMapping, remapBrandPath, remapStoredBrandValue } from './brandMigrationPaths';
import { type BrandMigrationProgressListener, BrandMigrationProgressReporter, BrandMigrationWorkTracker, copyBrandFileWithProgress } from './brandMigrationProgress';
import { repairMigratedSkillScanStateKeys } from './brandMigrationSkillScanState';

export const BrandMigrationStatus = {
  Fresh: 'fresh',
  Existing: 'existing',
  Migrated: 'migrated',
  Repaired: 'repaired',
} as const;

export { BRAND_MIGRATION_MARKER } from '../../shared/branding/migration';
const MIGRATION_VERSION = 1;
const STAGING_SUFFIX = '.konikoni-migration-stage';
const SQLITE_HEADER = 'SQLite format 3\u0000';
const TRANSIENT_ITEMS = new Set([
  'Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache',
  'Crashpad', 'SingletonCookie', 'SingletonLock', 'SingletonSocket', 'lockfile', 'updates', 'logs', 'install-timing.log',
  'nsis-install-heartbeat.log', 'skill-migrate.log',
]);
const WORKING_DIRECTORY_COLUMNS = [
  { table: 'agents', column: 'working_directory' },
  { table: 'cowork_sessions', column: 'cwd' },
  { table: 'cowork_config', column: 'value' },
] as const;

export interface BrandMigrationInput {
  appName: string;
  appDataRoot: string;
  dbFilename: string;
  homePath?: string;
}

interface MigrationRecord {
  version: number;
  source: string;
  target: string;
  complete: boolean;
  mappings: BrandPathMapping[];
  publication?: { id: string; items: string[]; retiredItems: string[] };
  directoryPublication?: { id: string; hadTarget: boolean };
}

// Unlike existsSync, this recognizes dangling links and propagates access errors.
function entryExists(filePath: string): boolean {
  return fs.lstatSync(filePath, { throwIfNoEntry: false }) !== undefined;
}

function assertMigrationDirectory(directory: string): void {
  const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (stat && (stat.isSymbolicLink() || !stat.isDirectory())) {
    throw new Error(`Migration root must be an ordinary directory: ${directory}`);
  }
}

function generatedSkillsDirectories(profileRoot: string, managed: boolean): readonly string[] {
  // Both engine generations can coexist after an upgrade. Use the shared names
  // rather than a prefix match, which could discard links in unrelated folders.
  return managed
    ? [LEGACY_OPENCLAW_ENGINE_HOME_DIRNAME, OPENCLAW_ENGINE_HOME_DIRNAME]
      .map(home => path.join(profileRoot, home, 'state', 'plugin-skills'))
    : [];
}

// Only direct symlink entries in the profile's runtime publication directory are
// regenerable. Never filter actual files/directories or similarly named workspaces.
function copyItems(source: string, managed: boolean, generatedSkillsDirs: readonly string[] = []): string[] {
  return fs.readdirSync(source).filter(item => {
    const child = path.join(source, item);
    if (generatedSkillsDirs.some(directory => path.relative(directory, source) === '') && fs.lstatSync(child).isSymbolicLink()) return false;
    return !isSqliteSidecar(child, managed);
  });
}

function isSqlite(filePath: string): boolean {
  // A database must be an ordinary file, never a link into another profile.
  if (!fs.lstatSync(filePath, { throwIfNoEntry: false })?.isFile()) return false;
  const descriptor = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(16);
    return fs.readSync(descriptor, header, 0, 16, 0) === 16 && header.toString() === SQLITE_HEADER;
  } finally {
    fs.closeSync(descriptor);
  }
}

function quoteIdentifier(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function rewriteDatabase(filePath: string, mappings: BrandPathMapping[]): void {
  const database = new Database(filePath);
  try {
    database.transaction(() => {
      const tables = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND sql NOT LIKE 'CREATE VIRTUAL TABLE%'").all() as { name: string }[];
      for (const { name } of tables) {
        const table = quoteIdentifier(name);
        const columns = database.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
        for (const column of columns.filter(candidate => /(?:path|directory|dir|cwd|command|args|config|metadata|value|json)$/i.test(candidate.name)
          && !/(?:content|text|body|message|prompt|instructions)/i.test(candidate.name))) {
          const identifier = quoteIdentifier(column.name);
          const values = database.prepare(`SELECT DISTINCT ${identifier} AS value FROM ${table} WHERE typeof(${identifier}) = 'text'`).all() as { value: string }[];
          const update = database.prepare(`UPDATE ${table} SET ${identifier} = ? WHERE ${identifier} = ?`);
          for (const { value } of values) {
            const rewritten = remapStoredBrandValue(value, mappings);
            if (rewritten !== value) update.run(rewritten, value);
          }
        }
      }
    })();
    if (database.pragma('quick_check', { simple: true }) !== 'ok') {
      throw new Error(`Migration database integrity check failed: ${filePath}`);
    }
    database.pragma('wal_checkpoint(TRUNCATE)');
  } finally {
    database.close();
  }
}

function isSqliteSidecar(filePath: string, managed: boolean): boolean {
  return managed && /(?:-wal|-shm)$/.test(filePath) && isSqlite(filePath.replace(/-(?:wal|shm)$/, ''));
}

function migrationItems(source: string, managed: boolean): string[] {
  return fs.readdirSync(source).filter(item => item !== BRAND_MIGRATION_MARKER
    && !(managed && TRANSIENT_ITEMS.has(item)) && !isSqliteSidecar(path.join(source, item), managed));
}

/** Same recursion/managed-workspace rules as copyEntry. Database snapshots and
 * symlinks have no copy-byte progress and are not included in the denominator. */
function countCopyBytes(source: string, managed: boolean, generatedSkillsDirs: readonly string[] = []): number {
  const stat = fs.lstatSync(source);
  if (stat.isSymbolicLink()) return 0;
  if (stat.isDirectory()) {
    const childManaged = managed && !/^workspace(?:-|$)/.test(path.basename(source));
    return copyItems(source, childManaged, generatedSkillsDirs).reduce((sum, item) =>
      sum + countCopyBytes(path.join(source, item), childManaged, generatedSkillsDirs), 0);
  }
  return managed && isSqlite(source) ? 0 : stat.size;
}

interface MigrationProgressContext {
  listener: BrandMigrationProgressListener;
  work: BrandMigrationWorkTracker;
}

function countCopyTasks(source: string, managed: boolean, generatedSkillsDirs: readonly string[] = []): number {
  const stat = fs.lstatSync(source);
  if (!stat.isDirectory() || stat.isSymbolicLink()) return 1;
  const childManaged = managed && !/^workspace(?:-|$)/.test(path.basename(source));
  const items = copyItems(source, childManaged, generatedSkillsDirs);
  return items.length === 0 ? 1 : items.reduce((sum, item) => sum + countCopyTasks(path.join(source, item), childManaged, generatedSkillsDirs), 0);
}

function planMigrationProgress(source: string, target: string, project: BrandPathMapping | null, listener?: BrandMigrationProgressListener): MigrationProgressContext | undefined {
  if (!listener) return undefined;
  const directories = [{ source, target, managed: true }, ...(project ? [{ ...project, managed: false }] : [])];
  const units = directories.reduce((sum, directory) => {
    // Apply the same root boundary before the planning scan as before copying.
    assertMigrationDirectory(directory.source);
    assertMigrationDirectory(directory.target);
    const copies = migrationItems(directory.source, directory.managed)
      .reduce((count, item) => count + countCopyTasks(path.join(directory.source, item), directory.managed, generatedSkillsDirectories(directory.source, directory.managed)), 0);
    const merges = directory.managed && directory.source !== directory.target && entryExists(directory.target)
      ? fs.readdirSync(directory.target).filter(item => item !== BRAND_MIGRATION_MARKER
        && !(directory.managed && TRANSIENT_ITEMS.has(item))).length : 0;
    // Validation and publication are counted even for an empty directory.
    return sum + copies + merges + 2;
  }, 0);
  return { listener, work: new BrandMigrationWorkTracker(units) };
}

function copyEntry(source: string, target: string, mappings: BrandPathMapping[], managed: boolean, progress?: BrandMigrationProgressReporter, generatedSkillsDirs: readonly string[] = []): void {
  const stat = fs.lstatSync(source);
  if (stat.isSymbolicLink()) {
    const absolute = path.resolve(path.dirname(source), fs.readlinkSync(source));
    const remapped = remapBrandPath(absolute, mappings);
    // POSIX symlinks do not need an existing referent (and may intentionally be
    // dangling). Windows needs the link type; do not guess or discard user links.
    let type: fs.symlink.Type | undefined;
    if (process.platform === 'win32') {
      try {
        type = fs.statSync(source).isDirectory() ? 'junction' : 'file';
      } catch (error) {
        throw new Error(`Cannot determine Windows user link type: ${source} -> ${absolute}; original link preserved; ${String(error)}`, { cause: error });
      }
    }
    fs.symlinkSync(remapped, target, type);
    progress?.completeTask();
    return;
  }
  if (stat.isDirectory()) {
    fs.mkdirSync(target, { recursive: true });
    const childManaged = managed && !/^workspace(?:-|$)/.test(path.basename(source));
    const items = copyItems(source, childManaged, generatedSkillsDirs);
    for (const item of items) {
      copyEntry(path.join(source, item), path.join(target, item), mappings, childManaged, progress, generatedSkillsDirs);
    }
    if (items.length === 0) progress?.completeTask();
    return;
  }
  if (!stat.isFile()) throw new Error(`Unsupported migration entry: ${source}`);
  progress?.beginFile(stat.size);
  if (managed && isSqlite(source)) {
    progress?.setStep(BrandMigrationStep.Database);
    const database = new Database(source, { readonly: true, fileMustExist: true });
    try {
      database.prepare('VACUUM INTO ?').run(target);
    } finally {
      database.close();
    }
    rewriteDatabase(target, mappings);
    fs.utimesSync(target, stat.atimeMs / 1000, stat.mtimeMs / 1000);
    progress?.completeTask();
    progress?.setStep(BrandMigrationStep.Copying);
    return;
  } else if (managed && path.extname(source) === '.json') {
    const bytes = fs.readFileSync(source);
    fs.writeFileSync(target, remapStoredBrandValue(bytes.toString('utf8'), mappings), { mode: stat.mode });
    progress?.advance(bytes.length);
  } else if (progress) {
    copyBrandFileWithProgress(source, target, stat.mode, progress);
  } else {
    fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
  }
  // Local artifacts use filesystem mtime for display and sorting. Restore the
  // pre-copy timestamps only after all writes, before reporting completion.
  // Do not apply utimes to symlinks: it would modify their referents.
  fs.utimesSync(target, stat.atimeMs / 1000, stat.mtimeMs / 1000);
  progress?.completeTask();
}

function mergeEntry(source: string, target: string, mappings: BrandPathMapping[], managed: boolean, generatedSkillsDirs: readonly string[] = []): void {
  if (!entryExists(target)) {
    copyEntry(source, target, mappings, managed, undefined, generatedSkillsDirs);
    return;
  }
  const sourceStat = fs.lstatSync(source);
  const targetStat = fs.lstatSync(target);
  if (sourceStat.isDirectory() && targetStat.isDirectory()) {
    const childManaged = managed && !/^workspace(?:-|$)/.test(path.basename(source));
    for (const item of copyItems(source, childManaged, generatedSkillsDirs)) {
      mergeEntry(path.join(source, item), path.join(target, item), mappings, childManaged, generatedSkillsDirs);
    }
    return;
  }
  if (sourceStat.isSymbolicLink() && targetStat.isSymbolicLink()) {
    const sourceLink = remapBrandPath(path.resolve(path.dirname(source), fs.readlinkSync(source)), mappings);
    const targetLink = path.resolve(path.dirname(target), fs.readlinkSync(target));
    if (sourceLink === targetLink) return;
  }
  if (sourceStat.isFile() && targetStat.isFile() && sourceStat.size === targetStat.size
    && fs.readFileSync(source).equals(fs.readFileSync(target))) return;
  throw new Error(`Both data directories contain different versions of ${path.basename(source)}; neither was overwritten; existing entry: ${source}; staged legacy entry: ${target}`);
}

function readRecord(directory: string): MigrationRecord | null {
  const marker = path.join(directory, BRAND_MIGRATION_MARKER);
  const stat = fs.lstatSync(marker, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile()) throw new Error(`Migration marker must be an ordinary file: ${marker}`);
  return JSON.parse(fs.readFileSync(marker, 'utf8')) as MigrationRecord;
}

function estimateBytes(source: string, profileRoot = false): number {
  const stat = fs.lstatSync(source);
  if (stat.isSymbolicLink()) return 0;
  if (!stat.isDirectory()) return stat.size;
  // Keep WAL sizes in this conservative estimate, but never scan excluded root
  // caches/logs. Nested workspace directories with these names are user data.
  return fs.readdirSync(source)
    .filter(item => !(profileRoot && TRANSIENT_ITEMS.has(item)))
    .reduce((total, item) => total + estimateBytes(path.join(source, item)), 0);
}

function recoverProfilePublication(target: string): void {
  const stage = `${target}${STAGING_SUFFIX}`;
  if (!entryExists(stage)) return;
  if (fs.lstatSync(stage).isSymbolicLink()) throw new Error(`Migration staging directory is a symbolic link: ${stage}`);
  const record = readRecord(stage);
  const publication = record?.publication;
  if (!record || !publication) return;
  if (record.version !== MIGRATION_VERSION || record.source !== target || record.target !== target
    || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(publication.id)
    || !Array.isArray(publication.items) || !Array.isArray(publication.retiredItems)
    || [...publication.items, ...publication.retiredItems].some(item => typeof item !== 'string'
      || !item || item === '.' || item === '..' || path.basename(item) !== item
      || item === BRAND_MIGRATION_MARKER || TRANSIENT_ITEMS.has(item))) {
    throw new Error('Unrecognized application migration publication; no data was changed');
  }
  const previous = `${target}.before-migration-${publication.id}`;
  if ((entryExists(target) && fs.lstatSync(target).isSymbolicLink())
    || (entryExists(previous) && fs.lstatSync(previous).isSymbolicLink())) {
    throw new Error('Application migration recovery roots must not be symbolic links');
  }
  const currentRecord = readRecord(target);
  if (currentRecord?.complete && currentRecord.publication?.id === publication.id) {
    fs.rmSync(stage, { recursive: true });
    return;
  }
  for (const item of [...publication.items].reverse()) {
    const stagedItem = path.join(stage, item);
    const targetItem = path.join(target, item);
    const previousItem = path.join(previous, item);
    if (!entryExists(stagedItem)) fs.renameSync(targetItem, stagedItem);
    if (entryExists(previousItem)) {
      if (entryExists(targetItem)) throw new Error(`Migration rollback conflict: ${targetItem}`);
      fs.renameSync(previousItem, targetItem);
    }
  }
  for (const item of publication.retiredItems) {
    const previousItem = path.join(previous, item);
    const targetItem = path.join(target, item);
    if (entryExists(previousItem)) {
      if (entryExists(targetItem)) throw new Error(`Migration rollback conflict: ${targetItem}`);
      fs.renameSync(previousItem, targetItem);
    }
  }
  fs.writeFileSync(path.join(stage, BRAND_MIGRATION_MARKER), JSON.stringify({ ...record, publication: undefined }));
}

/** A directory rename is atomic, but the backup + publish pair is not. Restore
 * the existing target after a crash in that gap before starting a new attempt.
 * Keep the staged copy and every backup; never infer recovery from filenames alone.
 */
function recoverDirectoryPublication(source: string, target: string): void {
  const stage = `${target}${STAGING_SUFFIX}`;
  assertMigrationDirectory(stage);
  if (!entryExists(stage)) return;
  const record = readRecord(stage);
  const publication = record?.directoryPublication;
  if (!publication) return;
  if (record.version !== MIGRATION_VERSION || record.source !== source || record.target !== target
    || !record.complete || typeof publication.hadTarget !== 'boolean'
    || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(publication.id)) {
    throw new Error(`Unrecognized directory migration publication: ${stage}; no data was changed`);
  }
  const previous = `${target}.before-migration-${publication.id}`;
  assertMigrationDirectory(target);
  assertMigrationDirectory(previous);
  if (publication.hadTarget) {
    if (entryExists(previous)) {
      if (entryExists(target)) throw new Error(`Migration recovery conflict: ${target}; backup preserved: ${previous}`);
      fs.renameSync(previous, target);
    } else if (!entryExists(target)) {
      throw new Error(`Migration recovery backup is missing: ${previous}`);
    }
  } else if (entryExists(target) || entryExists(previous)) {
    throw new Error(`Unexpected directory during migration recovery: ${target}`);
  }
  // If this write fails, the intact target is already restored and recovery can
  // safely retry. The incomplete stage will be preserved by migrateDirectory.
  fs.writeFileSync(path.join(stage, BRAND_MIGRATION_MARKER), JSON.stringify({
    ...record, complete: false, directoryPublication: undefined,
  }));
}

function publishProfileDirectory(target: string, stage: string, record: MigrationRecord): void {
  const items = fs.readdirSync(stage).filter(item => item !== BRAND_MIGRATION_MARKER);
  const retiredItems = fs.readdirSync(target).filter(item => !items.includes(item) && /(?:-wal|-shm)$/.test(item)
    && isSqlite(path.join(target, item.replace(/-(?:wal|shm)$/, ''))));
  const publication = { id: crypto.randomUUID(), items, retiredItems };
  const previous = `${target}.before-migration-${publication.id}`;
  fs.mkdirSync(previous);
  fs.writeFileSync(path.join(stage, BRAND_MIGRATION_MARKER), JSON.stringify({ ...record, publication }));
  try {
    const marker = path.join(target, BRAND_MIGRATION_MARKER);
    if (fs.existsSync(marker)) fs.copyFileSync(marker, path.join(previous, BRAND_MIGRATION_MARKER), fs.constants.COPYFILE_EXCL);
    for (const item of retiredItems) fs.renameSync(path.join(target, item), path.join(previous, item));
    for (const item of publication.items) {
      const targetItem = path.join(target, item);
      if (entryExists(targetItem)) fs.renameSync(targetItem, path.join(previous, item));
      fs.renameSync(path.join(stage, item), targetItem);
    }
    const completedMarker = path.join(stage, `${BRAND_MIGRATION_MARKER}.${publication.id}.complete`);
    fs.writeFileSync(completedMarker, JSON.stringify({ ...record, complete: true, publication }), { flag: 'wx' });
    fs.renameSync(completedMarker, marker);
  } catch (error) {
    recoverProfilePublication(target);
    throw error;
  }
  recoverProfilePublication(target);
}

function migrateDirectory(source: string, target: string, mappings: BrandPathMapping[], managed: boolean, validate?: (stage: string) => void, context?: MigrationProgressContext): void {
  const progress = context ? new BrandMigrationProgressReporter(
    managed ? BrandMigrationScope.Profile : BrandMigrationScope.Workspace, context.listener, context.work,
  ) : undefined;
  assertMigrationDirectory(source);
  assertMigrationDirectory(target);
  const generatedSkillsDirs = generatedSkillsDirectories(source, managed);
  const stage = `${target}${STAGING_SUFFIX}`;
  const parent = path.dirname(target);
  fs.mkdirSync(parent, { recursive: true });
  const disk = fs.statfsSync(parent);
  const requiredBytes = estimateBytes(source, managed)
    + (managed && source !== target && entryExists(target) ? estimateBytes(target, managed) : 0);
  if (disk.bavail * disk.bsize < requiredBytes + 64 * 1024 * 1024) {
    throw new Error(`Not enough free space to migrate ${source}`);
  }
  if (entryExists(stage)) {
    if (fs.lstatSync(stage).isSymbolicLink()) throw new Error(`Migration staging directory is a symbolic link: ${stage}`);
    const record = readRecord(stage);
    if ((!record && source === target) || (record && (record.version !== MIGRATION_VERSION || record.source !== source || record.target !== target)) || path.dirname(path.resolve(stage)) !== path.resolve(parent)) {
      throw new Error(`Unrecognized migration staging directory: ${stage}`);
    }
    fs.renameSync(stage, `${stage}.preserved-${crypto.randomUUID()}`);
  }
  fs.mkdirSync(stage);
  const record: MigrationRecord = { version: MIGRATION_VERSION, source, target, complete: false, mappings };
  const marker = path.join(stage, BRAND_MIGRATION_MARKER);
  fs.writeFileSync(marker, JSON.stringify(record));
  const items = migrationItems(source, managed);
  progress?.startCopy(items.reduce((total, item) => total + countCopyBytes(path.join(source, item), managed, generatedSkillsDirs), 0));
  for (const item of items) {
    copyEntry(path.join(source, item), path.join(stage, item), mappings, managed, progress, generatedSkillsDirs);
  }
  // A default project is a coherent snapshot, not a collection of independent
  // files. Preserve the entire existing project at publication instead of mixing
  // its code/configuration with the legacy version (including target-only files).
  if (managed && source !== target && entryExists(target)) {
    progress?.setStep(BrandMigrationStep.Merging);
    for (const item of fs.readdirSync(target)) {
      if ((managed && TRANSIENT_ITEMS.has(item)) || item === BRAND_MIGRATION_MARKER) continue;
      const destination = path.join(stage, item);
      mergeEntry(path.join(target, item), destination, mappings, managed, generatedSkillsDirectories(target, managed));
      progress?.completeTask();
    }
  }
  progress?.setStep(BrandMigrationStep.Validating);
  validate?.(stage);
  progress?.completeTask();
  progress?.setStep(BrandMigrationStep.Publishing);
  if (source === target) {
    publishProfileDirectory(target, stage, record);
    progress?.completeTask();
    progress?.flush();
    return;
  }
  const directoryPublication = { id: crypto.randomUUID(), hadTarget: entryExists(target) };
  const previous = `${target}.before-migration-${directoryPublication.id}`;
  const hadTarget = directoryPublication.hadTarget;
  fs.writeFileSync(marker, JSON.stringify({ ...record, complete: true,
    ...(!managed ? { directoryPublication } : {}),
  }));
  if (hadTarget) fs.renameSync(target, previous);
  try {
    fs.renameSync(stage, target);
  } catch (error) {
    if (managed) {
      if (hadTarget && !entryExists(target)) fs.renameSync(previous, target);
    } else {
      recoverDirectoryPublication(source, target);
    }
    throw error;
  }
  if (hadTarget) console.log(`[BrandMigration] Preserved previous directory: ${previous}`);
  progress?.completeTask();
  progress?.flush();
}

function getDefaultProjectMapping(input: BrandMigrationInput): BrandPathMapping | null {
  if (!input.homePath || !Object.values(ProductProfileNames).some(profile => profile.data === input.appName)) return null;
  return {
    source: path.resolve(input.homePath, 'NextWork', 'project'),
    target: path.resolve(input.homePath, 'KoniKoni', 'project'),
  };
}

function migrateDefaultProject(mapping: BrandPathMapping, mappings: BrandPathMapping[], context?: MigrationProgressContext): void {
  const record = readRecord(mapping.target);
  if (record && (record.version !== MIGRATION_VERSION || !record.complete || record.source !== mapping.source || record.target !== mapping.target)) {
    throw new Error('Unrecognized default project migration record; neither project directory was changed');
  }
  migrateDirectory(mapping.source, mapping.target, mappings, false, undefined, context);
}

function hasLegacyWorkingDirectory(filePath: string, mapping: BrandPathMapping): boolean {
  const database = new Database(filePath, { readonly: true, fileMustExist: true });
  try {
    for (const { table, column } of WORKING_DIRECTORY_COLUMNS) {
      const columns = database.prepare(`PRAGMA table_info(${quoteIdentifier(table)})`).all() as { name: string }[];
      if (!columns.some(candidate => candidate.name === column)) continue;
      const identifier = quoteIdentifier(column);
      const values = database.prepare(`SELECT DISTINCT ${identifier} AS value FROM ${quoteIdentifier(table)} WHERE typeof(${identifier}) = 'text'`).all() as { value: string }[];
      if (values.some(({ value }) => remapStoredBrandValue(value, [mapping]) !== value)) return true;
    }
    return false;
  } finally {
    database.close();
  }
}

function repairDefaultProjectMigration(input: BrandMigrationInput, target: string, onProgress?: BrandMigrationProgressListener): boolean {
  const mapping = getDefaultProjectMapping(input);
  if (!mapping) return false;
  const record = readRecord(target);
  if (record && (record.version !== MIGRATION_VERSION || !record.complete || record.target !== target || !Array.isArray(record.mappings))) {
    throw new Error('Unrecognized application migration record; the current profile was not changed');
  }
  if (record?.mappings.some(previous => previous.source === mapping.source && previous.target === mapping.target)) return false;
  if (!entryExists(mapping.source) || !hasLegacyWorkingDirectory(path.join(target, input.dbFilename), mapping)) return false;
  const mappings = [...(record?.mappings ?? []), mapping];
  const context = planMigrationProgress(target, target, mapping, onProgress);
  migrateDefaultProject(mapping, mappings, context);
  migrateDirectory(target, target, mappings, true, stage => {
    if (!isSqlite(path.join(stage, input.dbFilename))) throw new Error('Repaired application database is missing');
  }, context);
  return true;
}

export function findBrandMigrationSource(input: BrandMigrationInput): string | null {
  const profile = Object.values(ProductProfileNames).find(candidate => candidate.data === input.appName);
  if (!profile) return null;
  return profile.legacy.map(name => path.resolve(input.appDataRoot, name))
    .find(directory => {
      assertMigrationDirectory(directory);
      return entryExists(path.join(directory, input.dbFilename));
    }) ?? null;
}

export function resolveMigratedBrandPath(filePath: string, userDataPath: string): string {
  try {
    const record = readRecord(userDataPath);
    if (!record?.complete || record.version !== MIGRATION_VERSION || record.target !== path.resolve(userDataPath) || !Array.isArray(record.mappings)) return filePath;
    const mapped = remapBrandPath(filePath, record.mappings);
    return mapped !== filePath && fs.existsSync(mapped) ? mapped : filePath;
  } catch {
    return filePath;
  }
}

export function migrateBrandUserData(input: BrandMigrationInput, onProgress?: BrandMigrationProgressListener): typeof BrandMigrationStatus[keyof typeof BrandMigrationStatus] {
  const target = path.resolve(input.appDataRoot, input.appName);
  assertMigrationDirectory(target);
  // Recover a project publication even if the legacy project was moved/deleted
  // after the interruption, or the current profile no longer needs path repair.
  const projectMapping = getDefaultProjectMapping(input);
  if (projectMapping) recoverDirectoryPublication(projectMapping.source, projectMapping.target);
  recoverProfilePublication(target);
  if (entryExists(path.join(target, input.dbFilename))) {
    if (!isSqlite(path.join(target, input.dbFilename))) throw new Error('The existing KoniKoni database is invalid; neither data directory was changed');
    const repaired = repairDefaultProjectMigration(input, target, onProgress);
    // 【2026-12-09】已经迁移过的安装：启动时把技能自进化的扫描进度接到新目录名上。
    // 第一版迁移漏了这一步，升级后进化工坊的「已审阅」会从原来的数值变成 0。
    repairMigratedSkillScanState(target);
    return repaired ? BrandMigrationStatus.Repaired : BrandMigrationStatus.Existing;
  }
  const source = findBrandMigrationSource(input);
  if (!source) return BrandMigrationStatus.Fresh;
  assertMigrationDirectory(source);
  if (!isSqlite(path.join(source, input.dbFilename))) throw new Error('Legacy application database is not a valid SQLite file');
  // A previous bootstrap could create Chromium state before migration, then fail.
  // Only retire a known interrupted attempt containing *no* application data.
  // Preserve the entire directory; never discard Local State or unknown conflicts.
  const interrupted = readRecord(target + STAGING_SUFFIX);
  if (entryExists(target) && !fs.lstatSync(target).isSymbolicLink()
    && interrupted?.version === MIGRATION_VERSION && interrupted.source === source && interrupted.target === target && !interrupted.complete
    && fs.existsSync(path.join(target, 'Local State'))
    && fs.readdirSync(target).every(item => CHROMIUM_PROFILE_ITEMS.has(item) || TRANSIENT_ITEMS.has(item))) {
    fs.renameSync(target, target + '.bootstrap-preserved-' + crypto.randomUUID());
  }
  const mappings: BrandPathMapping[] = [{ source, target }];
  const project = projectMapping && entryExists(projectMapping.source) ? projectMapping : null;
  const context = planMigrationProgress(source, target, project, onProgress);
  if (project) {
    mappings.push(project);
    migrateDefaultProject(project, mappings, context);
  }
  migrateDirectory(source, target, mappings, true, stage => {
    if (!isSqlite(path.join(stage, input.dbFilename))) throw new Error('Migrated application database is missing');
  }, context);
  // 【2026-12-09】刚迁移完：同样把技能自进化的扫描进度接到新目录名上（见下方函数说明）。
  repairMigratedSkillScanState(target);
  return BrandMigrationStatus.Migrated;
}

/**
 * 【2026-12-09】把技能自进化的扫描进度，从「按旧目录名算出来的键」接到「按新目录名算出来的键」上。
 *
 * 现象（Mac 测试机，1.2.4）：迁移到 `KoniKoniTest` 之后，进化工坊显示「已审阅 0 个会话」，
 * 迁移前是 22。原因与做法见 brandMigrationSkillScanState.ts。
 *
 * 这里只负责找到迁移记录与引擎库，再把活交给它：
 * - 没有迁移记录（全新安装）⇒ 不处理；
 * - 引擎库还不存在（引擎还没启动过）⇒ 不处理，下次启动再试；
 * - 任何出错都只记一条日志，绝不影响应用启动。
 */
function repairMigratedSkillScanState(target: string): void {
  try {
    const record = readRecord(target);
    if (!record?.complete || !Array.isArray(record.mappings) || record.mappings.length === 0) return;
    const engineDbPath = path.join(target, OPENCLAW_ENGINE_HOME_DIRNAME, 'state', 'state', 'openclaw.sqlite');
    if (!isSqlite(engineDbPath)) return;
    const database = new Database(engineDbPath);
    try {
      const result = repairMigratedSkillScanStateKeys({ database, mappings: record.mappings });
      if (result && result.stale > 0) {
        console.log(
          `[BrandMigration] skill scan state rekeyed: stale=${result.stale} renamed=${result.renamed} merged=${result.merged} staleDiscarded=${result.staleDiscarded}`,
        );
      }
    } finally {
      database.close();
    }
  } catch (error) {
    console.warn('[BrandMigration] failed to rekey skill scan state (non-fatal):', error);
  }
}
