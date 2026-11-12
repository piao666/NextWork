import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { LegacyCronMigrationRunner } from './openclawCronLegacyMigration';
import {
  adoptLegacyOpenClawHome,
  LegacyHomeAdoptionStatus,
} from './openclawLegacyHomeAdoption';

const MARKER = '.adopted-from-legacy-home.json';
const DB_RELATIVE = path.join('state', 'state', 'openclaw.sqlite');
const SCHEMA_15 = 15;

let tempRoot = '';

function legacyHome(userData: string): string {
  return path.join(userData, 'openclaw');
}

function newHome(userData: string): string {
  return path.join(userData, 'openclaw-8.1');
}

function legacyDbPath(userData: string): string {
  return path.join(legacyHome(userData), DB_RELATIVE);
}

function newDbPath(userData: string): string {
  return path.join(newHome(userData), DB_RELATIVE);
}

function newCronStoreKey(userData: string): string {
  return path.resolve(path.join(newHome(userData), 'state', 'cron', 'jobs.json'));
}

/**
 * Builds a state DB with the 8.1 schema shape. Defaults to user_version 15 so
 * the doctor branch (which needs the real CLI) is never entered.
 */
function createStateDb(
  dbPath: string,
  options: { userVersion?: number } = {},
): Database.Database {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma(`user_version = ${options.userVersion ?? SCHEMA_15}`);
  db.exec(`
    CREATE TABLE cron_jobs (
      store_key TEXT NOT NULL,
      job_id TEXT NOT NULL,
      declaration_key TEXT,
      owner_agent_id TEXT,
      name TEXT NOT NULL,
      description TEXT,
      enabled INTEGER NOT NULL,
      agent_id TEXT,
      payload_kind TEXT NOT NULL,
      job_json TEXT NOT NULL,
      state_json TEXT NOT NULL DEFAULT '{}',
      runtime_updated_at_ms INTEGER,
      schedule_identity TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (store_key, job_id)
    );
    CREATE TABLE channel_pairing_allow_entries (
      channel_key TEXT NOT NULL,
      account_id TEXT NOT NULL,
      entry TEXT NOT NULL,
      sort_order INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (channel_key, account_id, entry)
    );
    CREATE TABLE agent_databases (
      agent_id TEXT NOT NULL,
      path TEXT NOT NULL,
      schema_version INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL,
      size_bytes INTEGER,
      PRIMARY KEY (agent_id, path)
    );
    CREATE TABLE schema_meta (
      meta_key TEXT NOT NULL,
      role TEXT,
      schema_version INTEGER,
      agent_id TEXT,
      app_version TEXT,
      created_at INTEGER,
      updated_at INTEGER,
      PRIMARY KEY (meta_key)
    );
    CREATE TABLE migration_runs (
      run_id TEXT NOT NULL PRIMARY KEY,
      applied_at INTEGER
    );
    CREATE TABLE gateway_boot_lifecycle (
      boot_id TEXT NOT NULL PRIMARY KEY,
      phase TEXT NOT NULL
    );
    CREATE TABLE config_machine_state (
      state_key TEXT NOT NULL PRIMARY KEY,
      value_json TEXT
    );
    -- Real shape from openclaw/src/state/openclaw-state-schema.sql:997-1003 —
    -- config_path is the PRIMARY KEY, which is what a path rewrite collides on.
    CREATE TABLE config_health_entries (
      config_path TEXT NOT NULL PRIMARY KEY,
      last_known_good_json TEXT,
      last_promoted_good_json TEXT,
      last_observed_suspicious_signature TEXT,
      updated_at_ms INTEGER NOT NULL
    );
    CREATE TABLE delivery_queue_entries (
      entry_id TEXT NOT NULL PRIMARY KEY,
      payload_json TEXT NOT NULL
    );
    CREATE TABLE cron_job_runtime_authorities (
      store_key TEXT NOT NULL,
      job_id TEXT NOT NULL,
      grants_json TEXT NOT NULL DEFAULT '{}',
      PRIMARY KEY (store_key, job_id)
    );
  `);
  return db;
}

function insertCronJob(db: Database.Database, storeKey: string, jobId: string, name: string): void {
  db.prepare(
    `INSERT INTO cron_jobs (store_key, job_id, name, enabled, payload_kind, job_json, state_json, sort_order, updated_at)
     VALUES (?, ?, ?, 1, 'agentTurn', ?, '{}', 0, 1)`,
  ).run(storeKey, jobId, name, JSON.stringify({ id: jobId, name }));
}

