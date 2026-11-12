import fs from 'fs';
import path from 'path';

import Database from 'better-sqlite3';

import { runProcess, type LegacyCronMigrationRunner } from './openclawCronLegacyMigration';
import { safelyReplaceTextFileSync } from './safeFileReplace';

// Cross-home adoption of the 6.1-era OpenClaw home (`<userData>/openclaw`) into
// the isolated 8.1 home (`<userData>/openclaw-8.1`).
//
// Why this exists: the 8.1 runtime moved to its own home dir (see the baseDir
// comment in openclawEngineManager.ts) because the two generations' shared
// state SQLite schemas are incompatible (user_version 1 vs 15). That split is
// correct, but every migration that ships with the app targets the NEW home
// only — `migrateLegacyCronStorageWithDoctor`, `migrateLegacySessionStorageWithDoctor`
// and `migrateAllFtsOnlyMemoryIndexes` all take `this.stateDir`. The old home
// was copied to `<userData>/openclaw` by userDataMigration and then sat there
// unread. Users upgrading from 1.0 therefore saw their cron jobs, IM pairings,
// inbound queues, plugin state and MCP OAuth credentials vanish.
//
// The approach is "put the old data in front of the engine's own migrations"
// rather than reimplementing them:
//
//   1. Copy the file-shaped assets (agent JSONL transcripts, cron run logs,
//      memory index, device identity, workspaces) into the new home. The
//      existing session/cron/memory doctors then pick them up on their normal
//      startup pass, because they scan `<stateDir>/agents/*/sessions/...`.
//   2. Merge the shared state SQLite. Its schema may be 1 (a pure 1.0 user) or
//      already 15 (a user who ran a pre-2026-09-14 0.3.4, which still used the
//      old home). A schema-1 database is first upgraded by the engine's own
//      `doctor --fix` inside a staging copy, so the app never has to map the
//      ~60 legacy cron columns the 8.1 schema no longer has.
//   3. Rewrite embedded absolute paths. `cron_jobs.store_key` is
//      `path.resolve(<stateDir>/cron/jobs.json)` and the engine filters rows by
//      it, so rows carried over verbatim stay invisible forever. This is the
//      single most important transform in this module.
//
// Safety properties:
// - The old home is opened read-only and never written to.
// - A marker file makes the whole thing run at most once per home pair; a hard
//   error leaves no marker so the next app boot retries.
// - Nothing is ever overwritten: asset copies skip existing destinations, and
//   the SQLite merge is `INSERT OR IGNORE` against primary keys, so cron jobs
//   the user created in the new app always win over old ones.
// - Never throws: failures are logged and reported so the gateway still starts.

const MIGRATION_MARKER_FILENAME = '.adopted-from-legacy-home.json';
const LEGACY_HOME_DIRNAME = 'openclaw';
const EXPECTED_NEW_HOME_DIRNAME = 'openclaw-8.1';
const STAGING_DIRNAME = '.legacy-adoption';
const LEGACY_DB_RELATIVE_PATH = path.join('state', 'state', 'openclaw.sqlite');
const LEGACY_DB_SIDECAR_SUFFIXES = ['-wal'];
const DOCTOR_TIMEOUT_MS = 180_000;
// The 8.1 shared state schema. `doctor --fix` is only needed below this.
const TARGET_SCHEMA_VERSION = 15;
const LOG_TAIL_LIMIT = 2_000;

// Directories under the old home's `state/` that carry user data rather than
// engine-generated transients. `workspace-*` is enumerated separately because
// it holds one workspace per agent.
//
// `identity` is deliberately ABSENT. The engine stores the canonical device
// identity in the `device_identities` table and aborts startup when a legacy
// `state/identity/device.json` disagrees with it:
//   "Failed migrating legacy device identity: canonical SQLite device identity
//    differs from the legacy identity" -> "startup migrations did not complete
//    cleanly; refusing to report the gateway ready"
// Verified for real on 2026-09-20 against a 1.0-era home. Device identity is
// per-home state that the engine regenerates on demand, not user content.
const ASSET_STATE_DIRNAMES = ['agents', 'cron', 'memory', 'canvas'];
const ASSET_STATE_DIRNAME_PREFIXES = ['workspace-'];

// Files outside `state/` worth carrying over. Deliberately excludes
// openclaw.json / openclaw.json.last-good: the config schema differs between
// generations and the app re-issues its own config on every start, so importing
// a 6.1 config would risk the gateway refusing to boot.
const ASSET_HOME_FILE_RELATIVE_PATHS = [path.join('.openclaw', 'exec-approvals.json')];

// Tables whose `store_key` is unconditionally normalized to the new home. The
// engine only ever queries cron state by the store key it computes itself, so
// every carried-over row has to be re-pointed regardless of which home path it
// originally came from (it may even name a pre-NextWork home).
//
// `cron_job_runtime_authorities` matters as much as `cron_jobs` does: it holds
// the per-job tool-authorization grants and is keyed by the same
// (store_key, job_id). Leaving its key pointing at the old home means the
// engine cannot find the grant for a job it can see, so the user is asked to
// re-authorize sensitive tools that they already approved.
const CRON_STORE_KEY_TABLES = [
  'cron_jobs',
  'cron_run_receipts',
  'cron_run_logs',
  'cron_job_runtime_authorities',
];

// Never merged. These hold schema versions, migration checkpoints, leases and
// transient gateway state — importing them would either make the engine believe
// migrations already ran (the build-info.json / checkpoint class of bug), or
// resurrect a stale lock.
const BLACKLIST_TABLES = new Set([
  'schema_meta',
  'migration_runs',
  'migration_sources',
  'state_leases',
  'agent_database_leases',
  'gateway_boot_lifecycle',
  'gateway_restart_handoff',
  'gateway_restart_intent',
  'gateway_restart_sentinel',
  'config_machine_state',
  'config_revision_keys',
  // Per-config-path health snapshots (last-known-good JSON, observed
  // signatures). `config_path` is this table's PRIMARY KEY, so carrying it over
  // makes rewriteStoredHomePaths collide two legacy rows onto the same new
  // path and abort the whole adoption with
  // `UNIQUE constraint failed: config_health_entries.config_path` — on every
  // boot, forever, because the failed run writes no marker (2026-09-29).
  // Like the two entries above it this is runtime state bound to the OLD home:
  // the value is a cache keyed by a path that is about to change, and the
  // engine re-seeds one row per config path on demand.
  'config_health_entries',
  'cron_job_scratch',
  'diagnostic_events',
  // Outbound message retry queue. Carrying these over makes the new app
  // re-deliver messages the user's old home had already queued — visible,
  // unwanted messages sent on the user's behalf. Losing an unsent queue is the
  // strictly better failure.
  'delivery_queue_entries',
]);

