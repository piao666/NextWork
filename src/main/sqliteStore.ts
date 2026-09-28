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
/**
 * 数字员工 / MCP / 插件的一次性认领栅栏。
 *
 * 刻意与 ACCOUNT_DATA_CLAIM_KEY 分开：那个栅栏在会话/记忆上线时（2026-09-23）就写死了，
 * 复用它会让这三张后来才加归属的表永远等不到认领机会。
 * 见 claimUnownedAccountAssetsForAccount。
 */
const ACCOUNT_ASSETS_CLAIM_KEY = 'accountData.ownerClaim.assets.v1.completed';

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
        attributed_task_id TEXT,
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

    // cowork_config 存的是账号私有配置（工作目录 / memory 开关 / embedding 密钥 /
    // dreaming / 人设 systemPrompt），所以主键是 (owner_account_key, key)：换个账号
    // 不该继承上一个账号的工作目录与密钥。老库由 initializeTables 末尾的迁移重建。
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS cowork_config (
        owner_account_key TEXT NOT NULL DEFAULT '${LOCAL_ACCOUNT_OWNER_KEY}',
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (owner_account_key, key)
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
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        transport_type TEXT NOT NULL DEFAULT 'stdio',
        config_json TEXT NOT NULL DEFAULT '{}',
        owner_account_key TEXT NOT NULL DEFAULT '${LOCAL_ACCOUNT_OWNER_KEY}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    // 注：这里的 name 过去是 UNIQUE，MCP 服务器按账号隔离之后刻意去掉了约束 ——
    // "每个账号各有一套同名服务器"本来就是隔离的应有之义。约束拆掉的同时，老库
    // 由 initializeTables 末尾的迁移重建表补齐 owner_account_key 列。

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
    // 主键是 (owner_account_key, plugin_id)：插件按账号各装各的，同 id 在不同账号下
    // 是两条独立记录。老库由下面 "插件按账号隔离" 的迁移重建成这个形状。
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS user_plugins (
        owner_account_key TEXT NOT NULL DEFAULT '${LOCAL_ACCOUNT_OWNER_KEY}',
        plugin_id TEXT NOT NULL,
        source TEXT NOT NULL,
        spec TEXT NOT NULL,
        registry TEXT,
        version TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        installed_at INTEGER NOT NULL,
        config TEXT,
        PRIMARY KEY (owner_account_key, plugin_id)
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

    // Migration: 插件按账号隔离（2026-09-25）。
    //
    // user_plugins 原本是 plugin_id 单主键，语义是"全设备只能装一份同 id 的插件"——
    // 换个账号后不但能看到上一个账号装的插件，而且装同一个插件会命中 addUserPlugin 的
    // ON CONFLICT 把对方的记录直接改写成自己的（对方的插件就此消失）。
    // 这里重建成 (owner_account_key, plugin_id) 复合主键，让"各账号各装各的"成立。
    // SQLite 改不了主键，只能建新表搬数据。
    try {
      const pluginColumns = this.db.pragma('table_info(user_plugins)') as Array<{ name: string }>;
      if (pluginColumns.length > 0 && !pluginColumns.some(c => c.name === 'owner_account_key')) {
        // config 列正常已由上面那段迁移补上；这里再兜一次，避免将来调整顺序时
        // SELECT 到一个不存在的列。
        if (!pluginColumns.some(c => c.name === 'config')) {
          this.db.exec('ALTER TABLE user_plugins ADD COLUMN config TEXT;');
        }
        this.db.exec(`
          CREATE TABLE user_plugins_migrated (
            owner_account_key TEXT NOT NULL DEFAULT '${LOCAL_ACCOUNT_OWNER_KEY}',
            plugin_id TEXT NOT NULL,
            source TEXT NOT NULL,
            spec TEXT NOT NULL,
            registry TEXT,
            version TEXT,
            enabled INTEGER NOT NULL DEFAULT 1,
            installed_at INTEGER NOT NULL,
            config TEXT,
            PRIMARY KEY (owner_account_key, plugin_id)
          );
        `);
        this.db.exec(`
          INSERT INTO user_plugins_migrated
            (owner_account_key, plugin_id, source, spec, registry, version, enabled, installed_at, config)
          SELECT '${LOCAL_ACCOUNT_OWNER_KEY}', plugin_id, source, spec, registry, version,
                 enabled, installed_at, config
          FROM user_plugins;
        `);
        this.db.exec('DROP TABLE user_plugins;');
        this.db.exec('ALTER TABLE user_plugins_migrated RENAME TO user_plugins;');
        this.didRunMigration = true;
      }
    } catch (error) {
      console.warn('[AccountIsolation] failed to migrate user_plugins:', error);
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

      // 定时任务把结果播报进一个 IM 会话时，那个 IM 会话本身不属于这个任务
      // （scheduled_task_id 必须留空，否则侧边栏会把它当任务会话渲染、丢掉 IM
      // 平台的图标和标签，见 AgentTaskRow）。可用户看的恰恰是这个会话，输入框
      // 底部要显示"这个任务真正在用什么模型"，所以单独记一条归属：存任务 id，
      // 展示时回查任务拿 payload.model —— 任务模型后来被兜底换掉也能跟着变。
      if (!colNames.includes('attributed_task_id')) {
        this.db.exec('ALTER TABLE cowork_sessions ADD COLUMN attributed_task_id TEXT;');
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
      // 数字员工（agents）同样按账号分桶。
      //
      // 这里刻意**不**做"每个账号一份 id='main' 的内置助手"：那需要把表重建成
      // (owner_account_key, id) 复合主键（SQLite 改不了主键，只能建新表搬数据），
      // 而且会牵动引擎侧按 agentId 定位 workspace-<agentId> 目录的逻辑。
      // 改为读侧豁免：列表里 is_default=1 的内置助手对所有账号可见（每个账号的会话
      // 默认都挂在它上面，藏起来会让侧栏出现"有会话却没有对应员工"的错位），
      // 用户自建的员工则严格按账号过滤。见 CoworkStore.listAgents。
      addOwnerColumn('agents');
      this.db.exec(`
        CREATE INDEX IF NOT EXISTS idx_cowork_sessions_owner_account
        ON cowork_sessions(owner_account_key, updated_at DESC);
      `);
      this.db.exec(`
        CREATE INDEX IF NOT EXISTS idx_user_memories_owner_account
        ON user_memories(owner_account_key, updated_at DESC);
      `);
      this.db.exec(`
        CREATE INDEX IF NOT EXISTS idx_agents_owner_account
        ON agents(owner_account_key);
      `);
    } catch {
      // Column already exists or migration not needed.
    }

    // Migration: MCP 服务器的账号隔离（2026-09-25）。
    //
    // 除了补归属列，这里还要把 name 上的 UNIQUE 约束拆掉 —— 那条约束的语义是
    // "全设备只能有一个叫这个名字的服务器"，而按账号隔离之后"每个账号各有一套同名
    // 服务器"才是正常的：不拆的话，第二个账号装同一个 MCP（企查查、github 之类）
    // 会直接 INSERT 失败。
    //
    // SQLite 改不了列约束，只能建新表搬数据。mcp_servers 通常只有个位数行，代价可控。
    try {
      const mcpColumns = this.db.pragma('table_info(mcp_servers)') as Array<{ name: string }>;
      if (mcpColumns.length > 0 && !mcpColumns.some(c => c.name === 'owner_account_key')) {
        this.db.exec(`
          CREATE TABLE mcp_servers_migrated (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            enabled INTEGER NOT NULL DEFAULT 1,
            transport_type TEXT NOT NULL DEFAULT 'stdio',
            config_json TEXT NOT NULL DEFAULT '{}',
            owner_account_key TEXT NOT NULL DEFAULT '${LOCAL_ACCOUNT_OWNER_KEY}',
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          );
        `);
        this.db.exec(`
          INSERT INTO mcp_servers_migrated
            (id, name, description, enabled, transport_type, config_json, owner_account_key, created_at, updated_at)
          SELECT id, name, description, enabled, transport_type, config_json,
                 '${LOCAL_ACCOUNT_OWNER_KEY}', created_at, updated_at
          FROM mcp_servers;
        `);
        this.db.exec('DROP TABLE mcp_servers;');
        this.db.exec('ALTER TABLE mcp_servers_migrated RENAME TO mcp_servers;');
        this.didRunMigration = true;
      }
    } catch (error) {
      console.warn('[AccountIsolation] failed to migrate mcp_servers:', error);
    }

    // Migration: cowork_config 的账号隔离（2026-09-27）。
    //
    // 这张表存的是账号私有配置：工作目录、memory 开关、embedding provider 与密钥、
    // dreaming 参数、人设 systemPrompt。原本 key 是主键 —— 一台机器一份，换账号登录后
    // B 直接继承 A 的工作目录与 embedding 密钥（读 getConfig 也就读到了别人的）。
    //
    // 主键要变成 (owner_account_key, key)，而 SQLite 改不了主键，只能重建表。老行统一
    // 落 LOCAL，随后由 claimUnownedAccountAssetsForAccount 归给第一个登录的账号（与
    // agents / mcp_servers / plugins 同一套"第一次认领"逻辑），这样老用户升级后自己的
    // 配置不会凭空消失 —— 不认领的话读侧按账号过滤，配置会全部静默回落到默认值。
    try {
      const configColumns = this.db.pragma('table_info(cowork_config)') as Array<{ name: string }>;
      if (configColumns.length > 0 && !configColumns.some(c => c.name === 'owner_account_key')) {
        this.db.exec(`
          DROP TABLE IF EXISTS cowork_config_legacy;
          ALTER TABLE cowork_config RENAME TO cowork_config_legacy;
          CREATE TABLE cowork_config (
            owner_account_key TEXT NOT NULL DEFAULT '${LOCAL_ACCOUNT_OWNER_KEY}',
            key TEXT NOT NULL,
            value TEXT NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (owner_account_key, key)
          );
          INSERT INTO cowork_config (owner_account_key, key, value, updated_at)
          SELECT '${LOCAL_ACCOUNT_OWNER_KEY}', key, value, updated_at FROM cowork_config_legacy;
          DROP TABLE cowork_config_legacy;
        `);
        this.didRunMigration = true;
      }
    } catch (error) {
      console.warn('[AccountIsolation] failed to migrate cowork_config:', error);
    }

    // Migration: 定时任务的账号归属（2026-09-25）。
    //
    // 定时任务的本体存在引擎侧（cron_jobs），而引擎的归属维度是 store_key —— 那是 home
    // 路径，一台机器一个值，跟登录账号毫无关系，cron.list 也不带账号参数。所以换账号
    // 登录后，界面照旧列出上一个账号的任务（连同它的失败状态与报错），现场观感就是
    // "数据没隔离"。
    //
    // 引擎的 cron.* 不接受自定义字段（见 src/scheduledTask/metaStore.ts 里同一结论），
    // 所以归属只能由 app 侧另存一张表：任务 id → 归属账号键。
    //
    // 这里同样只做"读侧过滤"，不删也不改引擎里的任务 —— A 的任务仍在引擎里、仍会按
    // cron 照跑照报错。要让它随登录态停下，得在引擎侧做到按账号分区（另一批的活）。
    // 本表保证的是：B 看不到 A 的任务。
    try {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS scheduled_task_owner (
          task_id TEXT PRIMARY KEY,
          owner_account_key TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
      `);
      this.db.exec(`
        CREATE INDEX IF NOT EXISTS idx_scheduled_task_owner_account
        ON scheduled_task_owner(owner_account_key);
      `);
    } catch {
      // Table already exists or migration not needed.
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
            .prepare("SELECT value FROM cowork_config WHERE key = 'systemPrompt' AND (owner_account_key = ? OR owner_account_key IS NOT NULL) /* 隔离停用 0928 */")
            .get(LOCAL_ACCOUNT_OWNER_KEY) as { value: string } | undefined;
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
          .prepare("SELECT value FROM cowork_config WHERE key = 'workingDirectory' AND (owner_account_key = ? OR owner_account_key IS NOT NULL) /* 隔离停用 0928 */")
          .get(LOCAL_ACCOUNT_OWNER_KEY) as { value: string } | undefined;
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

  /**
   * 把 fromKey 名下的账号数据整体改挂到 toKey —— 账号归属键**口径升级**时的搬家。
   *
   * 起因 2026-09-27：多企业短信登录通道写的是 `id: String(loginData.userId)`，而那个
   * userId 是**租户内序号**（实测 17800000012 与 17800000063 都是 `"1"`），于是同一
   * 租户下的不同账号共用一个 `account:1` 分区 —— 63 建的定时任务切到 12 仍看得见。
   * 口径改成「手机号优先于 id」（见 accountOwner.ts）之后，每个账号会算出自己的新键，
   * 旧键名下的数据必须跟着搬，否则账号认不出自己旧代码期间写下的任务与会话。
   *
   * 与两个 claim 方法的区别：claim 处理的是 `local`（没有归属的老数据，交给首个登录
   * 账号），这里处理的是**有归属但键算错了**的数据。旧键可以用旧口径对同一个 user
   * 对象精确复算出来，所以这次搬家是精确的、不是"谁先登录谁拿走"。
   *
   * 幂等：搬完 fromKey 名下就没有行了，重复调用命中 0 行。
   */
  reassignAccountDataOwner(fromKey: string, toKey: string): Record<string, number> {
    const from = fromKey?.trim();
    const to = toKey?.trim();
    if (!from || !to || from === to) return {};
    // local 不参与：那是"没有归属"的语义，搬家会把升级上来的存量数据误判成某个
    // 账号的私有数据（且 claim 才是它的正路）。
    if (from === LOCAL_ACCOUNT_OWNER_KEY || to === LOCAL_ACCOUNT_OWNER_KEY) return {};
    try {
      const move = this.db.transaction(() => {
        const counts: Record<string, number> = {};
        const simpleMoves: Array<[string, string]> = [
          ['cowork_sessions', 'cowork_sessions'],
          ['user_memories', 'user_memories'],
          ['mcp_servers', 'mcp_servers'],
          ['user_plugins', 'user_plugins'],
          ['scheduled_task_owner', 'scheduled_task_owner'],
        ];
        for (const [name, table] of simpleMoves) {
          counts[name] = this.db
            .prepare(`UPDATE ${table} SET owner_account_key = ? WHERE owner_account_key = ?`)
            .run(to, from).changes;
        }
        // 内置助手（is_default = 1）对每个账号都可见，不算谁的私有数据（与
        // claimUnownedAccountAssetsForAccount 同一个取舍）。
        counts.agents = this.db
          .prepare('UPDATE agents SET owner_account_key = ? WHERE owner_account_key = ? AND is_default = 0')
          .run(to, from).changes;
        // cowork_config 主键是 (owner_account_key, key)：目标键下已经有同名 key 时不搬，
        // 源行留在旧键（旧键不会再被任何账号读到）。宁可少搬一条，也不覆盖目标侧的现值。
        counts.cowork_config = this.db
          .prepare('UPDATE OR IGNORE cowork_config SET owner_account_key = ? WHERE owner_account_key = ?')
          .run(to, from).changes;
        return counts;
      });
      const counts = move();
      const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
      if (total > 0) {
        console.log(`[AccountIsolation] reassigned data ${from} → ${to}: ${JSON.stringify(counts)}`);
      }
      return counts;
    } catch (error) {
      console.warn('[AccountIsolation] failed to reassign account data owner:', error);
      return {};
    }
  }

  /**
   * 认领还没有归属的数字员工、MCP 服务器、插件与账号私有配置。
   *
   * 与 claimUnownedAccountDataForAccount 分开是**必须**的，不是风格取舍：那个方法用的
   * 栅栏（`accountData.ownerClaim.v1.completed`）在 2026-09-23 会话/记忆上线时就写死了，
   * 复用同一个栅栏会让后来才加归属的这几张表永远等不到认领机会 —— 老用户升级后数字
   * 员工、MCP、插件列表会全是空的（数据还在，只是没人认领，读侧按账号过滤掉了）。
   * 各自独立的栅栏让每张表都有自己的"第一次"。
   *
   * 数字员工里 is_default = 1 的内置助手不认领：它对所有账号都可见（见 initializeTables
   * 里 agents 的说明），认领了反而会把它变成首个登录账号的专属。
   */
  claimUnownedAccountAssetsForAccount(
    ownerAccountKey: string,
  ): { agents: number; mcpServers: number; plugins: number; configs: number } | null {
    if (!ownerAccountKey || ownerAccountKey === LOCAL_ACCOUNT_OWNER_KEY) return null;
    try {
      if (this.get(ACCOUNT_ASSETS_CLAIM_KEY)) return null;
    } catch {
      return null;
    }

    let claimed: { agents: number; mcpServers: number; plugins: number; configs: number };
    try {
      const claim = this.db.transaction(() => ({
        agents: this.db
          .prepare(
            'UPDATE agents SET owner_account_key = ? WHERE owner_account_key = ? AND is_default = 0',
          )
          .run(ownerAccountKey, LOCAL_ACCOUNT_OWNER_KEY).changes,
        mcpServers: this.db
          .prepare('UPDATE mcp_servers SET owner_account_key = ? WHERE owner_account_key = ?')
          .run(ownerAccountKey, LOCAL_ACCOUNT_OWNER_KEY).changes,
        plugins: this.db
          .prepare('UPDATE user_plugins SET owner_account_key = ? WHERE owner_account_key = ?')
          .run(ownerAccountKey, LOCAL_ACCOUNT_OWNER_KEY).changes,
        // 账号私有配置（工作目录 / embedding 密钥 / 人设等）同样只认领一次。
        configs: this.db
          .prepare('UPDATE cowork_config SET owner_account_key = ? WHERE owner_account_key = ?')
          .run(ownerAccountKey, LOCAL_ACCOUNT_OWNER_KEY).changes,
      }));
      claimed = claim();
    } catch (error) {
      console.warn('[AccountIsolation] failed to claim unowned account assets:', error);
      return null;
    }

    this.set(ACCOUNT_ASSETS_CLAIM_KEY, {
      ownerAccountKey,
      claimedAt: Date.now(),
      agents: claimed.agents,
      mcpServers: claimed.mcpServers,
      plugins: claimed.plugins,
      configs: claimed.configs,
    });
    console.log(
      `[AccountIsolation] claimed unowned assets for ${ownerAccountKey}: `
      + `${claimed.agents} agent(s), ${claimed.mcpServers} mcp server(s), `
      + `${claimed.plugins} plugin(s), ${claimed.configs} config value(s)`,
    );
    return claimed;
  }

  /**
   * 定时任务的账号归属（task_id → 归属账号键）。
   *
   * 引擎侧的 cron.list 不带账号参数、cron_jobs 表也没有账号列，所以"这条任务是谁建的"
   * 只能由 app 侧记在这里。过滤落在 CronJobService.resolveVisibleJobIds。
   */
  listScheduledTaskOwners(): Map<string, string> {
    try {
      const rows = this.db
        .prepare('SELECT task_id, owner_account_key FROM scheduled_task_owner')
        .all() as Array<{ task_id: string; owner_account_key: string }>;
      return new Map(rows.map(row => [row.task_id, row.owner_account_key]));
    } catch (error) {
      console.warn('[AccountIsolation] failed to list scheduled task owners:', error);
      return new Map();
    }
  }

  /**
   * 登记定时任务的归属。
   *
   * 调用方只在"这条任务此前没有归属"时写（存量任务在首次被读到时就地认领给当前账号，
   * 与 claimUnownedAccountDataForAccount 的取舍一致），所以 ON CONFLICT 的覆盖分支
   * 实际不会被"后来的账号抢走已有归属"这条路径命中。
   */
  saveScheduledTaskOwners(entries: ReadonlyArray<readonly [string, string]>): void {
    const rows = entries.filter(([taskId, ownerKey]) => taskId && ownerKey);
    if (rows.length === 0) return;
    try {
      const stmt = this.db.prepare(`
        INSERT INTO scheduled_task_owner (task_id, owner_account_key, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(task_id) DO UPDATE SET
          owner_account_key = excluded.owner_account_key,
          updated_at = excluded.updated_at
      `);
      const now = Date.now();
      const tx = this.db.transaction(() => {
        for (const [taskId, ownerKey] of rows) stmt.run(taskId, ownerKey, now);
      });
      tx();
    } catch (error) {
      console.warn('[AccountIsolation] failed to save scheduled task owners:', error);
    }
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