function readCronRows(userData: string): Array<{ store_key: string; job_id: string; name: string }> {
  const db = new Database(newDbPath(userData), { readonly: true });
  try {
    return db.prepare('SELECT store_key, job_id, name FROM cron_jobs ORDER BY name').all() as Array<{
      store_key: string;
      job_id: string;
      name: string;
    }>;
  } finally {
    db.close();
  }
}

function countRows(userData: string, table: string): number {
  const db = new Database(newDbPath(userData), { readonly: true });
  try {
    return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  } finally {
    db.close();
  }
}

/** A user who already ran 0.3.4 and created their own job in the new home. */
function buildExistingNewHome(userData: string): void {
  const db = createStateDb(newDbPath(userData));
  try {
    insertCronJob(db, newCronStoreKey(userData), 'job-new', '用户新建的任务');
    db.prepare('INSERT INTO schema_meta (meta_key, schema_version) VALUES (?, ?)').run('primary', SCHEMA_15);
  } finally {
    db.close();
  }
}

function buildLegacyHomeWithData(userData: string): void {
  const db = createStateDb(legacyDbPath(userData));
  try {
    // store_key names the OLD home — the whole reason the row is invisible.
    const oldStoreKey = path.resolve(path.join(legacyHome(userData), 'state', 'cron', 'jobs.json'));
    insertCronJob(db, oldStoreKey, 'job-old', '每日早报');
    // Same job id as the new home's own job: the new home's row must win.
    insertCronJob(db, oldStoreKey, 'job-new', '老版本的同名任务');
    db.prepare(
      'INSERT INTO channel_pairing_allow_entries (channel_key, account_id, entry, sort_order, updated_at) VALUES (?, ?, ?, 0, 1)',
    ).run('dingtalk', 'acct-1', 'user-1');
    db.prepare(
      'INSERT INTO agent_databases (agent_id, path, schema_version, last_seen_at) VALUES (?, ?, ?, ?)',
    ).run('main', 'agents\\main\\agent\\openclaw-agent.sqlite', 19, 1);
    db.prepare('INSERT INTO schema_meta (meta_key, schema_version) VALUES (?, ?)').run('primary', 1);
  } finally {
    db.close();
  }
}

