import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Selectable } from "kysely";
import { getNodeSqliteKysely } from "../../infra/kysely-sync.js";
import { ensureColumn, tableExists } from "../../state/openclaw-state-db-schema-helpers.js";
import { OPENCLAW_STATE_SCHEMA_SQL } from "../../state/openclaw-state-schema.js";
import type { DB as OpenClawStateDatabase } from "../../state/openclaw-state-db.generated.js";
import {
  openOpenClawStateDatabase,
  runOpenClawStateWriteTransaction,
  type OpenClawStateDatabaseOptions,
} from "../../state/openclaw-state-db.js";
// 1127：回填模块是叶子（不反向依赖本文件 / rollback-chain），引入不成环。
import { backfillRollbackChainFromLegacy } from "./rollback-chain-backfill.js";

export type SkillWorkshopDatabase = Pick<
  OpenClawStateDatabase,
  | "skill_workshop_proposal_events"
  | "skill_workshop_proposal_rollbacks"
  | "skill_workshop_proposals"
  | "skill_workshop_collection_reviews"
  | "skill_workshop_rollback_chain"
>;
export type SkillProposalRow = Selectable<SkillWorkshopDatabase["skill_workshop_proposals"]>;
export type SkillWorkshopStoreOptions = {
  env?: NodeJS.ProcessEnv;
  stateDir?: string;
};

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS skill_workshop_proposals (
  proposal_id TEXT NOT NULL PRIMARY KEY,
  record_json TEXT NOT NULL,
  owner_agent_id TEXT,
  workspace_dir TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('create', 'update')),
  status TEXT NOT NULL CHECK (status IN ('pending', 'applied', 'rejected', 'quarantined', 'stale')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  draft_hash TEXT NOT NULL,
  origin_agent_id TEXT,
  origin_session_key TEXT,
  origin_run_id TEXT,
  origin_message_id TEXT,
  applied_at TEXT,
  rejected_at TEXT,
  quarantined_at TEXT,
  stale_at TEXT,
  status_reason TEXT,
  claim_released_time INTEGER
) STRICT;

CREATE TABLE IF NOT EXISTS skill_workshop_collection_reviews (
  review_id TEXT NOT NULL PRIMARY KEY,
  workspace_dir TEXT NOT NULL,
  backup_id TEXT NOT NULL,
  create_time INTEGER NOT NULL,
  kept_names_json TEXT NOT NULL,
  written_names_json TEXT NOT NULL,
  dropped_json TEXT NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS idx_skill_workshop_collection_reviews_workspace_time
  ON skill_workshop_collection_reviews(workspace_dir, create_time DESC, review_id DESC);

CREATE TABLE IF NOT EXISTS skill_workshop_proposal_rollbacks (
  proposal_id TEXT NOT NULL PRIMARY KEY,
  written_at TEXT NOT NULL,
  target_skill_file TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('create', 'update')),
  previous_content_hash TEXT,
  previous_content TEXT,
  support_files_json TEXT,
  FOREIGN KEY (proposal_id) REFERENCES skill_workshop_proposals(proposal_id) ON DELETE CASCADE
) STRICT;

CREATE TABLE IF NOT EXISTS skill_workshop_proposal_events (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE,
  proposal_id TEXT NOT NULL,
  proposed_version TEXT NOT NULL,
  revision_hash TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'created',
    'revised',
    'evaluation_completed',
    'applied',
    'rejected',
    'quarantined',
    'stale'
  )),
  occurred_at TEXT NOT NULL,
  actor_json TEXT NOT NULL,
  correlation_id TEXT,
  payload_json TEXT,
  FOREIGN KEY (proposal_id) REFERENCES skill_workshop_proposals(proposal_id) ON DELETE CASCADE
) STRICT;

CREATE INDEX IF NOT EXISTS idx_skill_workshop_proposal_events_proposal
  ON skill_workshop_proposal_events(proposal_id, sequence);