// Legacy tables that no longer exist in the new schema, but that the ENGINE
// itself knows how to consume. The generic merge path is "same name across both
// databases", so a table the new schema retired is invisible to it and its rows
// are dropped without a trace — even though the engine ships a migration that
// would happily import them.
//
// `cron_run_logs` is the whole list today, and it is not hypothetical: the
// engine runs `migrateLegacyCronRunLogsToTaskRuns` unconditionally inside its
// state schema transaction, which moves every row into the unified `task_runs`
// ledger and then drops the table. It only fires when the table is present
// (`hasLegacyCronRunLogs`), and the engine deliberately disables its schema
// fast-path when it finds one. Skipping it during adoption therefore loses the
// user's entire cron run history: the run history lives in this table in the
// legacy home, while the new home has no such table at all.
//
// Everything else in the legacy-only set stays out on purpose. Those are
// retired tables the new schema dropped deliberately; recreating them risks
// tripping the canonical-schema assertions the engine runs at startup.
const ENGINE_CONSUMED_RETIRED_TABLES = new Set(['cron_run_logs']);

// The subset of the blacklist that records THIS database's schema history
// rather than runtime state. A seeded (not merged) database is a direct
// continuation of the legacy one — same lineage, same schema — so its history
// must stay or the engine would think migrations had never run. Everything
// else in the blacklist describes runtime state bound to the OLD home path and
// is cleared before seeding.
const SCHEMA_HISTORY_TABLES = new Set(['schema_meta', 'migration_runs', 'migration_sources']);

// Runtime state that must not survive the home rename even on the seeding path.
const TRANSIENT_STATE_TABLES = [...BLACKLIST_TABLES].filter((table) => !SCHEMA_HISTORY_TABLES.has(table));

export const LegacyHomeAdoptionStatus = {
  NotNeeded: 'not_needed',
  Adopted: 'adopted',
  Failed: 'failed',
} as const;

export type LegacyHomeAdoptionStatus =
  typeof LegacyHomeAdoptionStatus[keyof typeof LegacyHomeAdoptionStatus];

export type LegacyHomeAdoptionResult =
  | { status: typeof LegacyHomeAdoptionStatus.NotNeeded; reason: string }
  | {
      status: typeof LegacyHomeAdoptionStatus.Adopted;
      copiedFiles: number;
      mergedTables: number;
      mergedRows: number;
      pathRewrites: number;
      upgradedWithDoctor: boolean;
    }
  | { status: typeof LegacyHomeAdoptionStatus.Failed; error: string };

function tailLog(text: string): string {
  const trimmed = text.trim();
  return trimmed.length <= LOG_TAIL_LIMIT ? trimmed : trimmed.slice(-LOG_TAIL_LIMIT);
}

function resolveDefaultNewHome(userDataPath: string): string {
  return path.resolve(path.join(userDataPath, EXPECTED_NEW_HOME_DIRNAME));
}

export function resolveLegacyOpenClawHome(userDataPath: string): string {
  return path.resolve(path.join(userDataPath, LEGACY_HOME_DIRNAME));
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function quoteLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function listTables(db: Database.Database): string[] {
  return (db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all() as Array<{ name: string }>).map((row) => row.name);
}

function listTableColumns(db: Database.Database, table: string, schema = 'main'): Array<{ name: string; type: string }> {
  return db
    .prepare('SELECT name, type FROM pragma_table_info(?, ?)')
    .all(table, schema) as Array<{ name: string; type: string }>;
}

function readUserVersion(dbPath: string): number {
  const db = new Database(dbPath);
  try {
    const row = db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined;
    return typeof row?.user_version === 'number' ? row.user_version : 0;
  } finally {
    db.close();
  }
}

// Retired workspace setup state, relative to a workspace root. The engine
// fail-closes on the mere PRESENCE of either name on EVERY agent turn:
//   "Legacy workspace setup state requires migration for <workspace>; run
//    openclaw doctor --fix."
// It never writes them — only its own migration code removes them — so a file
// at one of these paths can only be the leftover of a home that never migrated.
// Verified for real on 2026-09-20: copying `.openclaw/workspace-state.json` out
// of a 1.0-era workspace left the new app unable to answer a single message.
const RETIRED_WORKSPACE_STATE_RELATIVE_PATHS = new Set([
  'openclaw-workspace-state.json',
  path.join('.openclaw', 'workspace-state.json'),
]);

// OpenClaw-owned directory of per-workspace migration proofs. Its files are
// named after the hash of the workspace path they certify, so everything in it
// is dead on arrival in a renamed home — the engine looks up the NEW path's
// hash — and `.attested` markers are presence-checked owned state besides.
const LEGACY_WORKSPACE_ATTESTATION_DIRNAME = 'workspace-attestations';
const SKIPPED_ASSET_DIRNAMES = new Set([LEGACY_WORKSPACE_ATTESTATION_DIRNAME]);

const SKIPPED_ASSET_SUFFIXES = ['.migrated', '.attested', '.doctor-importing'];

function isSkippedAssetEntry(entry: fs.Dirent, relativeDir: string): boolean {
  if (entry.isSymbolicLink()) return true;
  const relativePath = relativeDir === '' ? entry.name : path.join(relativeDir, entry.name);
  if (RETIRED_WORKSPACE_STATE_RELATIVE_PATHS.has(relativePath)) return true;
  if (entry.isDirectory()) return SKIPPED_ASSET_DIRNAMES.has(entry.name);
  // `*.migrated` are archives the engine already consumed (e.g.
  // cron/jobs.json.migrated); carrying them over only re-triggers
  // legacy-detection heuristics.
  return SKIPPED_ASSET_SUFFIXES.some((suffix) => entry.name.endsWith(suffix));
}

/**
 * Recursive copy that never overwrites an existing destination and never
 * follows symlinks/junctions (Windows dev homes contain junctions that point
 * outside the home).
 */
function copyTree(srcDir: string, dstDir: string, counter: { files: number }, relativeDir = ''): void {
  // Directories are created lazily: a subtree whose every entry is skipped must
  // not leave an empty directory behind in the new home.
  let createdDst = false;
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (isSkippedAssetEntry(entry, relativeDir)) continue;
    const childRelativeDir = relativeDir === '' ? entry.name : path.join(relativeDir, entry.name);
    const src = path.join(srcDir, entry.name);
    const dst = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyTree(src, dst, counter, childRelativeDir);
    } else if (entry.isFile()) {
      if (fs.existsSync(dst)) continue;
      if (!createdDst) {
        fs.mkdirSync(dstDir, { recursive: true });
        createdDst = true;
      }
      fs.copyFileSync(src, dst);
      counter.files += 1;
    }
  }
}

