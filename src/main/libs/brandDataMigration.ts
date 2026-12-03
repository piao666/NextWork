import Database from 'better-sqlite3';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

import { BRAND_MIGRATION_MARKER } from '../../shared/branding/migration';
import { ProductProfileNames } from '../../shared/branding/product';
import { CHROMIUM_PROFILE_ITEMS } from './brandBrowserSession';
import { type BrandPathMapping, remapBrandPath, remapStoredBrandValue } from './brandMigrationPaths';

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
}

function isSqlite(filePath: string): boolean {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return false;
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

function copyEntry(source: string, target: string, mappings: BrandPathMapping[], managed: boolean): void {
  const stat = fs.lstatSync(source);
  if (stat.isSymbolicLink()) {
    const absolute = path.resolve(path.dirname(source), fs.readlinkSync(source));
    const remapped = remapBrandPath(absolute, mappings);
    fs.symlinkSync(remapped, target, fs.statSync(source).isDirectory() ? 'junction' : 'file');
    return;
  }
  if (stat.isDirectory()) {
    fs.mkdirSync(target, { recursive: true });
    const childManaged = managed && !/^workspace(?:-|$)/.test(path.basename(source));
    for (const item of fs.readdirSync(source)) {
      const sourceItem = path.join(source, item);
      if (childManaged && /(?:-wal|-shm)$/.test(item) && isSqlite(sourceItem.replace(/-(?:wal|shm)$/, ''))) continue;
      copyEntry(sourceItem, path.join(target, item), mappings, childManaged);
    }
    return;
  }
  if (!stat.isFile()) throw new Error(`Unsupported migration entry: ${source}`);
  if (managed && isSqlite(source)) {
    const database = new Database(source, { readonly: true, fileMustExist: true });
    try {
      database.prepare('VACUUM INTO ?').run(target);
    } finally {
      database.close();
    }
    rewriteDatabase(target, mappings);
  } else if (managed && path.extname(source) === '.json') {
    const value = fs.readFileSync(source, 'utf8');
    fs.writeFileSync(target, remapStoredBrandValue(value, mappings), { mode: stat.mode });
  } else {
    fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
  }
}

function mergeEntry(source: string, target: string, mappings: BrandPathMapping[], managed: boolean): void {
  if (!fs.existsSync(target)) {
    copyEntry(source, target, mappings, managed);
    return;
  }
  const sourceStat = fs.lstatSync(source);
  const targetStat = fs.lstatSync(target);
  if (sourceStat.isDirectory() && targetStat.isDirectory()) {
    for (const item of fs.readdirSync(source)) mergeEntry(path.join(source, item), path.join(target, item), mappings, managed);
    return;
  }
  if (sourceStat.isFile() && targetStat.isFile() && sourceStat.size === targetStat.size
    && fs.readFileSync(source).equals(fs.readFileSync(target))) return;
  throw new Error(`Both data directories contain different versions of ${path.basename(source)}; neither was overwritten`);
}

function readRecord(directory: string): MigrationRecord | null {
  const marker = path.join(directory, BRAND_MIGRATION_MARKER);
  if (!fs.existsSync(marker)) return null;
  return JSON.parse(fs.readFileSync(marker, 'utf8')) as MigrationRecord;
}

function estimateBytes(source: string): number {
  const stat = fs.lstatSync(source);
  if (stat.isSymbolicLink()) return 0;
  if (!stat.isDirectory()) return stat.size;
  return fs.readdirSync(source).reduce((total, item) => total + estimateBytes(path.join(source, item)), 0);
}

function recoverProfilePublication(target: string): void {
  const stage = `${target}${STAGING_SUFFIX}`;
  if (!fs.existsSync(stage)) return;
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
  if ((fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink())
    || (fs.existsSync(previous) && fs.lstatSync(previous).isSymbolicLink())) {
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
    if (!fs.existsSync(stagedItem)) fs.renameSync(targetItem, stagedItem);
    if (fs.existsSync(previousItem)) {
      if (fs.existsSync(targetItem)) throw new Error(`Migration rollback conflict: ${targetItem}`);
      fs.renameSync(previousItem, targetItem);
    }
  }
  for (const item of publication.retiredItems) {
    const previousItem = path.join(previous, item);
    const targetItem = path.join(target, item);
    if (fs.existsSync(previousItem)) {
      if (fs.existsSync(targetItem)) throw new Error(`Migration rollback conflict: ${targetItem}`);
      fs.renameSync(previousItem, targetItem);
    }
  }
  fs.writeFileSync(path.join(stage, BRAND_MIGRATION_MARKER), JSON.stringify({ ...record, publication: undefined }));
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
      if (fs.existsSync(targetItem)) fs.renameSync(targetItem, path.join(previous, item));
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

function migrateDirectory(source: string, target: string, mappings: BrandPathMapping[], managed: boolean, validate?: (stage: string) => void): void {
  if (fs.lstatSync(source).isSymbolicLink() || (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink())) {
    throw new Error('Migration roots must be ordinary directories, not symbolic links');
  }
  const stage = `${target}${STAGING_SUFFIX}`;
  const parent = path.dirname(target);
  fs.mkdirSync(parent, { recursive: true });
  const disk = fs.statfsSync(parent);
  if (disk.bavail * disk.bsize < estimateBytes(source) + 64 * 1024 * 1024) {
    throw new Error(`Not enough free space to migrate ${source}`);
  }
  if (fs.existsSync(stage)) {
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
  for (const item of fs.readdirSync(source)) {
    if ((managed && TRANSIENT_ITEMS.has(item)) || item === BRAND_MIGRATION_MARKER) continue;
    const sourceItem = path.join(source, item);
    if (managed && /(?:-wal|-shm)$/.test(item) && isSqlite(sourceItem.replace(/-(?:wal|shm)$/, ''))) continue;
    copyEntry(sourceItem, path.join(stage, item), mappings, managed);
  }
  if (source !== target && fs.existsSync(target)) {
    for (const item of fs.readdirSync(target)) {
      if ((managed && TRANSIENT_ITEMS.has(item)) || item === BRAND_MIGRATION_MARKER) continue;
      const destination = path.join(stage, item);
      mergeEntry(path.join(target, item), destination, mappings, managed);
    }
  }
  validate?.(stage);
  if (source === target) {
    publishProfileDirectory(target, stage, record);
    return;
  }
  fs.writeFileSync(marker, JSON.stringify({ ...record, complete: true }));
  const previous = `${target}.before-migration-${crypto.randomUUID()}`;
  const hadTarget = fs.existsSync(target);
  if (hadTarget) fs.renameSync(target, previous);
  try {
    fs.renameSync(stage, target);
  } catch (error) {
    if (hadTarget && !fs.existsSync(target)) fs.renameSync(previous, target);
    throw error;
  }
}

function getDefaultProjectMapping(input: BrandMigrationInput): BrandPathMapping | null {
  if (!input.homePath || !Object.values(ProductProfileNames).some(profile => profile.data === input.appName)) return null;
  return {
    source: path.resolve(input.homePath, 'NextWork', 'project'),
    target: path.resolve(input.homePath, 'KoniKoni', 'project'),
  };
}

function migrateDefaultProject(mapping: BrandPathMapping, mappings: BrandPathMapping[]): void {
  const record = readRecord(mapping.target);
  if (record && (record.version !== MIGRATION_VERSION || !record.complete || record.source !== mapping.source || record.target !== mapping.target)) {
    throw new Error('Unrecognized default project migration record; neither project directory was changed');
  }
  migrateDirectory(mapping.source, mapping.target, mappings, false);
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

function repairDefaultProjectMigration(input: BrandMigrationInput, target: string): boolean {
  const mapping = getDefaultProjectMapping(input);
  if (!mapping) return false;
  const record = readRecord(target);
  if (record && (record.version !== MIGRATION_VERSION || !record.complete || record.target !== target || !Array.isArray(record.mappings))) {
    throw new Error('Unrecognized application migration record; the current profile was not changed');
  }
  if (record?.mappings.some(previous => previous.source === mapping.source && previous.target === mapping.target)) return false;
  if (!fs.existsSync(mapping.source) || !hasLegacyWorkingDirectory(path.join(target, input.dbFilename), mapping)) return false;
  const mappings = [...(record?.mappings ?? []), mapping];
  migrateDefaultProject(mapping, mappings);
  migrateDirectory(target, target, mappings, true, stage => {
    if (!isSqlite(path.join(stage, input.dbFilename))) throw new Error('Repaired application database is missing');
  });
  return true;
}

export function findBrandMigrationSource(input: BrandMigrationInput): string | null {
  const profile = Object.values(ProductProfileNames).find(candidate => candidate.data === input.appName);
  if (!profile) return null;
  return profile.legacy.map(name => path.resolve(input.appDataRoot, name))
    .find(directory => fs.existsSync(path.join(directory, input.dbFilename))) ?? null;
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

export function migrateBrandUserData(input: BrandMigrationInput): typeof BrandMigrationStatus[keyof typeof BrandMigrationStatus] {
  const target = path.resolve(input.appDataRoot, input.appName);
  recoverProfilePublication(target);
  if (fs.existsSync(path.join(target, input.dbFilename))) {
    if (!isSqlite(path.join(target, input.dbFilename))) throw new Error('The existing KoniKoni database is invalid; neither data directory was changed');
    return repairDefaultProjectMigration(input, target) ? BrandMigrationStatus.Repaired : BrandMigrationStatus.Existing;
  }
  const source = findBrandMigrationSource(input);
  if (!source) return BrandMigrationStatus.Fresh;
  if (!isSqlite(path.join(source, input.dbFilename))) throw new Error('Legacy application database is not a valid SQLite file');
  // A previous bootstrap could create Chromium state before migration, then fail.
  // Only retire a known interrupted attempt containing *no* application data.
  // Preserve the entire directory; never discard Local State or unknown conflicts.
  const interrupted = readRecord(target + STAGING_SUFFIX);
  if (fs.existsSync(target) && !fs.lstatSync(target).isSymbolicLink()
    && interrupted?.version === MIGRATION_VERSION && interrupted.source === source && interrupted.target === target && !interrupted.complete
    && fs.existsSync(path.join(target, 'Local State'))
    && fs.readdirSync(target).every(item => CHROMIUM_PROFILE_ITEMS.has(item) || TRANSIENT_ITEMS.has(item))) {
    fs.renameSync(target, target + '.bootstrap-preserved-' + crypto.randomUUID());
  }
  const mappings: BrandPathMapping[] = [{ source, target }];
  const projectMapping = getDefaultProjectMapping(input);
  if (projectMapping && fs.existsSync(projectMapping.source)) {
    mappings.push(projectMapping);
    migrateDefaultProject(projectMapping, mappings);
  }
  migrateDirectory(source, target, mappings, true, stage => {
    if (!isSqlite(path.join(stage, input.dbFilename))) throw new Error('Migrated application database is missing');
  });
  return BrandMigrationStatus.Migrated;
}
