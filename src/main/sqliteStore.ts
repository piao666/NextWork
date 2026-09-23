import Database from 'better-sqlite3';
import crypto from 'crypto';
import { app } from 'electron';
import { EventEmitter } from 'events';
import fs from 'fs';
import path from 'path';

import { AgentId, DefaultAgentAvatarIcon, DefaultAgentProfile, LegacyAgentName, normalizeAgentAvatarIcon } from '../shared/agent';
import { LOCAL_ACCOUNT_OWNER_KEY } from './accountOwner';
import { DB_FILENAME } from './appConstants';
import { initializeLibraryTables } from './library/libraryMigrations';
import {
  openSqliteDatabaseWithRecovery,
  SqliteBackupManager,
} from './libs/sqliteBackup/sqliteBackupManager';

type ChangePayload<T = unknown> = {
  key: string;
  newValue: T | undefined;
  oldValue: T | undefined;
};

const USER_MEMORIES_MIGRATION_KEY = 'userMemories.migration.v1.completed';
const AGENT_WORKING_DIRECTORY_BACKFILL_KEY = 'agents.workingDirectoryBackfill.v1.completed';
/** 存量数据"已被某个账号认领"的一次性栅栏，见 claimUnownedAccountDataForAccount。 */
const ACCOUNT_DATA_CLAIM_KEY = 'accountData.ownerClaim.v1.completed';

export class SqliteStore {
  private db: Database.Database;
  private dbPath: string;
  private emitter = new EventEmitter();
  private didRunMigration = false;

  private constructor(db: Database.Database, dbPath: string) {
    this.db = db;
    this.dbPath = dbPath;
  }

  static async create(userDataPath?: string): Promise<SqliteStore> {
    const basePath = userDataPath ?? app.getPath('userData');
    const dbPath = path.join(basePath, DB_FILENAME); // nextclaw.sqlite

    // Migrate from lobsterai.sqlite to nextclaw.sqlite if needed
    if (!fs.existsSync(dbPath)) {
      const legacyDbPath = path.join(basePath, 'lobsterai.sqlite');
      if (fs.existsSync(legacyDbPath)) {
        console.log('[Migration] Migrating database from lobsterai.sqlite to nextclaw.sqlite');
        try {
          fs.copyFileSync(legacyDbPath, dbPath);
          console.log('[Migration] Database migration successful');
        } catch (error) {
          console.error('[Migration] Failed to migrate database:', error);
        }
      }
    }

    let db = openSqliteDatabaseWithRecovery(basePath, dbPath);

    const autoBackupEnabled = SqliteStore.readSqliteAutoBackupEnabled(db);
    if (autoBackupEnabled) {
      const backupManager = new SqliteBackupManager(basePath);
      const health = backupManager.verifyDatabaseHealth(db);
      if (!health.ok) {
        const healthReason = 'reason' in health ? health.reason : 'unknown reason';
        console.warn(`[SqliteBackup] Startup health check failed: ${healthReason}`);
        try {
          db.close();
        } catch {
          // Ignore close failures before restore.
        }
        const restoreResult = backupManager.restoreLatestBackup(dbPath);
        if (!restoreResult.restored) {
          console.warn('[SqliteBackup] No valid snapshot was restored; continuing with database reinitialization');
        }
        db = openSqliteDatabaseWithRecovery(basePath, dbPath);
      }
    }

    const store = new SqliteStore(db, dbPath);
    store.initializeTables(basePath);
    return store;
  }