function copyLegacyHomeAssets(legacyHomeDir: string, newHomeDir: string): number {
  const counter = { files: 0 };
  const legacyStateDir = path.join(legacyHomeDir, 'state');
  const newStateDir = path.join(newHomeDir, 'state');

  const stateDirNames = [...ASSET_STATE_DIRNAMES];
  try {
    for (const entry of fs.readdirSync(legacyStateDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      if (!ASSET_STATE_DIRNAME_PREFIXES.some((prefix) => entry.name.startsWith(prefix))) continue;
      if (!stateDirNames.includes(entry.name)) stateDirNames.push(entry.name);
    }
  } catch {
    // No state dir in the old home — the per-name existence checks below no-op.
  }

  for (const name of stateDirNames) {
    const src = path.join(legacyStateDir, name);
    if (!fs.existsSync(src)) continue;
    copyTree(src, path.join(newStateDir, name), counter);
  }

  for (const relativePath of ASSET_HOME_FILE_RELATIVE_PATHS) {
    const src = path.join(legacyHomeDir, relativePath);
    if (!fs.existsSync(src)) continue;
    const dst = path.join(newHomeDir, relativePath);
    if (fs.existsSync(dst)) continue;
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    counter.files += 1;
  }

  return counter.files;
}

/**
 * Prefixes a carried-over row may use to name the old home. Besides the current
 * userData's own `openclaw` dir (the copy userDataMigration makes), rows written
 * before the NextClaw→NextWork rename still name the NextClaw home, because a
 * directory copy does not rewrite what is already inside the database.
 */
function buildLegacyHomePrefixes(userDataPath: string, legacyHomeDir: string): string[] {
  const prefixes = new Set<string>([path.resolve(legacyHomeDir)]);
  const appDataRoot = path.dirname(path.resolve(userDataPath));
  prefixes.add(path.resolve(path.join(appDataRoot, 'NextClaw', LEGACY_HOME_DIRNAME)));
  return [...prefixes];
}

/**
 * Points every cron store partition at the new home's `cron/jobs.json`.
 *
 * Cron rows are normalized unconditionally rather than by prefix: the engine
 * computes the store key itself (`path.resolve(<stateDir>/cron/jobs.json)`) and
 * `cron.runs` filters run history by it, so any other value is invisible no
 * matter how close it looks. Matching on the value instead of rewriting
 * conditionally is what makes the call idempotent — it runs both before and
 * after the engine doctor.
 */
function normalizeCronStoreKeys(db: Database.Database, newStateDir: string): number {
  const cronStoreKey = path.resolve(path.join(newStateDir, 'cron', 'jobs.json'));
  const tables = listTables(db);
  let rewrites = 0;
  for (const table of CRON_STORE_KEY_TABLES) {
    if (!tables.includes(table)) continue;
    if (!listTableColumns(db, table).some((column) => column.name === 'store_key')) continue;
    const info = db
      .prepare(`UPDATE ${quoteIdent(table)} SET store_key = ? WHERE store_key IS NOT ?`)
      .run(cronStoreKey, cronStoreKey);
    rewrites += info.changes;
  }
  return rewrites;
}

/**
 * Re-points every absolute home path stored inside the staging database at the
 * new home. Returns the number of updated values.
 */
function rewriteStoredHomePaths(params: {
  db: Database.Database;
  legacyPrefixes: string[];
  newHomeDir: string;
  newStateDir: string;
}): number {
  const { db, legacyPrefixes, newHomeDir, newStateDir } = params;
  let rewrites = 0;
  const tables = listTables(db);
  const newPrefix = path.resolve(newHomeDir);
  // A prefix that already equals the new home is a no-op; dropping it up front
  // also keeps a value that points at the new home from being rewritten twice.
  const legacyPrefixesToReplace = legacyPrefixes
    .map((prefix) => path.resolve(prefix))
    .filter((prefix) => prefix !== newPrefix);

  rewrites += normalizeCronStoreKeys(db, newStateDir);

  for (const table of tables) {
    if (BLACKLIST_TABLES.has(table) || CRON_STORE_KEY_TABLES.includes(table)) continue;
    for (const column of listTableColumns(db, table)) {
      if (!/TEXT/i.test(column.type)) continue;
      for (const legacyPrefix of legacyPrefixesToReplace) {
        // substr-based comparison rather than LIKE: Windows paths contain `_`
        // and `%` is a LIKE wildcard, and no ESCAPE clause is needed here.
        // The trailing NOT-prefix guard keeps a value that already points at
        // the new home from being rewritten a second time.
        const info = db
          .prepare(
            `UPDATE ${quoteIdent(table)} SET ${quoteIdent(column.name)} = ? || substr(${quoteIdent(column.name)}, ?)`
            + ` WHERE substr(${quoteIdent(column.name)}, 1, ?) = ? COLLATE NOCASE`
            + ` AND substr(${quoteIdent(column.name)}, 1, ?) <> ? COLLATE NOCASE`,
          )
          .run(
            newPrefix,
            legacyPrefix.length + 1,
            legacyPrefix.length,
            legacyPrefix,
            newPrefix.length,
            newPrefix,
          );
        rewrites += info.changes;
      }
    }
  }

  return rewrites;
}

/**
 * Empties the runtime-state tables that must not survive the home rename even
 * on the seeding path. Returns how many of them actually held rows, so the log
 * carries evidence rather than a silent no-op.
 */
function clearTransientStateTables(db: Database.Database): number {
  const present = new Set(listTables(db));
  let cleared = 0;
  for (const table of TRANSIENT_STATE_TABLES) {
    if (!present.has(table)) continue;
    const info = db.prepare(`DELETE FROM ${quoteIdent(table)}`).run();
    if (info.changes > 0) cleared += 1;
  }
  return cleared;
}

/**
 * Recreates a source-only table in the target database from its original DDL.
 *
 * `CREATE TABLE ... AS SELECT` is deliberately not used: it recreates the
 * columns but drops the constraints, and the composite primary key
 * (store_key, job_id, seq) is precisely what makes the caller's
 * `INSERT OR IGNORE` idempotent — without it a second launch would duplicate
 * every carried-over row. Indexes are not copied either: the engine drops them
 * with `IF EXISTS` immediately before dropping the table.
 */
function recreateTargetTableFromSource(db: Database.Database, table: string): boolean {
  const row = db
    .prepare("SELECT sql FROM main.sqlite_master WHERE type = 'table' AND name = ?")
    .get(table) as { sql: string | null } | undefined;
  const ddl = row?.sql?.trim();
  if (!ddl) return false;

  // Only the declared name is rewritten, by anchored position. A global string
  // substitution would also hit same-named references inside the DDL body
  // (constraints, generated columns) that must keep pointing at themselves.
  const qualified = ddl.replace(
    /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"[^"]+"|\[[^\]]+\]|`[^`]+`|[\w$]+)/i,
    `CREATE TABLE target.${quoteIdent(table)}`,
  );
  db.exec(qualified);
  return true;
}