describe('adoptLegacyOpenClawHome', () => {
  beforeAll(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'openclaw-legacy-home-adoption-'));
  });

  afterAll(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('skips when the new home is not the default one', async () => {
    const userData = path.join(tempRoot, 'non-default');
    fs.mkdirSync(legacyHome(userData), { recursive: true });

    const result = await adoptLegacyOpenClawHome({
      userDataPath: userData,
      newHomeDir: path.join(tempRoot, 'somewhere-else'),
      runtimeRoot: tempRoot,
      electronNodeRuntimePath: process.execPath,
      env: {},
    });

    expect(result).toEqual({ status: LegacyHomeAdoptionStatus.NotNeeded, reason: 'non-default-new-home' });
  });

  it('skips and records a marker when there is no legacy home', async () => {
    const userData = path.join(tempRoot, 'no-legacy');
    fs.mkdirSync(userData, { recursive: true });

    const result = await adoptLegacyOpenClawHome({
      userDataPath: userData,
      newHomeDir: newHome(userData),
      runtimeRoot: tempRoot,
      electronNodeRuntimePath: process.execPath,
      env: {},
    });

    expect(result).toEqual({ status: LegacyHomeAdoptionStatus.NotNeeded, reason: 'no-legacy-home' });
    expect(fs.existsSync(path.join(newHome(userData), MARKER))).toBe(true);
  });

  it('skips when the marker is already present', async () => {
    const userData = path.join(tempRoot, 'marker-present');
    fs.mkdirSync(legacyHome(userData), { recursive: true });
    fs.mkdirSync(newHome(userData), { recursive: true });
    fs.writeFileSync(path.join(newHome(userData), MARKER), '{}', 'utf8');

    const result = await adoptLegacyOpenClawHome({
      userDataPath: userData,
      newHomeDir: newHome(userData),
      runtimeRoot: tempRoot,
      electronNodeRuntimePath: process.execPath,
      env: {},
    });

    expect(result).toEqual({ status: LegacyHomeAdoptionStatus.NotNeeded, reason: 'marker-present' });
  });

  it('merges the legacy state db, repoints cron store keys and keeps the new home rows', async () => {
    const userData = path.join(tempRoot, 'merge');
    buildExistingNewHome(userData);
    buildLegacyHomeWithData(userData);

    const result = await adoptLegacyOpenClawHome({
      userDataPath: userData,
      newHomeDir: newHome(userData),
      runtimeRoot: tempRoot,
      electronNodeRuntimePath: process.execPath,
      env: {},
    });

    expect(result.status).toBe(LegacyHomeAdoptionStatus.Adopted);
    expect(fs.existsSync(path.join(newHome(userData), MARKER))).toBe(true);

    const rows = readCronRows(userData);
    // The legacy job arrived, the user's own job survived, and the duplicate id
    // kept the new home's version.
    expect(rows.map((row) => row.job_id).sort()).toEqual(['job-new', 'job-old']);
    expect(rows.find((row) => row.job_id === 'job-new')?.name).toBe('用户新建的任务');
    // Every merged cron row must point at the NEW home, or the engine still
    // cannot see it — this is the bug being fixed.
    for (const row of rows) {
      expect(row.store_key).toBe(newCronStoreKey(userData));
    }

    // IM pairing rows have no home path in their primary key, so they merge as-is.
    expect(countRows(userData, 'channel_pairing_allow_entries')).toBe(1);

    // Migration checkpoints must NOT come across: importing the legacy
    // schema_meta would make the engine believe migrations already ran.
    const db = new Database(newDbPath(userData), { readonly: true });
    try {
      const meta = db.prepare('SELECT schema_version FROM schema_meta WHERE meta_key = ?').get('primary') as
        | { schema_version: number }
        | undefined;
      expect(meta?.schema_version).toBe(SCHEMA_15);
      // agent_databases.path is a RELATIVE path and is identical across homes —
      // rewriting it would break agent resolution.
      const agentRow = db.prepare('SELECT path FROM agent_databases WHERE agent_id = ?').get('main') as
        | { path: string }
        | undefined;
      expect(agentRow?.path).toBe('agents\\main\\agent\\openclaw-agent.sqlite');
    } finally {
      db.close();
    }
  });

  it('copies file assets and never overwrites or imports excluded files', async () => {
    const userData = path.join(tempRoot, 'assets');
    buildExistingNewHome(userData);
    const legacy = legacyHome(userData);

    // Assets that should travel.
    fs.mkdirSync(path.join(legacy, 'state', 'agents', 'main', 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(legacy, 'state', 'agents', 'main', 'sessions', 'sessions.json'), '{"a":1}', 'utf8');

    // Files that must NOT be imported.
    fs.mkdirSync(path.join(legacy, 'state', 'identity'), { recursive: true });
    fs.writeFileSync(path.join(legacy, 'state', 'identity', 'device.json'), '{"id":"x"}', 'utf8');
    fs.writeFileSync(path.join(legacy, 'state', 'gateway-token'), 'legacy-token', 'utf8');
    fs.writeFileSync(path.join(legacy, 'state', 'openclaw.json'), '{"legacy":true}', 'utf8');
    fs.mkdirSync(path.join(legacy, 'state', 'cron'), { recursive: true });
    fs.writeFileSync(path.join(legacy, 'state', 'cron', 'jobs.json.migrated'), '{}', 'utf8');
    fs.mkdirSync(path.join(legacy, 'state', 'logs'), { recursive: true });
    fs.writeFileSync(path.join(legacy, 'state', 'logs', 'noise.log'), 'noise', 'utf8');

    // Pre-existing destinations must survive untouched.
    const newAgentsDir = path.join(newHome(userData), 'state', 'agents', 'main', 'sessions');
    fs.mkdirSync(newAgentsDir, { recursive: true });
    fs.writeFileSync(path.join(newAgentsDir, 'sessions.json'), '{"b":2}', 'utf8');

    const result = await adoptLegacyOpenClawHome({
      userDataPath: userData,
      newHomeDir: newHome(userData),
      runtimeRoot: tempRoot,
      electronNodeRuntimePath: process.execPath,
      env: {},
    });

    expect(result.status).toBe(LegacyHomeAdoptionStatus.Adopted);
    expect(fs.readFileSync(path.join(newAgentsDir, 'sessions.json'), 'utf8')).toBe('{"b":2}');
    // The legacy device identity must NOT come across. The engine keeps the
    // canonical identity in SQLite and aborts startup with "canonical SQLite
    // device identity differs from the legacy identity" when the two disagree.
    expect(fs.existsSync(path.join(newHome(userData), 'state', 'identity', 'device.json'))).toBe(false);
    expect(fs.existsSync(path.join(newHome(userData), 'state', 'gateway-token'))).toBe(false);
    expect(fs.existsSync(path.join(newHome(userData), 'state', 'openclaw.json'))).toBe(false);
    expect(fs.existsSync(path.join(newHome(userData), 'state', 'cron', 'jobs.json.migrated'))).toBe(false);
    expect(fs.existsSync(path.join(newHome(userData), 'state', 'logs'))).toBe(false);
  });

  it('never carries the retired workspace state the engine fail-closes on', async () => {
    const userData = path.join(tempRoot, 'workspace-state');
    buildExistingNewHome(userData);
    const legacy = legacyHome(userData);

    // A workspace still carrying its un-migrated setup state. While either name
    // is present the engine refuses EVERY agent turn with "Legacy workspace
    // setup state requires migration ...; run openclaw doctor --fix."
    const legacyWorkspace = path.join(legacy, 'state', 'workspace-main');
    fs.mkdirSync(path.join(legacyWorkspace, '.openclaw'), { recursive: true });
    fs.writeFileSync(path.join(legacyWorkspace, '.openclaw', 'workspace-state.json'), '{"legacy":1}', 'utf8');
    fs.writeFileSync(path.join(legacyWorkspace, 'openclaw-workspace-state.json'), '{"legacy":2}', 'utf8');
    // Real content from the same tree must still travel.
    fs.writeFileSync(path.join(legacyWorkspace, 'AGENTS.md'), '# legacy', 'utf8');
    // Per-workspace attestations are named off the OLD workspace path's hash,
    // so they can never match the renamed home.
    const legacyAttestations = path.join(legacy, 'state', 'workspace-attestations');
    fs.mkdirSync(legacyAttestations, { recursive: true });
    fs.writeFileSync(
      path.join(legacyAttestations, 'deadbeef.attested'),
      'openclaw-workspace-attestation:v1\n',
      'utf8',
    );

    const result = await adoptLegacyOpenClawHome({
      userDataPath: userData,
      newHomeDir: newHome(userData),
      runtimeRoot: tempRoot,
      electronNodeRuntimePath: process.execPath,
      env: {},
    });

    expect(result.status).toBe(LegacyHomeAdoptionStatus.Adopted);
    const newWorkspace = path.join(newHome(userData), 'state', 'workspace-main');
    expect(fs.readFileSync(path.join(newWorkspace, 'AGENTS.md'), 'utf8')).toBe('# legacy');
    // Neither the workspace root file nor the `.openclaw` one it hides in — and
    // no empty `.openclaw` directory left behind either.
    expect(fs.existsSync(path.join(newWorkspace, 'openclaw-workspace-state.json'))).toBe(false);
    expect(fs.existsSync(path.join(newWorkspace, '.openclaw'))).toBe(false);
    expect(
      fs.existsSync(path.join(newHome(userData), 'state', 'workspace-attestations', 'deadbeef.attested')),
    ).toBe(false);
  });

  it('repairs a home that already carries copied retired workspace state', async () => {
    const userData = path.join(tempRoot, 'workspace-state-repair');
    const legacy = legacyHome(userData);
    const legacyWorkspaceState = path.join(legacy, 'state', 'workspace-main', '.openclaw');
    fs.mkdirSync(legacyWorkspaceState, { recursive: true });
    fs.writeFileSync(path.join(legacyWorkspaceState, 'workspace-state.json'), '{"legacy":1}', 'utf8');

    // What an earlier build of this module had already copied, plus the marker
    // it wrote. The marker short-circuits adoption, so the cleanup has to run
    // ahead of it or this home stays broken forever.
    const newWorkspaceState = path.join(newHome(userData), 'state', 'workspace-main', '.openclaw');
    fs.mkdirSync(newWorkspaceState, { recursive: true });
    fs.writeFileSync(path.join(newWorkspaceState, 'workspace-state.json'), '{"legacy":1}', 'utf8');
    fs.writeFileSync(path.join(newHome(userData), MARKER), '{}', 'utf8');

    const result = await adoptLegacyOpenClawHome({
      userDataPath: userData,
      newHomeDir: newHome(userData),
      runtimeRoot: tempRoot,
      electronNodeRuntimePath: process.execPath,
      env: {},
    });

    expect(result.status).toBe(LegacyHomeAdoptionStatus.NotNeeded);
    expect(fs.existsSync(path.join(newWorkspaceState, 'workspace-state.json'))).toBe(false);
  });

  // Regression for 2026-11-06 (diagnostic bundle c2351ebb). Adoption copies
  // `state/workspace-*` once, and the marker then short-circuits every later
  // boot — so daily notes the agent kept writing to the OLD home never arrived.
  // The new home's memory froze on 2026-10-09 and every weekly report job read
  // that frozen copy and reported "no logs", while the interactive session two
  // hours earlier produced a full report from the old home's files.
  it('carries over daily memory written to the legacy home after adoption ran', async () => {
    const userData = path.join(tempRoot, 'memory-after-adoption');
    const legacy = legacyHome(userData);
    const legacyMemory = path.join(legacy, 'state', 'workspace-main', 'memory');
    fs.mkdirSync(legacyMemory, { recursive: true });
    fs.writeFileSync(path.join(legacyMemory, '2026-10-08.md'), '十月八日', 'utf8');

    const first = await adoptLegacyOpenClawHome({
      userDataPath: userData,
      newHomeDir: newHome(userData),
      runtimeRoot: tempRoot,
      electronNodeRuntimePath: process.execPath,
      env: {},
    });
    expect(first.status).toBe(LegacyHomeAdoptionStatus.Adopted);

    // Post-adoption writes: a new day, plus a same-day note whose new-home copy
    // is already non-empty and must NOT be replaced.
    fs.writeFileSync(path.join(legacyMemory, '2026-11-06.md'), '十一月六日', 'utf8');
    fs.writeFileSync(path.join(legacyMemory, '2026-10-08.md'), '老 home 后来改过', 'utf8');

    const second = await adoptLegacyOpenClawHome({
      userDataPath: userData,
      newHomeDir: newHome(userData),
      runtimeRoot: tempRoot,
      electronNodeRuntimePath: process.execPath,
      env: {},
    });
    // Already adopted, so the marker still short-circuits the main flow — the
    // memory sync has to have run ahead of that check to have any effect.
    expect(second.status).toBe(LegacyHomeAdoptionStatus.NotNeeded);

    const newMemory = path.join(newHome(userData), 'state', 'workspace-main', 'memory');
    expect(fs.readFileSync(path.join(newMemory, '2026-11-06.md'), 'utf8')).toBe('十一月六日');
    // Additive only: the existing destination wins.
    expect(fs.readFileSync(path.join(newMemory, '2026-10-08.md'), 'utf8')).toBe('十月八日');
  });

  // Regression for 2026-10-16. On a machine that upgraded across the ledger
  // handover, the runs made before `task_runs` was being written survived only
  // in `cron_run_receipts`, and `cron.runs` reads `task_runs` — so the run
  // history pane showed nothing while the receipts proved the runs happened.
  // A customer saw exactly this after rebuilding to 1.0.4 and 64 rows had to be
  // reconstructed by hand before the fix below existed.
  it('reconstructs cron run history that only ever reached the receipts table', async () => {
    const userData = path.join(tempRoot, 'receipts-backfill');
    const storeKey = newCronStoreKey(userData);
    const db = createStateDb(newDbPath(userData));
    try {
      db.exec(`
        CREATE TABLE cron_run_receipts (
          receipt_id TEXT NOT NULL PRIMARY KEY,
          store_key TEXT NOT NULL,
          job_id TEXT NOT NULL,
          config_revision TEXT NOT NULL,
          agent_id TEXT NOT NULL,
          request_run_id TEXT,
          status TEXT NOT NULL,
          owner_pid INTEGER NOT NULL,
          owner_start_time INTEGER,
          started_at_ms INTEGER NOT NULL,
          finished_at_ms INTEGER,
          error_text TEXT
        );
        CREATE TABLE task_runs (
          task_id TEXT NOT NULL PRIMARY KEY,
          runtime TEXT NOT NULL,
          task_kind TEXT,
          source_id TEXT,
          requester_session_key TEXT,
          owner_key TEXT NOT NULL,
          scope_kind TEXT NOT NULL,
          child_session_key TEXT,
          parent_flow_id TEXT,
          parent_task_id TEXT,
          agent_id TEXT,
          requester_agent_id TEXT,
          run_id TEXT,
          label TEXT,
          task TEXT NOT NULL,
          status TEXT NOT NULL,
          delivery_status TEXT NOT NULL,
          notify_policy TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          started_at INTEGER,
          ended_at INTEGER,
          last_event_at INTEGER,
          cleanup_after INTEGER,
          tool_use_count INTEGER,
          last_tool_name TEXT,
          error TEXT,
          progress_summary TEXT,
          terminal_summary TEXT,
          terminal_outcome TEXT,
          detail_json TEXT
        );
      `);
      insertCronJob(db, storeKey, 'job-heartbeat', '每日古诗');
      const receipt = db.prepare(
        `INSERT INTO cron_run_receipts
           (receipt_id, store_key, job_id, config_revision, agent_id, status, owner_pid,
            started_at_ms, finished_at_ms, error_text)
         VALUES (?, ?, 'job-heartbeat', 'rev-1', 'main', ?, 4242, ?, ?, ?)`,
      );
      receipt.run('r-ok', storeKey, 'ok', 1_700_000_000_000, 1_700_000_030_000, null);
      receipt.run(
        'r-timeout',
        storeKey,
        'error',
        1_700_000_100_000,
        1_700_000_130_000,
        'cron: job execution timed out (last phase: model-call-started)',
      );
      receipt.run('r-dead', storeKey, 'error', 1_700_000_200_000, 1_700_000_230_000, 'HTTP 502: Token proxy upstream error');
      // A live lease is not history and must stay out.
      receipt.run('r-live', storeKey, 'running', 1_700_000_300_000, null, null);

      const insertRun = db.prepare(
        `INSERT INTO task_runs (task_id, runtime, source_id, owner_key, scope_kind, run_id, label, task,
                                status, delivery_status, notify_policy, created_at, started_at, ended_at,
                                detail_json)
         VALUES (?, 'cron', 'job-heartbeat', '', 'system', ?, '每日古诗', 'job-heartbeat',
                 'succeeded', 'not_applicable', 'silent', ?, ?, ?, ?)`,
      );
      // Natively written row: its receipt id is the engine's own discriminator
      // inside `run_id`, and its `ended_at` is a few ms off the receipt's — so
      // only the `instr(run_id, receipt_id)` signal can find it.
      insertRun.run(
        'cron:job-heartbeat:1700000400000:r-already',
        'cron:job-heartbeat:1700000400000:r-already',
        1_700_000_400_000,
        1_700_000_400_000,
        1_700_000_430_100,
        JSON.stringify({ kind: 'cron-run', storeKey, runId: 'cron:job-heartbeat:1700000400000:r-already' }),
      );
      receipt.run('r-already', storeKey, 'ok', 1_700_000_400_000, 1_700_000_430_000, null);
      // Row reconstructed by hand during the incident: the import task-id shape
      // carries no receipt id, so only `started_at` can match it.
      insertRun.run(
        'cron-runlog-import:job-heartbeat:1700000530500:1',
        'cron-runlog-import:job-heartbeat:1700000530500:1',
        1_700_000_500_000,
        1_700_000_500_000,
        1_700_000_530_500,
        JSON.stringify({ kind: 'cron-run', storeKey, runId: 'cron-runlog-import:job-heartbeat:1700000530500:1' }),
      );
      receipt.run('r-manual', storeKey, 'ok', 1_700_000_500_000, 1_700_000_530_000, null);
    } finally {
      db.close();
    }
    // The home already carries a marker, so adoption itself is a no-op — which
    // is exactly the state the repair has to survive, same as the other two
    // in-place passes.
    fs.writeFileSync(path.join(newHome(userData), MARKER), '{}', 'utf8');

    const adopt = () =>
      adoptLegacyOpenClawHome({
        userDataPath: userData,
        newHomeDir: newHome(userData),
        runtimeRoot: tempRoot,
        electronNodeRuntimePath: process.execPath,
        env: {},
      });

    expect((await adopt()).status).toBe(LegacyHomeAdoptionStatus.NotNeeded);

    const check = new Database(newDbPath(userData), { readonly: true });
    try {
      const rows = check
        .prepare(
          "SELECT task_id, status, label, detail_json, cleanup_after FROM task_runs WHERE runtime = 'cron' ORDER BY ended_at",
        )
        .all() as Array<{
          task_id: string;
          status: string;
          label: string;
          detail_json: string;
          cleanup_after: number | null;
        }>;
      // 2 pre-existing + 3 reconstructed: the live lease and the two receipts
      // already present in another form stay out.
      expect(rows).toHaveLength(5);
      const byId = new Map(rows.map((row) => [row.task_id, row]));
      expect(byId.get('cron-runlog-import:job-heartbeat:1700000030000:1')?.status).toBe('succeeded');
      expect(byId.get('cron-runlog-import:job-heartbeat:1700000130000:1')?.status).toBe('timed_out');
      expect(byId.get('cron-runlog-import:job-heartbeat:1700000230000:1')?.status).toBe('failed');
      // The job name, so the row is identifiable in the history pane.
      expect(byId.get('cron-runlog-import:job-heartbeat:1700000030000:1')?.label).toBe('每日古诗');
      // [P-22 回归锁] b6e22c8f：回填行必须写远期 cleanup_after（4102444800000 = 2100-01-01），
      // 否则引擎 7 天保留清扫会把用户运行历史再次清掉（2026-10-16 事故）。只锁三条
      // 本次回填重建的行；1700000530500:1 是回填前已存在的行，不在此判据内。
      expect(byId.get('cron-runlog-import:job-heartbeat:1700000030000:1')?.cleanup_after).toBe(
        4102444800000,
      );
      expect(byId.get('cron-runlog-import:job-heartbeat:1700000130000:1')?.cleanup_after).toBe(
        4102444800000,
      );
      expect(byId.get('cron-runlog-import:job-heartbeat:1700000230000:1')?.cleanup_after).toBe(
        4102444800000,
      );
      // Only the three genuinely missing runs came back, and the exact id set
      // proves it: a row reconstructed for the live lease, the natively-written
      // run or the hand-repaired one would show up here under a timestamp of
      // its own.
      const reconstructed = rows
        .filter((row) => row.task_id.startsWith('cron-runlog-import:'))
        .map((row) => row.task_id);
      expect(reconstructed).toEqual([
        'cron-runlog-import:job-heartbeat:1700000030000:1',
        'cron-runlog-import:job-heartbeat:1700000130000:1',
        'cron-runlog-import:job-heartbeat:1700000230000:1',
        // Present before the pass ran — matched by `started_at`, not re-added.
        'cron-runlog-import:job-heartbeat:1700000530500:1',
      ]);
      // storeKey is what the run-history pane filters on; a carried-over one
      // would leave every reconstructed row invisible again.
      for (const row of rows) {
        expect((JSON.parse(row.detail_json) as { storeKey?: string }).storeKey).toBe(storeKey);
      }
    } finally {
      check.close();
    }

    // Idempotent: a second boot must not duplicate the user's history.
    await adopt();
    expect(countRows(userData, 'task_runs')).toBe(5);
  });

  it('clears transient runtime state when seeding a fresh 8.1 database', async () => {
    const userData = path.join(tempRoot, 'seed-transient');
    // No new home exists at all, so this exercises the seeding branch.
    const db = createStateDb(legacyDbPath(userData));
    try {
      db.prepare('INSERT INTO gateway_boot_lifecycle (boot_id, phase) VALUES (?, ?)').run('boot-1', 'ready');
      db.prepare('INSERT INTO config_machine_state (state_key, value_json) VALUES (?, ?)').run('cfg', '{}');
      db.prepare('INSERT INTO config_health_entries (config_path, updated_at_ms) VALUES (?, ?)')
        .run(path.join(legacyHome(userData), 'state', 'openclaw.json'), 1);
      db.prepare('INSERT INTO migration_runs (run_id, applied_at) VALUES (?, ?)').run('run-1', 1);
      db.prepare('INSERT INTO schema_meta (meta_key, schema_version) VALUES (?, ?)').run('primary', SCHEMA_15);
    } finally {
      db.close();
    }

    const result = await adoptLegacyOpenClawHome({
      userDataPath: userData,
      newHomeDir: newHome(userData),
      runtimeRoot: tempRoot,
      electronNodeRuntimePath: process.execPath,
      env: {},
    });

    expect(result.status).toBe(LegacyHomeAdoptionStatus.Adopted);
    // Runtime state bound to the OLD home path must not survive the rename.
    expect(countRows(userData, 'gateway_boot_lifecycle')).toBe(0);
    expect(countRows(userData, 'config_machine_state')).toBe(0);
    expect(countRows(userData, 'config_health_entries')).toBe(0);
    // The database's own schema history is a different matter: on the seeding
    // path this database IS the continuation of the legacy one, so its
    // checkpoints stay. Clearing them would make the engine re-run migrations.
    expect(countRows(userData, 'migration_runs')).toBe(1);
    const seeded = new Database(newDbPath(userData), { readonly: true });
    try {
      const meta = seeded.prepare('SELECT schema_version FROM schema_meta WHERE meta_key = ?').get('primary') as
        | { schema_version: number }
        | undefined;
      expect(meta?.schema_version).toBe(SCHEMA_15);
    } finally {
      seeded.close();
    }
  });

  // Regression for 2026-09-29. `config_path` is config_health_entries' PRIMARY
  // KEY, and both entries of `buildLegacyHomePrefixes` fold onto the SAME new
  // home path, so two legacy rows — one under <userData>/openclaw, one under
  // the sibling NextClaw/openclaw — collided mid-rewrite and aborted the entire
  // adoption with `UNIQUE constraint failed: config_health_entries.config_path`
  // on every boot. The failure is caught and only logs `retrying next boot`, so
  // the upgrade silently never carried the user's cron list, IM pairings,
  // plugin state or MCP OAuth across.
  it('does not collide on the config-health primary key when two legacy prefixes fold together', async () => {
    const userData = path.join(tempRoot, 'config-health-collision');
    buildLegacyHomeWithData(userData);
    const db = new Database(legacyDbPath(userData));
    try {
      const nextClawHome = path.resolve(
        path.join(path.dirname(path.resolve(userData)), 'NextClaw', 'openclaw'),
      );
      const insert = db.prepare(
        'INSERT INTO config_health_entries (config_path, updated_at_ms) VALUES (?, ?)',
      );
      insert.run(path.join(path.resolve(legacyHome(userData)), 'state', 'openclaw.json'), 1);
      insert.run(path.join(nextClawHome, 'state', 'openclaw.json'), 1);
    } finally {
      db.close();
    }

    const result = await adoptLegacyOpenClawHome({
      userDataPath: userData,
      newHomeDir: newHome(userData),
      runtimeRoot: tempRoot,
      electronNodeRuntimePath: process.execPath,
      env: {},
    });

    expect(result.status).toBe(LegacyHomeAdoptionStatus.Adopted);
    expect(fs.existsSync(path.join(newHome(userData), MARKER))).toBe(true);
  });

  it('never merges the outbound queue but does re-point cron runtime grants', async () => {
    const userData = path.join(tempRoot, 'queue-and-grants');
    buildExistingNewHome(userData);
    buildLegacyHomeWithData(userData);
    const legacyDb = new Database(legacyDbPath(userData));
    try {
      legacyDb
        .prepare('INSERT INTO delivery_queue_entries (entry_id, payload_json) VALUES (?, ?)')
        .run('queue-1', '{"to":"someone"}');
      legacyDb
        .prepare('INSERT INTO cron_job_runtime_authorities (store_key, job_id, grants_json) VALUES (?, ?, ?)')
        .run(
          path.resolve(path.join(legacyHome(userData), 'state', 'cron', 'jobs.json')),
          'job-old',
          '{"tool":"granted"}',
        );
    } finally {
      legacyDb.close();
    }

    await adoptLegacyOpenClawHome({
      userDataPath: userData,
      newHomeDir: newHome(userData),
      runtimeRoot: tempRoot,
      electronNodeRuntimePath: process.execPath,
      env: {},
    });

    // Carrying the outbound queue over would make the new app re-send messages
    // the old home had already queued — messages the user never asked for.
    expect(countRows(userData, 'delivery_queue_entries')).toBe(0);

    // The tool grant must follow its job to the new store key, or the engine
    // sees a job it cannot find a grant for and re-prompts the user.
    const target = new Database(newDbPath(userData), { readonly: true });
    try {
      const grant = target
        .prepare('SELECT store_key, grants_json FROM cron_job_runtime_authorities WHERE job_id = ?')
        .get('job-old') as { store_key: string; grants_json: string } | undefined;
      expect(grant?.store_key).toBe(newCronStoreKey(userData));
      expect(grant?.grants_json).toBe('{"tool":"granted"}');
    } finally {
      target.close();
    }
  });

  it('never writes to the legacy home', async () => {
    const userData = path.join(tempRoot, 'readonly-legacy');
    buildExistingNewHome(userData);
    buildLegacyHomeWithData(userData);
    const dbBefore = fs.readFileSync(legacyDbPath(userData));
    const dirBefore = fs.readdirSync(legacyHome(userData), { recursive: true }).map(String).sort();

    await adoptLegacyOpenClawHome({
      userDataPath: userData,
      newHomeDir: newHome(userData),
      runtimeRoot: tempRoot,
      electronNodeRuntimePath: process.execPath,
      env: {},
    });

    expect(fs.readFileSync(legacyDbPath(userData)).equals(dbBefore)).toBe(true);
    expect(fs.readdirSync(legacyHome(userData), { recursive: true }).map(String).sort()).toEqual(dirBefore);
  });

  it('reports a failure and leaves no marker when the doctor upgrade fails', async () => {
    const userData = path.join(tempRoot, 'doctor-fails');
    const db = createStateDb(legacyDbPath(userData), { userVersion: 1 });
    db.close();
    // The doctor branch refuses to run without the runtime entry, so stub it in;
    // the failing runner below is what must surface as the failure.
    fs.writeFileSync(path.join(tempRoot, 'openclaw.mjs'), '// stub\n', 'utf8');
    const failingRunner: LegacyCronMigrationRunner = async () => ({
      code: 1,
      stdout: '',
      stderr: 'boom',
    });

    const result = await adoptLegacyOpenClawHome({
      userDataPath: userData,
      newHomeDir: newHome(userData),
      runtimeRoot: tempRoot,
      electronNodeRuntimePath: process.execPath,
      env: {},
      runner: failingRunner,
    });

    expect(result.status).toBe(LegacyHomeAdoptionStatus.Failed);
    // No marker: the next boot must retry.
    expect(fs.existsSync(path.join(newHome(userData), MARKER))).toBe(false);
    expect(fs.existsSync(newDbPath(userData))).toBe(false);
  });
});