  private initializeTables(basePath: string) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS kv (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    // Create cowork tables
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS cowork_sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        claude_session_id TEXT,
        scheduled_task_id TEXT,
        status TEXT NOT NULL DEFAULT 'idle',
        pinned INTEGER NOT NULL DEFAULT 0,
        pin_order INTEGER,
        cwd TEXT NOT NULL,
        system_prompt TEXT NOT NULL DEFAULT '',
        model_override TEXT NOT NULL DEFAULT '',
        execution_mode TEXT,
        parent_session_id TEXT,
        forked_from_message_id TEXT,
        forked_at INTEGER,
        fork_mode TEXT NOT NULL DEFAULT 'none',
        fork_workspace_path TEXT,
        fork_git_branch TEXT,
        fork_git_base_ref TEXT,
        goal_json TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS cowork_messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        type TEXT NOT NULL,
        content TEXT NOT NULL,
        metadata TEXT,
        created_at INTEGER NOT NULL,
        sequence INTEGER,
        FOREIGN KEY (session_id) REFERENCES cowork_sessions(id) ON DELETE CASCADE
      );
    `);

    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_cowork_messages_session_id ON cowork_messages(session_id);
    `);

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS cowork_session_capsules (
        session_id TEXT PRIMARY KEY,
        version INTEGER NOT NULL,
        revision INTEGER NOT NULL,
        capsule_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        last_source TEXT NOT NULL,
        last_compacted_at INTEGER,
        FOREIGN KEY (session_id) REFERENCES cowork_sessions(id) ON DELETE CASCADE
      );
    `);

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS cowork_config (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    initializeLibraryTables(this.db);

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS user_memories (
        id TEXT PRIMARY KEY,
        text TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        confidence REAL NOT NULL DEFAULT 0.75,
        is_explicit INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'created',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        last_used_at INTEGER
      );
    `);

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS user_memory_sources (
        id TEXT PRIMARY KEY,
        memory_id TEXT NOT NULL,
        session_id TEXT,
        message_id TEXT,
        role TEXT NOT NULL DEFAULT 'system',
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (memory_id) REFERENCES user_memories(id) ON DELETE CASCADE
      );
    `);

    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_user_memories_status_updated_at
      ON user_memories(status, updated_at DESC);
    `);
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_user_memories_fingerprint
      ON user_memories(fingerprint);
    `);
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_user_memory_sources_session_id
      ON user_memory_sources(session_id, is_active);
    `);
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_user_memory_sources_memory_id
      ON user_memory_sources(memory_id, is_active);
    `);

    // Create agents table
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS agents (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        system_prompt TEXT NOT NULL DEFAULT '',
        identity TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL DEFAULT '',
        working_directory TEXT NOT NULL DEFAULT '',
        icon TEXT NOT NULL DEFAULT '',
        skill_ids TEXT NOT NULL DEFAULT '[]',
        subagent_allow_agent_ids TEXT NOT NULL DEFAULT '[]',
        enabled INTEGER NOT NULL DEFAULT 1,
        pinned INTEGER NOT NULL DEFAULT 0,
        pin_order INTEGER,
        sort_order INTEGER,
        is_default INTEGER NOT NULL DEFAULT 0,
        source TEXT NOT NULL DEFAULT 'custom',
        preset_id TEXT NOT NULL DEFAULT '',
        dialog_main_title TEXT,
        dialog_sub_title TEXT,
        last_used_at INTEGER,
        sidebar_read_at INTEGER,
        agents_view_read_at INTEGER,
        quick_commands TEXT,
        market_update_time TEXT,
        market_content_update_time TEXT,
        usage_example TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    // Create MCP servers table
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS mcp_servers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        description TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        transport_type TEXT NOT NULL DEFAULT 'stdio',
        config_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS mcp_launch_resolutions (
        server_id TEXT PRIMARY KEY,
        resolver_kind TEXT NOT NULL,
        source_fingerprint TEXT NOT NULL,
        status TEXT NOT NULL,
        package_name TEXT,
        requested_version TEXT,
        resolved_version TEXT,
        install_dir TEXT,
        command TEXT,
        args_json TEXT,
        env_json TEXT,
        error TEXT,
        installed_at INTEGER,
        resolved_at INTEGER,
        last_probe_at INTEGER,
        last_probe_status TEXT,
        updated_at INTEGER NOT NULL
      );
    `);

    // Create user plugins table
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS user_plugins (
        plugin_id TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        spec TEXT NOT NULL,
        registry TEXT,
        version TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        installed_at INTEGER NOT NULL
      );
    `);

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS subagent_runs (
        id TEXT PRIMARY KEY,
        parent_session_id TEXT NOT NULL,
        session_key TEXT,
        child_cowork_session_id TEXT,
        agent_id TEXT,
        task TEXT,
        label TEXT,
        status TEXT NOT NULL DEFAULT 'running',
        created_at INTEGER NOT NULL,
        ended_at INTEGER
      );
    `);
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_subagent_runs_parent_session_id
      ON subagent_runs(parent_session_id);
    `);
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_subagent_runs_agent_id
      ON subagent_runs(agent_id);
    `);
    // Subagent messages table — stores fetched conversation history locally
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS subagent_messages (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        type TEXT NOT NULL,
        content TEXT NOT NULL DEFAULT '',
        metadata TEXT,
        created_at INTEGER NOT NULL,
        sequence INTEGER NOT NULL DEFAULT 0
      );
    `);
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_subagent_messages_run_id
      ON subagent_messages(run_id);
    `);

    // Migration: add messages_persisted column to subagent_runs
    try {
      const subagentCols = this.db.pragma('table_info(subagent_runs)') as Array<{ name: string }>;
      if (!subagentCols.some(c => c.name === 'messages_persisted')) {
        this.db.exec('ALTER TABLE subagent_runs ADD COLUMN messages_persisted INTEGER NOT NULL DEFAULT 0;');
        this.didRunMigration = true;
      }
      if (!subagentCols.some(c => c.name === 'child_cowork_session_id')) {
        this.db.exec('ALTER TABLE subagent_runs ADD COLUMN child_cowork_session_id TEXT;');
        this.didRunMigration = true;
      }
    } catch {
      // Migration not needed
    }

    try {
      this.db.exec(`
        CREATE INDEX IF NOT EXISTS idx_subagent_runs_child_cowork_session_id
        ON subagent_runs(child_cowork_session_id);
      `);
    } catch {
      // Migration not needed
    }

    // Migration: add config column to user_plugins
    try {
      const pluginCols = this.db.pragma('table_info(user_plugins)') as Array<{ name: string }>;
      if (!pluginCols.some(c => c.name === 'config')) {
        this.db.exec('ALTER TABLE user_plugins ADD COLUMN config TEXT;');
        this.didRunMigration = true;
      }
    } catch {
      // Migration not needed
    }

    // Migrations - safely add columns if they don't exist
    try {
      // Check if execution_mode column exists
      const columns = this.db.pragma('table_info(cowork_sessions)') as Array<{ name: string }>;
      const colNames = columns.map((c) => c.name);

      if (!colNames.includes('execution_mode')) {
        this.db.exec('ALTER TABLE cowork_sessions ADD COLUMN execution_mode TEXT;');
        this.didRunMigration = true;
      }

      if (!colNames.includes('pinned')) {
        this.db.exec('ALTER TABLE cowork_sessions ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;');
        this.didRunMigration = true;
      }

      if (!colNames.includes('pin_order')) {
        this.db.exec('ALTER TABLE cowork_sessions ADD COLUMN pin_order INTEGER;');
        this.didRunMigration = true;
      }

      if (!colNames.includes('active_skill_ids')) {
        this.db.exec('ALTER TABLE cowork_sessions ADD COLUMN active_skill_ids TEXT;');
        this.didRunMigration = true;
      }

      if (!colNames.includes('model_override')) {
        this.db.exec("ALTER TABLE cowork_sessions ADD COLUMN model_override TEXT NOT NULL DEFAULT '';");
        this.didRunMigration = true;
      }

      if (!colNames.includes('scheduled_task_id')) {
        this.db.exec('ALTER TABLE cowork_sessions ADD COLUMN scheduled_task_id TEXT;');
        this.didRunMigration = true;
      }

      if (!colNames.includes('parent_session_id')) {
        this.db.exec('ALTER TABLE cowork_sessions ADD COLUMN parent_session_id TEXT;');
        this.didRunMigration = true;
      }

      if (!colNames.includes('forked_from_message_id')) {
        this.db.exec('ALTER TABLE cowork_sessions ADD COLUMN forked_from_message_id TEXT;');
        this.didRunMigration = true;
      }

      if (!colNames.includes('forked_at')) {
        this.db.exec('ALTER TABLE cowork_sessions ADD COLUMN forked_at INTEGER;');
        this.didRunMigration = true;
      }

      if (!colNames.includes('fork_mode')) {
        this.db.exec("ALTER TABLE cowork_sessions ADD COLUMN fork_mode TEXT NOT NULL DEFAULT 'none';");
        this.didRunMigration = true;
      }

      if (!colNames.includes('fork_workspace_path')) {
        this.db.exec('ALTER TABLE cowork_sessions ADD COLUMN fork_workspace_path TEXT;');
        this.didRunMigration = true;
      }

      if (!colNames.includes('fork_git_branch')) {
        this.db.exec('ALTER TABLE cowork_sessions ADD COLUMN fork_git_branch TEXT;');
        this.didRunMigration = true;
      }

      if (!colNames.includes('fork_git_base_ref')) {
        this.db.exec('ALTER TABLE cowork_sessions ADD COLUMN fork_git_base_ref TEXT;');
        this.didRunMigration = true;
      }

      if (!colNames.includes('goal_json')) {
        this.db.exec('ALTER TABLE cowork_sessions ADD COLUMN goal_json TEXT;');
        this.didRunMigration = true;
      }

      // Migration: Add sequence column to cowork_messages
      const msgColumns = this.db.pragma('table_info(cowork_messages)') as Array<{ name: string }>;
      const msgColNames = msgColumns.map(c => c.name);

      if (!msgColNames.includes('sequence')) {
        this.db.exec('ALTER TABLE cowork_messages ADD COLUMN sequence INTEGER');
        this.didRunMigration = true;

        // Assign sequence numbers to existing messages ordered by created_at + ROWID
        this.db.exec(`
          WITH numbered AS (
            SELECT id, ROW_NUMBER() OVER (
              PARTITION BY session_id
              ORDER BY created_at ASC, ROWID ASC
            ) as seq
            FROM cowork_messages
          )
          UPDATE cowork_messages
          SET sequence = (SELECT seq FROM numbered WHERE numbered.id = cowork_messages.id)
        `);
      }
    } catch {
      // Column already exists or migration not needed.
    }

    try {
      const pinnedResult = this.db.prepare('UPDATE cowork_sessions SET pinned = 0 WHERE pinned IS NULL;').run();
      const pinOrderResult = this.db
        .prepare('UPDATE cowork_sessions SET pin_order = updated_at WHERE pinned = 1 AND pin_order IS NULL;')
        .run();
      const unpinnedResult = this.db
        .prepare('UPDATE cowork_sessions SET pin_order = NULL WHERE pinned = 0 AND pin_order IS NOT NULL;')
        .run();
      if (pinnedResult.changes > 0 || pinOrderResult.changes > 0 || unpinnedResult.changes > 0) {
        this.didRunMigration = true;
      }
    } catch {
      // Column might not exist yet.
    }

    // Migration: Add agent_id column to cowork_sessions
    try {
      const sessionCols = this.db.pragma('table_info(cowork_sessions)') as Array<{ name: string }>;
      const sessionColNames = sessionCols.map(c => c.name);
      if (!sessionColNames.includes('agent_id')) {
        this.db.exec(
          "ALTER TABLE cowork_sessions ADD COLUMN agent_id TEXT NOT NULL DEFAULT 'main';",
        );
        this.didRunMigration = true;
      }
    } catch {
      // Column already exists or migration not needed.
    }

    // Migration: 账号级数据隔离（2026-09-23）。
    //
    // 背景：退出登录后换账号登录，新账号会完整看到上一个账号的会话列表与长期记忆——
    // 因为这两张表过去没有任何账号维度，读写都是设备级全量。
    //
    // 处理方式刻意选了"加列 + 读侧过滤"而不是"按账号分库"：
    // 分库要挪动/复制现有库文件，而本机是唯一数据源，一旦时机或条件写错就是不可逆的
    // 数据事故；加列则零数据移动，最坏情况只是过滤没生效（回到今天的行为），可随时回退。
    //
    // 存量行一律回填 'local'（未登录归属）。已登录的老用户不会因此丢历史：登录时由
    // claimUnownedAccountDataForAccount 把 local 行整体认领给首个登录账号（一次性，
    // 由 kv 标记把关）。若不做认领，升级后所有老用户的会话会"凭空消失"。
    try {
      const addOwnerColumn = (table: string) => {
        const cols = this.db.pragma(`table_info(${table})`) as Array<{ name: string }>;
        if (cols.some(c => c.name === 'owner_account_key')) return;
        this.db.exec(
          `ALTER TABLE ${table} ADD COLUMN owner_account_key TEXT NOT NULL DEFAULT '${LOCAL_ACCOUNT_OWNER_KEY}';`,
        );
        this.didRunMigration = true;
      };
      addOwnerColumn('cowork_sessions');
      addOwnerColumn('user_memories');
      this.db.exec(`
        CREATE INDEX IF NOT EXISTS idx_cowork_sessions_owner_account
        ON cowork_sessions(owner_account_key, updated_at DESC);
      `);
      this.db.exec(`
        CREATE INDEX IF NOT EXISTS idx_user_memories_owner_account
        ON user_memories(owner_account_key, updated_at DESC);
      `);
    } catch {
      // Column already exists or migration not needed.
    }

    // Migration: Add working_directory / employee-market columns to agents
    try {
      const agentCols = this.db.pragma('table_info(agents)') as Array<{ name: string }>;
      const agentColNames = agentCols.map(c => c.name);
      if (!agentColNames.includes('working_directory')) {
        this.db.exec("ALTER TABLE agents ADD COLUMN working_directory TEXT NOT NULL DEFAULT '';");
        this.didRunMigration = true;
      }
      if (!agentColNames.includes('pinned')) {
        this.db.exec('ALTER TABLE agents ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;');
        this.didRunMigration = true;
      }
      if (!agentColNames.includes('pin_order')) {
        this.db.exec('ALTER TABLE agents ADD COLUMN pin_order INTEGER;');
        this.didRunMigration = true;
      }
      if (!agentColNames.includes('dialog_main_title')) {
        this.db.exec('ALTER TABLE agents ADD COLUMN dialog_main_title TEXT;');
        this.didRunMigration = true;
      }
      if (!agentColNames.includes('dialog_sub_title')) {
        this.db.exec('ALTER TABLE agents ADD COLUMN dialog_sub_title TEXT;');
        this.didRunMigration = true;
      }
      if (!agentColNames.includes('last_used_at')) {
        this.db.exec('ALTER TABLE agents ADD COLUMN last_used_at INTEGER;');
        this.didRunMigration = true;
      }
      if (!agentColNames.includes('sidebar_read_at')) {
        this.db.exec('ALTER TABLE agents ADD COLUMN sidebar_read_at INTEGER;');
        this.didRunMigration = true;
      }
      if (!agentColNames.includes('agents_view_read_at')) {
        this.db.exec('ALTER TABLE agents ADD COLUMN agents_view_read_at INTEGER;');
        this.didRunMigration = true;
      }
      if (!agentColNames.includes('sidebar_read_at') || !agentColNames.includes('agents_view_read_at')) {
        // 仅在本次启动新增过 read_at 列（存量升级）时执行一次初始化已读；
        // 不能每次启动都跑，否则新员工只要用过（last_used_at 非空）红点会被悄悄填掉
        this.db.exec(`
          UPDATE agents
          SET sidebar_read_at = COALESCE(sidebar_read_at, last_used_at),
              agents_view_read_at = COALESCE(agents_view_read_at, last_used_at)
          WHERE last_used_at IS NOT NULL
        `);
      }
      if (!agentColNames.includes('quick_commands')) {
        this.db.exec('ALTER TABLE agents ADD COLUMN quick_commands TEXT;');
        this.didRunMigration = true;
      }
      if (!agentColNames.includes('market_update_time')) {
        this.db.exec('ALTER TABLE agents ADD COLUMN market_update_time TEXT;');
        this.didRunMigration = true;
      }
      if (!agentColNames.includes('market_content_update_time')) {
        this.db.exec('ALTER TABLE agents ADD COLUMN market_content_update_time TEXT;');
        this.didRunMigration = true;
      }
      if (!agentColNames.includes('usage_example')) {
        this.db.exec('ALTER TABLE agents ADD COLUMN usage_example TEXT;');
        this.didRunMigration = true;
      }
      if (!agentColNames.includes('sort_order')) {
        this.db.exec('ALTER TABLE agents ADD COLUMN sort_order INTEGER;');
        this.didRunMigration = true;
      }
      if (!agentColNames.includes('subagent_allow_agent_ids')) {
        this.db.exec("ALTER TABLE agents ADD COLUMN subagent_allow_agent_ids TEXT NOT NULL DEFAULT '[]';");
        this.didRunMigration = true;
      }
    } catch {
      // Column already exists or migration not needed.
    }

    try {
      const pinnedAgentResult = this.db.prepare('UPDATE agents SET pinned = 0 WHERE pinned IS NULL;').run();
      const pinOrderAgentResult = this.db
        .prepare('UPDATE agents SET pin_order = updated_at WHERE pinned = 1 AND pin_order IS NULL;')
        .run();
      const unpinnedAgentResult = this.db
        .prepare('UPDATE agents SET pin_order = NULL WHERE pinned = 0 AND pin_order IS NOT NULL;')
        .run();
      if (pinnedAgentResult.changes > 0 || pinOrderAgentResult.changes > 0 || unpinnedAgentResult.changes > 0) {
        this.didRunMigration = true;
      }
    } catch {
      // Columns might not exist yet.
    }

    // Migration: Ensure default agent exists and legacy display values are upgraded.
    try {
      const mainAgent = this.db
        .prepare('SELECT id, name, icon FROM agents WHERE id = ?')
        .get(AgentId.Main) as { id: string; name: string; icon: string } | undefined;
      if (!mainAgent) {
        const now = Date.now();
        // Read existing systemPrompt from cowork_config to inherit into main agent
        let existingSystemPrompt = '';
        try {
          const spRow = this.db
            .prepare("SELECT value FROM cowork_config WHERE key = 'systemPrompt'")
            .get() as { value: string } | undefined;
          if (spRow?.value) {
            existingSystemPrompt = spRow.value;
          }
        } catch {
          // No existing systemPrompt
        }
        this.db
          .prepare(
            `
          INSERT INTO agents (id, name, description, system_prompt, identity, model, icon, skill_ids, enabled, is_default, source, preset_id, dialog_main_title, dialog_sub_title, created_at, updated_at)
          VALUES (?, ?, '', ?, '', '', ?, '[]', 1, 1, 'custom', '', NULL, NULL, ?, ?)
        `,
          )
          .run(AgentId.Main, DefaultAgentProfile.Name, existingSystemPrompt, DefaultAgentAvatarIcon, now, now);
      } else {
        const normalizedName = mainAgent.name.trim();
        const shouldUpgradeName = !normalizedName || normalizedName.toLowerCase() === LegacyAgentName.Main;
        if (shouldUpgradeName) {
          this.db
            .prepare('UPDATE agents SET name = ?, updated_at = ? WHERE id = ?')
            .run(DefaultAgentProfile.Name, Date.now(), AgentId.Main);
          this.didRunMigration = true;
        }

        // Reset main agent's dialog_main_title to NULL if it's a legacy placeholder value
        // so it uses the default i18n translation instead.
        try {
          const result = this.db
            .prepare(
              `UPDATE agents
               SET dialog_main_title = NULL
               WHERE id = ? AND (dialog_main_title = 'main' OR dialog_main_title = '')`,
            )
            .run(AgentId.Main);
          if (result.changes > 0) {
            this.didRunMigration = true;
          }
        } catch {
          // Migration not needed or already applied.
        }
      }
    } catch (error) {
      console.warn('[SqliteStore] failed to ensure default agent:', error);
    }

    // Migration: Preserve the existing agent display order in the new explicit sort column.
    try {
      const rows = this.db
        .prepare(
          `
          SELECT id
          FROM agents
          WHERE sort_order IS NULL
          ORDER BY is_default DESC, created_at ASC, id ASC
        `,
        )
        .all() as Array<{ id: string }>;

      if (rows.length > 0) {
        const updateSortOrder = this.db.prepare('UPDATE agents SET sort_order = ? WHERE id = ?');
        const backfillSortOrder = this.db.transaction((agents: Array<{ id: string }>) => {
          agents.forEach((agent, index) => {
            updateSortOrder.run(index + 1, agent.id);
          });
        });
        backfillSortOrder(rows);
        this.didRunMigration = true;
      }
    } catch (error) {
      console.warn('[SqliteStore] failed to backfill agent sort order:', error);
    }

    // Migration: Replace legacy text/emoji/designed agent icons with the latest SVG avatar format.
    try {
      const rows = this.db
        .prepare('SELECT id, icon FROM agents')
        .all() as Array<{ id: string; icon: string }>;
      const updates = rows
        .map((row) => ({ id: row.id, icon: normalizeAgentAvatarIcon(row.icon) }))
        .filter((row, index) => row.icon !== rows[index].icon);

      if (updates.length > 0) {
        const now = Date.now();
        const updateIcon = this.db.prepare('UPDATE agents SET icon = ?, updated_at = ? WHERE id = ?');
        const migrateIcons = this.db.transaction((agents: Array<{ id: string; icon: string }>) => {
          for (const agent of agents) {
            updateIcon.run(agent.icon, now, agent.id);
          }
        });
        migrateIcons(updates);
        this.didRunMigration = true;
      }
    } catch (error) {
      console.warn('[SqliteStore] failed to migrate agent avatar icons:', error);
    }

    // Migration: Backfill agent working directories from the legacy global cwd once.
    try {
      if (this.get<string>(AGENT_WORKING_DIRECTORY_BACKFILL_KEY) !== '1') {
        const cwdRow = this.db
          .prepare("SELECT value FROM cowork_config WHERE key = 'workingDirectory'")
          .get() as { value: string } | undefined;
        const legacyWorkingDirectory = cwdRow?.value?.trim() || '';
        if (legacyWorkingDirectory) {
          const result = this.db
            .prepare(
              `UPDATE agents
               SET working_directory = ?, updated_at = ?
               WHERE TRIM(COALESCE(working_directory, '')) = ''`,
            )
            .run(legacyWorkingDirectory, Date.now());
          if (result.changes > 0) {
            this.didRunMigration = true;
          }
        }
        this.set(AGENT_WORKING_DIRECTORY_BACKFILL_KEY, '1');
      }
    } catch (error) {
      console.warn('[SqliteStore] failed to backfill agent working directories:', error);
    }

    try {
      this.db.exec(
        `UPDATE cowork_sessions SET execution_mode = 'local' WHERE execution_mode = 'container';`,
      );
      this.db.exec(`
        UPDATE cowork_config
        SET value = 'local'
        WHERE key = 'executionMode' AND value = 'container';
      `);
      this.didRunMigration = true;
    } catch (error) {
      console.warn('Failed to migrate cowork execution mode:', error);
    }

    this.migrateLegacyMemoryFileToUserMemories();
    this.migrateFromElectronStore(basePath);
  }

  onDidChange<T = unknown>(
    key: string,
    callback: (newValue: T | undefined, oldValue: T | undefined) => void,
  ) {
    const handler = (payload: ChangePayload<T>) => {
      if (payload.key !== key) return;
      callback(payload.newValue, payload.oldValue);
    };
    this.emitter.on('change', handler);
    return () => this.emitter.off('change', handler);
  }

  get<T = unknown>(key: string): T | undefined {
    const row = this.db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    if (!row) return undefined;
    try {
      return JSON.parse(row.value) as T;
    } catch (error) {
      console.warn(`Failed to parse store value for ${key}`, error);
      return undefined;
    }
  }

  set<T = unknown>(key: string, value: T): void {
    const oldValue = this.get<T>(key);
    const now = Date.now();
    this.db
      .prepare(
        `
      INSERT INTO kv (key, value, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        value = excluded.value,
        updated_at = excluded.updated_at
    `,
      )
      .run(key, JSON.stringify(value), now);
    this.emitter.emit('change', { key, newValue: value, oldValue } as ChangePayload<T>);
  }

  delete(key: string): void {
    const oldValue = this.get(key);
    this.db.prepare('DELETE FROM kv WHERE key = ?').run(key);
    this.emitter.emit('change', { key, newValue: undefined, oldValue } as ChangePayload);
  }

  /**
   * 把还没有账号归属的存量数据（owner_account_key = 'local'）整体认领给首个登录账号。
   *
   * 只在第一次认领时执行，之后由 kv 标记把关 —— 否则第二个账号登录时会再把上一个
   * 账号已经认领过的数据抢走。未登录状态（'local'）直接返回，不做任何事。
   *
   * 之所以需要这一步：升级上来的老库里所有行都是 'local'，而读侧按当前账号过滤，
   * 不认领的话老用户登录后历史会话与长期记忆会全部不可见（等于数据丢失的观感）。
   */
  claimUnownedAccountDataForAccount(
    ownerAccountKey: string,
  ): { sessions: number; memories: number } | null {
    if (!ownerAccountKey || ownerAccountKey === LOCAL_ACCOUNT_OWNER_KEY) return null;
    try {
      if (this.get(ACCOUNT_DATA_CLAIM_KEY)) return null;
    } catch {
      return null;
    }

    let claimed: { sessions: number; memories: number };
    try {
      const claim = this.db.transaction(() => ({
        sessions: this.db
          .prepare('UPDATE cowork_sessions SET owner_account_key = ? WHERE owner_account_key = ?')
          .run(ownerAccountKey, LOCAL_ACCOUNT_OWNER_KEY).changes,
        memories: this.db
          .prepare('UPDATE user_memories SET owner_account_key = ? WHERE owner_account_key = ?')
          .run(ownerAccountKey, LOCAL_ACCOUNT_OWNER_KEY).changes,
      }));
      claimed = claim();
    } catch (error) {
      console.warn('[AccountIsolation] failed to claim unowned account data:', error);
      return null;
    }

    // 标记写在事务外：它只是"已经认领过"的栅栏，写失败也不会重复认领出问题——
    // 那时 local 行已经没有了，再认领只会命中 0 行。
    this.set(ACCOUNT_DATA_CLAIM_KEY, {
      ownerAccountKey,
      claimedAt: Date.now(),
      sessions: claimed.sessions,
      memories: claimed.memories,
    });
    console.log(
      `[AccountIsolation] claimed unowned data for ${ownerAccountKey}: `
      + `${claimed.sessions} session(s), ${claimed.memories} memory row(s)`,
    );
    return claimed;
  }

  // Expose database for cowork operations
  getDatabase(): Database.Database {
    return this.db;
  }

  getDbPath(): string {
    return this.dbPath;
  }

  getDidRunMigration(): boolean {
    return this.didRunMigration;
  }

  close(): void {
    this.db.close();
  }

  private static readSqliteAutoBackupEnabled(db: Database.Database): boolean {
    try {
      const row = db.prepare("SELECT value FROM kv WHERE key = 'app_config'").get() as
        | { value: string }
        | undefined;
      if (!row?.value) return false;
      const parsed = JSON.parse(row.value) as { sqliteAutoBackupEnabled?: boolean };
      return parsed.sqliteAutoBackupEnabled === true;
    } catch {
      return false;
    }
  }

  private tryReadLegacyMemoryText(): string {
    const candidates = [
      path.join(process.cwd(), 'MEMORY.md'),
      path.join(app.getAppPath(), 'MEMORY.md'),
      path.join(process.cwd(), 'memory.md'),
      path.join(app.getAppPath(), 'memory.md'),
    ];

    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return fs.readFileSync(candidate, 'utf8');
        }
      } catch {
        // Skip unreadable candidates.
      }
    }
    return '';
  }

  private parseLegacyMemoryEntries(raw: string): string[] {
    const normalized = raw.replace(/```[\s\S]*?```/g, ' ');
    const lines = normalized.split(/\r?\n/);
    const entries: string[] = [];
    const seen = new Set<string>();

    for (const line of lines) {
      const match = line.trim().match(/^-+\s*(?:\[[^\]]+\]\s*)?(.+)$/);
      if (!match?.[1]) continue;
      const text = match[1].replace(/\s+/g, ' ').trim();
      if (!text || text.length < 6) continue;
      if (/^\(empty\)$/i.test(text)) continue;
      const key = text.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push(text.length > 360 ? `${text.slice(0, 359)}…` : text);
    }

    return entries.slice(0, 200);
  }

  private memoryFingerprint(text: string): string {
    const normalized = text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return crypto.createHash('sha1').update(normalized).digest('hex');
  }

  private migrateLegacyMemoryFileToUserMemories(): void {
    if (this.get<string>(USER_MEMORIES_MIGRATION_KEY) === '1') {
      return;
    }

    const content = this.tryReadLegacyMemoryText();
    if (!content.trim()) {
      this.set(USER_MEMORIES_MIGRATION_KEY, '1');
      return;
    }

    const entries = this.parseLegacyMemoryEntries(content);
    if (entries.length === 0) {
      this.set(USER_MEMORIES_MIGRATION_KEY, '1');
      return;
    }

    const now = Date.now();
    const insertMemory = this.db.prepare(`
      INSERT INTO user_memories (
        id, text, fingerprint, confidence, is_explicit, status, created_at, updated_at, last_used_at
      ) VALUES (?, ?, ?, ?, 1, 'created', ?, ?, NULL)
    `);
    const insertSource = this.db.prepare(`
      INSERT INTO user_memory_sources (id, memory_id, session_id, message_id, role, is_active, created_at)
      VALUES (?, ?, NULL, NULL, 'system', 1, ?)
    `);
    const checkExisting = this.db.prepare(
      `SELECT id FROM user_memories WHERE fingerprint = ? AND status != 'deleted' LIMIT 1`,
    );

    const migrate = this.db.transaction(() => {
      for (const text of entries) {
        const fingerprint = this.memoryFingerprint(text);
        if (checkExisting.get(fingerprint)) continue;

        const memoryId = crypto.randomUUID();
        insertMemory.run(memoryId, text, fingerprint, 0.9, now, now);
        insertSource.run(crypto.randomUUID(), memoryId, now);
      }
    });

    try {
      migrate();
    } catch (error) {
      console.warn('Failed to migrate legacy MEMORY.md entries:', error);
    }

    this.set(USER_MEMORIES_MIGRATION_KEY, '1');
  }

  private migrateFromElectronStore(userDataPath: string) {
    const row = this.db.prepare('SELECT COUNT(*) as count FROM kv').get() as { count: number };
    if (row.count > 0) return;

    const legacyPath = path.join(userDataPath, 'config.json');
    if (!fs.existsSync(legacyPath)) return;

    try {
      const raw = fs.readFileSync(legacyPath, 'utf8');
      const data = JSON.parse(raw) as Record<string, unknown>;
      if (!data || typeof data !== 'object') return;

      const entries = Object.entries(data);
      if (!entries.length) return;

      const now = Date.now();
      const insert = this.db.prepare(`
        INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?)
      `);
      const migrate = this.db.transaction(() => {
        for (const [key, value] of entries) {
          insert.run(key, JSON.stringify(value), now);
        }
      });

      migrate();
      console.info(`Migrated ${entries.length} entries from electron-store.`);
    } catch (error) {
      console.warn('Failed to migrate electron-store data:', error);
    }
  }

}