function mergeStagingIntoExistingTarget(db: Database.Database, targetDbPath: string): { tables: number; rows: number } {
  db.prepare('ATTACH DATABASE ? AS target').run(targetDbPath);
  let tables = 0;
  let rows = 0;
  try {
    const targetTables = new Set(
      (db.prepare("SELECT name FROM target.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .all() as Array<{ name: string }>).map((row) => row.name),
    );

    for (const table of listTables(db)) {
      if (BLACKLIST_TABLES.has(table)) continue;
      if (!targetTables.has(table)) {
        // The new schema retired this table. Only the ones the engine consumes
        // itself get carried over — see ENGINE_CONSUMED_RETIRED_TABLES.
        if (!ENGINE_CONSUMED_RETIRED_TABLES.has(table)) continue;
        if (!recreateTargetTableFromSource(db, table)) continue;
        targetTables.add(table);
      }
      const targetColumns = new Set(listTableColumns(db, table, 'target').map((column) => column.name));
      const sharedColumns = listTableColumns(db, table)
        .filter((column) => targetColumns.has(column.name))
        .map((column) => column.name);
      if (sharedColumns.length === 0) continue;

      const columnList = sharedColumns.map(quoteIdent).join(', ');
      const info = db
        .prepare(
          `INSERT OR IGNORE INTO target.${quoteIdent(table)} (${columnList})`
          + ` SELECT ${columnList} FROM main.${quoteIdent(table)}`,
        )
        .run();
      if (info.changes > 0) {
        tables += 1;
        rows += info.changes;
      }
    }
  } finally {
    db.exec('DETACH DATABASE target');
  }
  return { tables, rows };
}

async function mergeLegacyStateDatabase(params: {
  legacyHomeDir: string;
  newHomeDir: string;
  userDataPath: string;
  runtimeRoot: string;
  electronNodeRuntimePath: string;
  env: NodeJS.ProcessEnv;
  runner: LegacyCronMigrationRunner;
}): Promise<{ mergedTables: number; mergedRows: number; pathRewrites: number; upgradedWithDoctor: boolean }> {
  const legacyDbPath = path.join(params.legacyHomeDir, LEGACY_DB_RELATIVE_PATH);
  if (!fs.existsSync(legacyDbPath)) {
    return { mergedTables: 0, mergedRows: 0, pathRewrites: 0, upgradedWithDoctor: false };
  }

  const newDbPath = path.join(params.newHomeDir, LEGACY_DB_RELATIVE_PATH);
  const newStateDir = path.join(params.newHomeDir, 'state');
  const stagingRoot = path.join(params.newHomeDir, STAGING_DIRNAME);
  const stagingHome = path.join(stagingRoot, 'home');
  const stagingStateDir = path.join(stagingHome, 'state');
  const stagingDbPath = path.join(stagingStateDir, 'state', 'openclaw.sqlite');

  // Always work on a copy: the old home is never written to, and `doctor --fix`
  // rewrites the database it is pointed at.
  fs.rmSync(stagingRoot, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(stagingDbPath), { recursive: true });
  fs.copyFileSync(legacyDbPath, stagingDbPath);
  for (const suffix of LEGACY_DB_SIDECAR_SUFFIXES) {
    const sidecar = `${legacyDbPath}${suffix}`;
    // The old home may hold uncheckpointed rows in its -wal (an engine killed
    // without a clean close). The -shm is deliberately not copied: SQLite
    // rebuilds that index from the wal on open.
    if (fs.existsSync(sidecar)) fs.copyFileSync(sidecar, `${stagingDbPath}${suffix}`);
  }

  const sourceSchemaVersion = readUserVersion(stagingDbPath);
  if (sourceSchemaVersion > TARGET_SCHEMA_VERSION) {
    throw new Error(
      `legacy home state schema ${sourceSchemaVersion} is newer than the supported ${TARGET_SCHEMA_VERSION}`,
    );
  }

  let upgradedWithDoctor = false;
  if (sourceSchemaVersion < TARGET_SCHEMA_VERSION) {
    // The engine doctor folds `cron_run_logs` into `task_runs` and then DROPs the
    // legacy table, copying each row's `store_key` into the new row's
    // `detail_json`. `cron.runs` filters run history by that key, so a legacy
    // path left in place becomes history the UI can never show — and once the
    // doctor has run the `store_key` column is gone, leaving the normalization
    // at merge time with nothing to rewrite. Normalize before the doctor, not
    // after. (Verified 2026-09-23: 8 carried-over runs kept the old home's
    // `.../openclaw/state/cron/jobs.json` key and were invisible in the UI while
    // every native row carried `.../openclaw-8.1/state/cron/jobs.json`.)
    const preDoctorDb = new Database(stagingDbPath);
    try {
      const preDoctorRewrites = normalizeCronStoreKeys(preDoctorDb, newStateDir);
      if (preDoctorRewrites > 0) {
        console.log(
          '[OpenClaw] legacy home adoption:'
          + ` normalized ${preDoctorRewrites} cron store key(s) before the engine doctor`,
        );
      }
    } finally {
      preDoctorDb.close();
    }
    const cliPath = path.join(params.runtimeRoot, 'openclaw.mjs');
    if (!fs.existsSync(cliPath)) {
      throw new Error(`legacy home needs a schema upgrade but the OpenClaw CLI is missing: ${cliPath}`);
    }
    const configPath = path.join(stagingStateDir, 'openclaw.json');
    fs.writeFileSync(
      configPath,
      `${JSON.stringify({ gateway: { mode: 'local' }, cron: { enabled: true } }, null, 2)}\n`,
      'utf8',
    );
    console.log(
      `[OpenClaw] legacy home adoption: state schema ${sourceSchemaVersion} < ${TARGET_SCHEMA_VERSION},`
      + ' running the engine doctor on a staging copy',
    );
    const result = await params.runner(
      params.electronNodeRuntimePath,
      [cliPath, 'doctor', '--non-interactive', '--fix'],
      {
        cwd: params.runtimeRoot,
        env: {
          ...params.env,
          OPENCLAW_HOME: stagingHome,
          OPENCLAW_STATE_DIR: stagingStateDir,
          OPENCLAW_CONFIG_PATH: configPath,
          ELECTRON_RUN_AS_NODE: '1',
        },
        timeoutMs: DOCTOR_TIMEOUT_MS,
      },
    );
    if (result.code !== 0) {
      throw new Error(
        `legacy home doctor upgrade failed with exit code ${result.code}:`
        + ` ${tailLog(result.stderr || result.stdout)}`,
      );
    }
    const upgraded = readUserVersion(stagingDbPath);
    if (upgraded < TARGET_SCHEMA_VERSION) {
      throw new Error(`legacy home doctor upgrade stopped at schema ${upgraded}, expected ${TARGET_SCHEMA_VERSION}`);
    }
    upgradedWithDoctor = true;
  }

  const db = new Database(stagingDbPath);
  try {
    // better-sqlite3 leaves foreign keys OFF by default; make it explicit so
    // the merge behaves the same everywhere. With enforcement on, crediting a
    // child row whose parent is legitimately absent would be dropped silently
    // as a constraint violation rather than inserted.
    db.pragma('foreign_keys = OFF');
    const pathRewrites = rewriteStoredHomePaths({
      db,
      legacyPrefixes: buildLegacyHomePrefixes(params.userDataPath, params.legacyHomeDir),
      newHomeDir: params.newHomeDir,
      newStateDir,
    });

    if (!fs.existsSync(newDbPath)) {
      // No 8.1 home yet (a user upgrading straight from 1.0). This database is
      // about to BECOME the new home's database, so its schema history stays —
      // but runtime state bound to the old home path must not come with it.
      // Verified on 2026-09-20 against a real 8.1-shaped legacy home: the raw
      // copy carried 3 `gateway_boot_lifecycle` rows and 2
      // `config_machine_state` rows before this cleanup existed.
      const clearedTables = clearTransientStateTables(db);
      // VACUUM INTO gives a single consistent file with the wal folded in, so
      // the copy carries every committed row.
      fs.mkdirSync(path.dirname(newDbPath), { recursive: true });
      db.exec(`VACUUM INTO ${quoteLiteral(newDbPath)}`);
      console.log(
        '[OpenClaw] legacy home adoption: seeded a fresh 8.1 state db from the legacy home'
        + ` (${pathRewrites} path rewrite(s), ${clearedTables} transient table(s) cleared)`,
      );
      return { mergedTables: 0, mergedRows: 0, pathRewrites, upgradedWithDoctor };
    }

    const merged = mergeStagingIntoExistingTarget(db, newDbPath);
    console.log(
      `[OpenClaw] legacy home adoption: merged ${merged.rows} row(s) across ${merged.tables} table(s),`
      + ` ${pathRewrites} path rewrite(s)`,
    );
    return { mergedTables: merged.tables, mergedRows: merged.rows, pathRewrites, upgradedWithDoctor };
  } finally {
    db.close();
    fs.rmSync(stagingRoot, { recursive: true, force: true });
  }
}

/**
 * Repairs homes adopted before retired workspace state was excluded from the
 * asset copy. Such a file makes the engine refuse every agent turn, and because
 * the marker short-circuits the rest of adoption it would stay there forever.
 *
 * A file is only removed when the SAME relative path also exists in the legacy
 * home. That is what proves it was copied here rather than produced by the
 * engine, which never writes either name.
 */
function removeCopiedRetiredWorkspaceStateFiles(params: {
  legacyHomeDir: string;
  newHomeDir: string;
}): number {
  const legacyStateDir = path.join(params.legacyHomeDir, 'state');
  const newStateDir = path.join(params.newHomeDir, 'state');
  let workspaceNames: string[];
  try {
    workspaceNames = fs
      .readdirSync(legacyStateDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.startsWith('workspace-'))
      .map((entry) => entry.name);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of workspaceNames) {
    for (const relativePath of RETIRED_WORKSPACE_STATE_RELATIVE_PATHS) {
      if (!fs.existsSync(path.join(legacyStateDir, name, relativePath))) continue;
      const target = path.join(newStateDir, name, relativePath);
      try {
        fs.rmSync(target);
        removed += 1;
        console.log(`[OpenClaw] legacy home adoption: removed retired workspace state ${target}`);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          console.warn(`[OpenClaw] legacy home adoption: could not remove ${target}`, error);
        }
      }
    }
  }
  return removed;
}

/**
 * Carries daily notes that were written to the legacy home AFTER adoption ran.
 *
 * Adoption copies `state/workspace-*` exactly once (see `copyTree`) and the
 * marker then short-circuits every later boot, so anything written into the OLD
 * home afterwards never reaches the new one. That is not hypothetical: the agent
 * keeps resolving its own memory writes against absolute paths it learned in
 * older sessions (`.../openclaw/state/workspace-main/memory`), so daily logs
 * kept landing in the old home while the new home's copy froze on 2026-10-09.
 * Every scheduled weekly report then read the frozen copy and concluded "there
 * are no logs" — 2026-11-06 diagnostic bundle (run c2351ebb): the interactive
 * turn produced a full weekly report from those files at 17:40, and the 18:00
 * cron run, with no way to reach them, reported no data again.
 *
 * Runs ahead of the marker check for the same reason as
 * `removeCopiedRetiredWorkspaceStateFiles`: the homes that need it are precisely
 * the ones that already carry a marker.
 *
 * Additive only. A destination that already holds content is never touched, so
 * the module's "nothing is ever overwritten" property still holds; a same-day
 * note whose new-home copy is already non-empty stays as it is rather than
 * gambling on which side is newer. The legacy home is opened read-only.
 */
function syncLegacyWorkspaceMemory(params: {
  legacyHomeDir: string;
  newHomeDir: string;
}): number {
  const legacyStateDir = path.join(params.legacyHomeDir, 'state');
  const newStateDir = path.join(params.newHomeDir, 'state');
  let workspaceNames: string[];
  try {
    workspaceNames = fs
      .readdirSync(legacyStateDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
      .filter((entry) => entry.name.startsWith('workspace-'))
      .map((entry) => entry.name);
  } catch {
    return 0;
  }
  let copied = 0;
  for (const name of workspaceNames) {
    const srcMemoryDir = path.join(legacyStateDir, name, 'memory');
    if (!fs.existsSync(srcMemoryDir)) continue;
    try {
      const added = copyFilesMissingFrom(
        srcMemoryDir,
        path.join(newStateDir, name, 'memory'),
      );
      if (added > 0) {
        copied += added;
        console.log(
          `[OpenClaw] legacy home adoption: carried over ${added} daily-memory file(s)`
          + ` for ${name}`,
        );
      }
    } catch (error) {
      // Same contract as the rest of this module: log and carry on.
      console.warn(
        `[OpenClaw] legacy home adoption: daily-memory sync failed for ${name}:`,
        error,
      );
    }
  }
  return copied;
}

/**
 * Recursive copy of files whose destination is missing or empty.
 *
 * Mirrors `copyTree`'s skip rules (symlinks, retired workspace state, engine
 * archives) so a sync can never re-introduce what adoption deliberately leaves
 * behind. Not exported: only `syncLegacyWorkspaceMemory` uses it.
 */
function copyFilesMissingFrom(
  srcDir: string,
  dstDir: string,
  relativeDir = '',
): number {
  let copied = 0;
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (isSkippedAssetEntry(entry, relativeDir)) continue;
    const childRelativeDir = relativeDir === '' ? entry.name : path.join(relativeDir, entry.name);
    const src = path.join(srcDir, entry.name);
    const dst = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copied += copyFilesMissingFrom(src, dst, childRelativeDir);
      continue;
    }
    if (!entry.isFile()) continue;
    if (!isMissingOrEmpty(dst)) continue;
    fs.mkdirSync(dstDir, { recursive: true });
    fs.copyFileSync(src, dst);
    copied += 1;
  }
  return copied;
}