`;
const ensuredDatabases = new WeakSet<DatabaseSync>();

/**
 * 1127 根因修复：多级回退链表 `skill_workshop_rollback_chain` 此前**从未在真实
 * 环境被建出来过**。
 *
 * 病史：这张表是 11-17（13129b920，S4）加的，当时只在
 * `openclaw-state-schema.sql` 写了 DDL、在 `openclaw-state-db-contract.ts`
 * 登记成 LAZY_ADDITIVE_STATE_TABLES，**没人补 feature-local 的建表入口** ——
 * 本文件的 `SCHEMA_SQL` 漏了它。惰性表的约定正是「等 feature-local ensure 来建」。
 * 后果：`appendRollbackChainEntry` 见表不存在就静默 `return null`，apply 采纳
 * 时一条链记录都没写进去；rollback 读链恒为空 ⇒ `skipped: no rollback chain`
 * ⇒ 前端弹「该技能暂无可回退的版本」。**上线以来所有已采纳提案全部回退不了。**
 *
 * 为什么测试是绿的：`rollback-chain.apply-hook.test` / `service.test` 的夹具
 * 自己 `DELETE FROM skill_workshop_rollback_chain`（测试环境由全局 schema 预建了
 * 全表），等于绕开了真实的建表路径。回归测试见
 * `rollback-chain.real-schema.test.ts`（不预建链表，复刻真实路径）。
 *
 * 实锤：1127 测试机（limengke Intel Mac，NextWorkTest）取证 —— 库里工坊四张
 * 表齐全、唯独没有链表；28 条已应用提案里 19 条的快照内容都躺在旧表
 * `skill_workshop_proposal_rollbacks` 里；网关日志里两次
 * `skills.proposals.rollback` 都正常返回（即 skipped）。
 *
 * 修法：与上游惰性表同一模式（见 `cron/store/run-receipt-store.ts` 的
 * `ensureCronRunReceiptSchema`）—— 从全局 schema.sql 按「起止标记」切片建表，
 * 不在本文件再抄一份 DDL，保证权威来源只有一处。
 */
const ROLLBACK_CHAIN_SCHEMA_START = "CREATE TABLE IF NOT EXISTS skill_workshop_rollback_chain (";
const ROLLBACK_CHAIN_SCHEMA_END =
  "ON skill_workshop_rollback_chain(target_skill_file, applied_at);";

function ensureRollbackChainSchema(db: DatabaseSync): void {
  const start = OPENCLAW_STATE_SCHEMA_SQL.indexOf(ROLLBACK_CHAIN_SCHEMA_START);
  const endMarker = OPENCLAW_STATE_SCHEMA_SQL.indexOf(ROLLBACK_CHAIN_SCHEMA_END, start);
  if (start < 0 || endMarker < start) {
    throw new Error("OpenClaw skill workshop rollback chain schema marker is missing.");
  }
  // sqlite-allow-raw -- Feature-local additive schema DDL sliced from the canonical schema.
  db.exec(
    OPENCLAW_STATE_SCHEMA_SQL.slice(
      start,
      endMarker + ROLLBACK_CHAIN_SCHEMA_END.length,
    ),
  );
}

/**
 * 1127：保证链表现在存在 —— **不看** `ensuredDatabases` 缓存。
 *
 * 先花一次 `tableExists`（一次 sqlite_master 查询，极轻）；表在就直接返回，
 * 不在才开事务补建 + 回填。读写链的函数（appendRollbackChainEntry /
 * listRollbackChain）走这里，把「链表存在」从「进程生命周期内第一次成立」
 * 变成「每次都成立」。
 *
 * 事务不传 `database`：`runOpenClawStateWriteTransaction` 在没传 database 时
 * 用 `getOpenClawStateDatabaseIfOpen(options)` 取**已打开的同一连接**，所以
 * 事务里操作的就是 `openOpenClawStateDatabase(options)` 返回的那个 `db`。
 *
 * 只读句柄 / 传了外部 database 的场景不能建表，由调用方（rollback-chain 的
 * ensureChainSchema）提前挡掉，这里不再判断。
 */
export function ensureRollbackChainTable(options: OpenClawStateDatabaseOptions = {}): void {
  const database = openOpenClawStateDatabase(options);
  if (tableExists(database.db, "skill_workshop_rollback_chain")) {
    return;
  }
  runOpenClawStateWriteTransaction(
    ({ db }) => {
      // sqlite-allow-raw -- canonical schema 切片。
      ensureRollbackChainSchema(db);
      // 建表的同时回填存量：与建表同一事务，不留「表在数据不在」的中间态。
      backfillRollbackChainFromLegacy(db);
    },
    options,
    { operationLabel: "skill-workshop.rollback-chain.ensure" },
  );
}

export function databaseOptions(
  options: SkillWorkshopStoreOptions = {},
): OpenClawStateDatabaseOptions {
  if (options.stateDir) {
    return {
      ...(options.env ? { env: options.env } : {}),
      path: path.join(path.resolve(options.stateDir), "state", "openclaw.sqlite"),
    };
  }
  return options.env ? { env: options.env } : {};
}

export function ensureSkillWorkshopSchema(options: SkillWorkshopStoreOptions = {}): void {
  const dbOptions = databaseOptions(options);
  const database = openOpenClawStateDatabase(dbOptions);
  if (ensuredDatabases.has(database.db)) {
    // 1127：上面的缓存是「本连接已建过表」，不是「表现在存在」。对绝大多数工坊
    // 表这没问题；但链表必须在**每次**读写前都真的存在 —— 否则一旦表在别的
    // 进程/旧包里被 DROP，缓存认为已建而直接跳过，读写链就又回到「静默跳过」
    // 的老路上。所以这里补一道不依赖缓存的检查（表在时只花一次 sqlite_master 查询）。
    ensureRollbackChainTable(dbOptions);
    return;
  }
  runOpenClawStateWriteTransaction(
    ({ db }) => {
      // sqlite-allow-raw -- Feature-local additive schema DDL; proposal rows use Kysely.
      db.exec(SCHEMA_SQL);
      // 1127：回退链表必须建（见 ensureRollbackChainSchema 的病史注释）。放在
      // SCHEMA_SQL 之后 —— 链表的 proposal_id 有外键指向 skill_workshop_proposals，
      // 依赖的表得先在。
      ensureRollbackChainSchema(db);
      ensureColumn(db, "skill_workshop_proposals", "claim_released_time INTEGER");
      // 1127 存量回填：与建表同一个事务，表存在 ⇔ 数据已补齐，没有中间态。
      // 每次都跑（不是只跑一次）：回填是幂等的（链里已有的行跳过），这样即使
      // 中途用旧包又采纳过提案（只写旧表不写链），下次升上来也会补齐。
      // 失败不抛（函数内部已兜），不让回填问题拖垮工坊建表。
      backfillRollbackChainFromLegacy(db);
    },
    dbOptions,
    { operationLabel: "skill-workshop.schema.ensure" },
  );
  ensuredDatabases.add(database.db);
}

export function openSkillWorkshopStore(options: SkillWorkshopStoreOptions = {}) {
  ensureSkillWorkshopSchema(options);
  const database = openOpenClawStateDatabase(databaseOptions(options));
  return {
    database,
    kysely: getNodeSqliteKysely<SkillWorkshopDatabase>(database.db),
  };
}