function isMissingOrEmpty(filePath: string): boolean {
  try {
    return fs.statSync(filePath).size === 0;
  } catch {
    // ENOENT (or a non-file we cannot stat) — treat as missing and copy.
    return true;
  }
}

/**
 * Re-points cron run history that an earlier build adopted with the old home's
 * store key still embedded in it.
 *
 * The engine doctor folds `cron_run_logs` into `task_runs`, copying each row's
 * `store_key` into the new row's `detail_json` — and because the doctor runs on
 * the staging copy *before* the merge normalizes paths, homes adopted by an
 * earlier build of this module kept `.../openclaw/state/cron/jobs.json` inside
 * `detail_json` while the engine filters history by `cronStoreKey(<new state
 * dir>)`. The rows are present but unreachable, and that is exactly what "my
 * scheduled task run history is gone" looks like from the UI.
 *
 * Re-running the adoption cannot repair them either: the merge inserts with
 * `INSERT OR IGNORE`, so a row that already exists under the same `task_id` is
 * skipped rather than updated. Hence this in-place pass.
 *
 * It runs ahead of the marker check for the same reason as
 * `removeCopiedRetiredWorkspaceStateFiles`: the homes it repairs are precisely
 * the ones that already carry a marker.
 *
 * Verified 2026-09-23 against a real adopted home — 8 carried-over rows held
 * `.../openclaw/state/cron/jobs.json` while all 119 native rows held
 * `.../openclaw-8.1/state/cron/jobs.json`.
 */
function repairLegacyCronStoreKeys(params: {
  userDataPath: string;
  legacyHomeDir: string;
  newHomeDir: string;
}): number {
  const newDbPath = path.join(params.newHomeDir, LEGACY_DB_RELATIVE_PATH);
  if (!fs.existsSync(newDbPath)) return 0;
  const newStateDir = path.join(params.newHomeDir, 'state');
  const newKey = path.resolve(path.join(newStateDir, 'cron', 'jobs.json'));
  // The key lives inside a JSON string, so every Windows separator in it is
  // escaped. Replacing the escaped form byte-for-byte leaves the rest of
  // `detail_json` untouched — parsing and re-serializing could reorder keys or
  // reshape a payload this module does not own.
  const to = JSON.stringify(newKey).slice(1, -1);
  const legacyKeys = new Set(
    buildLegacyHomePrefixes(params.userDataPath, params.legacyHomeDir)
      .map((prefix) => path.resolve(path.join(prefix, 'state', 'cron', 'jobs.json')))
      .map((legacyKey) => JSON.stringify(legacyKey).slice(1, -1)),
  );
  legacyKeys.delete(to);
  let repaired = 0;
  const db = new Database(newDbPath);
  try {
    const update = db.prepare(
      `UPDATE task_runs SET detail_json = replace(detail_json, ?, ?)
       WHERE detail_json IS NOT NULL
         AND instr(detail_json, ?) > 0
         AND instr(detail_json, ?) = 0`,
    );
    for (const legacyKey of legacyKeys) {
      repaired += update.run(legacyKey, to, legacyKey, to).changes;
    }
  } catch (error) {
    // Same contract as the rest of this module: log and carry on, so a repair
    // failure cannot keep the gateway from starting.
    console.warn('[OpenClaw] legacy home adoption: cron run-history store-key repair failed:', error);
    return repaired;
  } finally {
    db.close();
  }
  if (repaired > 0) {
    console.log(
      `[OpenClaw] legacy home adoption: re-pointed ${repaired} carried-over cron run(s)`
      + ' at the new home',
    );
  }
  return repaired;
}

// Kept in sync with the engine's `cron/execution-error-constants.ts`. Only the
// timeout prefixes are reproduced here: a receipt stores the raw error text and
// nothing else, so re-deriving "this run timed out" is the single classification
// the reconstructed row needs. Importing the engine module is not an option —
// `openclaw/src` is outside this project's main-process tsconfig.
const CRON_TIMEOUT_ERROR_PREFIXES = [
  'cron: job execution timed out',
  'cron: isolated agent setup timed out before runner start',
  'cron: isolated agent run stalled before execution start',
];

function isCronTimeoutErrorText(error: unknown): error is string {
  return (
    typeof error === 'string'
    && CRON_TIMEOUT_ERROR_PREFIXES.some(
      (prefix) => error === prefix || error.startsWith(`${prefix} `),
    )
  );
}

/**
 * Maps a run receipt's terminal status onto the task ledger's, for the
 * reconstructed rows below.
 *
 * Deliberately NOT the engine's `cronRunStatusToTaskStatus`: that function reads
 * a `cron_run_logs` entry, whose `completionStatus`/`delivered`/`deliveryStatus`
 * decide whether an `ok` run counts as success. A receipt has none of those
 * three columns, so feeding it through would leave every `ok` run with an
 * `unknown` completion and mark every successfully completed run as `failed`.
 * A receipt's own `status` is already terminal — the engine writes `ok` only
 * after execution and its admitted delivery policy have both settled.
 */
function receiptStatusToTaskStatus(
  status: string,
  errorText: string | null,
): 'succeeded' | 'failed' | 'timed_out' {
  if (status === 'ok') return 'succeeded';
  if (status === 'error' && isCronTimeoutErrorText(errorText)) return 'timed_out';
  return 'failed';
}

type CronReceiptBackfillRow = {
  receipt_id: string;
  job_id: string;
  status: string;
  agent_id: string | null;
  started_at_ms: number;
  finished_at_ms: number;
  error_text: string | null;
  job_name: string | null;
};

/**
 * Reconstructs cron run history that only ever reached `cron_run_receipts`.
 *
 * A receipt is the engine's run-reservation row: written when a run starts,
 * finalized with its outcome, and deleted/aged out on its own schedule. On a
 * machine that upgraded across the ledger handover those receipts are the only
 * surviving record of the runs made before the unified `task_runs` ledger was
 * being written — `cron.runs`, the data source behind the run-history pane,
 * reads `task_runs` and filters it by `detail_json.storeKey`, so the older runs
 * are unreachable from the UI even though the receipts prove they ran. That is
 * exactly what "my scheduled task run history is gone" looks like.
 *
 * The engine imports the *other* legacy ledger itself
 * (`migrateLegacyCronRunLogsToTaskRuns`, folded in during state migration) but
 * receipts are deliberately not part of it: they were a lease record, never a
 * history store, so nothing ever carries them across. This pass is that missing
 * move. The `cron-runlog-import:` task-id shape and the column semantics mirror
 * that engine importer, so reconstructed rows are indistinguishable in form
 * from natively written ones.
 *
 * What a receipt cannot carry — and therefore what these rows do not have: no
 * task output, no summary, no model, no token usage, no delivery outcome. A
 * reconstructed row shows when the run happened and whether it succeeded, and
 * opens to an empty detail. That is strictly better than the run being
 * invisible, but it is not the original record.
 *
 * It runs ahead of the marker check for the same reason as
 * `repairLegacyCronStoreKeys`: the homes it repairs are precisely the ones that
 * already carry a marker, so the marker would otherwise short-circuit it. Every
 * write is `INSERT OR IGNORE` behind an existence check, so repeated boots are
 * a no-op — which also means a machine already repaired by hand (the 1.0.4
 * incident on 2026-10-16, where 64 rows were inserted for `NextWork`) is
 * recognized rather than duplicated.
 *
 * `cleanup_after` is written far in the future rather than left NULL. NULL makes
 * `resolveEffectiveTaskCleanupAfter` fall back to `endedAt + 7d`, so every
 * reconstructed run older than a week is deleted on the next maintenance pass:
 * the backfill runs on every boot and the user still sees only the last week.
 * That is the second half of the 2026-10-16 incident — boots reconstructed
 * 59/53/52 rows that were pruned again before the user could read them. The
 * engine's `collectCronHistoryOverflowTaskIds` still caps each job at
 * CRON_HISTORY_KEEP_PER_JOB rows, so a far-future bound stays bounded.
 */
const RECONSTRUCTED_RUN_CLEANUP_AFTER_MS = 4102444800000; // 2100-01-01T00:00:00Z
function backfillCronTaskRunsFromReceipts(params: { newHomeDir: string }): number {
  const newDbPath = path.join(params.newHomeDir, LEGACY_DB_RELATIVE_PATH);
  if (!fs.existsSync(newDbPath)) return 0;
  const newStateDir = path.join(params.newHomeDir, 'state');
  const storeKey = path.resolve(path.join(newStateDir, 'cron', 'jobs.json'));
  let inserted = 0;
  const db = new Database(newDbPath);
  try {
    const tables = listTables(db);
    if (!tables.includes('cron_run_receipts') || !tables.includes('task_runs')) return 0;

    // Three existence signals, OR'd, because the identity a receipt maps onto
    // is not the same in both kinds of row that can already be present:
    //   - `started_at_ms`/`finished_at_ms` match a row this module wrote by hand
    //     (started_at = started_at_ms, ended_at = finished_at_ms);
    //   - `instr(run_id, receipt_id)` matches a natively written row, whose
    //     task id is `cron:<jobId>:<startedAt>:<receiptId>` — the receipt id is
    //     the engine's own discriminator, so it is embedded verbatim.
    // Erring toward "already present" only ever loses a row that a later engine
    // version could still import itself; erring the other way duplicates user
    // history, which is not recoverable by the user.
    const receipts = db
      .prepare(
        `SELECT r.receipt_id, r.job_id, r.status, r.agent_id, r.started_at_ms, r.finished_at_ms,
                r.error_text,
                (SELECT j.name FROM cron_jobs j WHERE j.job_id = r.job_id LIMIT 1) AS job_name
         FROM cron_run_receipts r
         WHERE r.finished_at_ms IS NOT NULL
           AND NOT EXISTS (
             SELECT 1 FROM task_runs t
             WHERE t.runtime = 'cron'
               AND t.source_id = r.job_id
               AND (
                 t.started_at = r.started_at_ms
                 OR t.ended_at = r.finished_at_ms
                 OR (t.run_id IS NOT NULL AND instr(t.run_id, r.receipt_id) > 0)
               )
           )
         ORDER BY r.job_id, r.finished_at_ms, r.receipt_id`,
      )
      .all() as CronReceiptBackfillRow[];
    if (receipts.length === 0) return 0;

    const insert = db.prepare(
      `INSERT OR IGNORE INTO task_runs (
         task_id, runtime, task_kind, source_id, requester_session_key, owner_key, scope_kind,
         child_session_key, parent_flow_id, parent_task_id, agent_id, requester_agent_id, run_id,
         label, task, status, delivery_status, notify_policy, created_at, started_at, ended_at,
         last_event_at, cleanup_after, error, progress_summary, terminal_summary, terminal_outcome,
         detail_json
       ) VALUES (
         @task_id, 'cron', NULL, @source_id, '', '', 'system', NULL, NULL, NULL,
         @agent_id, NULL, @run_id, @label, @task, @status, 'not_applicable', 'silent',
         @created_at, @started_at, @ended_at, @ended_at, @cleanup_after, @error, NULL, NULL,
         @terminal_outcome, @detail_json
       )`,
    );
    const ordinals = new Map<string, number>();
    db.transaction((rows: CronReceiptBackfillRow[]) => {
      for (const row of rows) {
        // Same (job, timestamp) ordinal rule the engine's importer uses, so two
        // receipts landing on the same millisecond stay distinct.
        const ordinalKey = `${row.job_id}\0${row.finished_at_ms}`;
        const ordinal = (ordinals.get(ordinalKey) ?? 0) + 1;
        ordinals.set(ordinalKey, ordinal);
        const taskId = `cron-runlog-import:${row.job_id}:${row.finished_at_ms}:${ordinal}`;
        const status = receiptStatusToTaskStatus(row.status, row.error_text);
        insert.run({
          task_id: taskId,
          source_id: row.job_id,
          agent_id: row.agent_id ?? null,
          run_id: taskId,
          label: row.job_name ?? null,
          // The engine's importer stores the job id here, not the display name.
          task: row.job_id,
          status,
          created_at: row.started_at_ms,
          started_at: row.started_at_ms,
          ended_at: row.finished_at_ms,
          cleanup_after: RECONSTRUCTED_RUN_CLEANUP_AFTER_MS,
          error: row.error_text ?? null,
          terminal_outcome: status === 'succeeded' ? 'succeeded' : null,
          // `storeKey` is the whole point: it is what `cron.runs` filters on, so
          // it must be the new home's resolved key, never a carried-over one.
          detail_json: JSON.stringify({
            kind: 'cron-run',
            status: row.status,
            completionStatus: status === 'succeeded' ? 'succeeded' : 'failed',
            error: row.error_text ?? null,
            summary: null,
            storeKey,
            errorReason: null,
            diagnostics: null,
            delivered: null,
            deliveryStatus: null,
            sessionId: null,
            runId: taskId,
            runAtMs: row.started_at_ms,
            durationMs: row.finished_at_ms > row.started_at_ms
              ? row.finished_at_ms - row.started_at_ms
              : null,
            nextRunAtMs: null,
          }),
        });
        inserted += 1;
      }
    })(receipts);
  } catch (error) {
    // Same contract as the rest of this module: log and carry on, so a backfill
    // failure cannot keep the gateway from starting.
    console.warn(
      '[OpenClaw] legacy home adoption: cron run-history backfill from receipts failed:',
      error,
    );
    return inserted;
  } finally {
    db.close();
  }
  if (inserted > 0) {
    console.log(
      `[OpenClaw] legacy home adoption: reconstructed ${inserted} cron run(s) from run receipts`,
    );
  }
  return inserted;
}

function writeMarker(markerPath: string, report: unknown): void {
  try {
    // On a fresh install the new home may not exist yet, and the "no legacy
    // home" short-circuit writes its marker before anything else creates it.
    fs.mkdirSync(path.dirname(markerPath), { recursive: true });
    safelyReplaceTextFileSync({
      filePath: markerPath,
      content: `${JSON.stringify(report, null, 2)}\n`,
      mode: 0o644,
      tempLabel: 'legacy-home-adoption',
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[OpenClaw] legacy home adoption: could not write marker ${markerPath}: ${message}`);
  }
}

/**
 * One-shot adoption of the 6.1-era home into the isolated 8.1 home. Safe to call
 * on every gateway start: guarded by a marker file, and every step is
 * non-destructive. Never throws — failures are logged and reported so the next
 * boot can retry without blocking the gateway.
 */
export async function adoptLegacyOpenClawHome(params: {
  userDataPath: string;
  newHomeDir: string;
  runtimeRoot: string;
  electronNodeRuntimePath: string;
  env: NodeJS.ProcessEnv;
  runner?: LegacyCronMigrationRunner;
}): Promise<LegacyHomeAdoptionResult> {
  const newHomeDir = path.resolve(params.newHomeDir);
  if (newHomeDir !== resolveDefaultNewHome(params.userDataPath)) {
    // NEXTWORK_OPENCLAW_BASE_DIR pointing somewhere custom must not receive a
    // copy of the default old home's data. Same rule as the agent-db module.
    return { status: LegacyHomeAdoptionStatus.NotNeeded, reason: 'non-default-new-home' };
  }

  const markerPath = path.join(newHomeDir, MIGRATION_MARKER_FILENAME);
  const legacyHomeDir = resolveLegacyOpenClawHome(params.userDataPath);

  // Deliberately ahead of the marker check: a home adopted by an earlier build
  // of this module is exactly the case this repairs, and the marker would
  // otherwise short-circuit before the cleanup could run.
  removeCopiedRetiredWorkspaceStateFiles({ legacyHomeDir, newHomeDir });
  // 2026-11-07: 老 home 里 adoption 之后继续写下的每日记录必须同步过来，否则
  // 新 home 的 memory 副本永远停在接管那一刻（本机停在 2026-10-09），周报任务
  // 读到的就是一份冻结的目录。同样刻意排在 marker 检查之前。
  syncLegacyWorkspaceMemory({ legacyHomeDir, newHomeDir });
  repairLegacyCronStoreKeys({
    userDataPath: params.userDataPath,
    legacyHomeDir,
    newHomeDir,
  });
  backfillCronTaskRunsFromReceipts({ newHomeDir });

  if (fs.existsSync(markerPath)) {
    return { status: LegacyHomeAdoptionStatus.NotNeeded, reason: 'marker-present' };
  }

  if (!fs.existsSync(legacyHomeDir)) {
    // A fresh install with no 1.0 history. Record it so the scan is not
    // repeated on every boot.
    writeMarker(markerPath, { finishedAt: new Date().toISOString(), note: 'no-legacy-home' });
    return { status: LegacyHomeAdoptionStatus.NotNeeded, reason: 'no-legacy-home' };
  }

  try {
    fs.mkdirSync(newHomeDir, { recursive: true });
    const copiedFiles = copyLegacyHomeAssets(legacyHomeDir, newHomeDir);
    const merged = await mergeLegacyStateDatabase({
      legacyHomeDir,
      newHomeDir,
      userDataPath: params.userDataPath,
      runtimeRoot: params.runtimeRoot,
      electronNodeRuntimePath: params.electronNodeRuntimePath,
      env: params.env,
      runner: params.runner ?? runProcess,
    });

    const report = {
      finishedAt: new Date().toISOString(),
      legacyHomeDir,
      newHomeDir,
      copiedFiles,
      ...merged,
    };
    writeMarker(markerPath, report);
    console.log(
      `[OpenClaw] legacy home adoption complete: ${copiedFiles} asset file(s) copied,`
      + ` ${merged.mergedRows} row(s) merged, ${merged.pathRewrites} path rewrite(s)`
      + `${merged.upgradedWithDoctor ? ', schema upgraded by doctor' : ''}`,
    );
    return {
      status: LegacyHomeAdoptionStatus.Adopted,
      copiedFiles,
      mergedTables: merged.mergedTables,
      mergedRows: merged.mergedRows,
      pathRewrites: merged.pathRewrites,
      upgradedWithDoctor: merged.upgradedWithDoctor,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('[OpenClaw] legacy home adoption failed; no marker written, retrying next boot:', error);
    return { status: LegacyHomeAdoptionStatus.Failed, error: message };
  }
}