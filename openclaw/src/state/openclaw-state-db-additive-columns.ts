type BareNullableSqliteDatatype = "ANY" | "BLOB" | "INT" | "INTEGER" | "REAL" | "TEXT";
type LazyAdditiveStateColumnDefinition = {
  columnName: string;
  dataType: BareNullableSqliteDatatype;
  tableName: string;
};

// Added after v6 shipped. Every definition stays bare and nullable so older v6
// writers can omit it safely when a newer build has already ensured the column.
export const CLAW_LAZY_ADDITIVE_STATE_COLUMN_DEFINITIONS = [
  { columnName: "bootstrap_content_digest", dataType: "TEXT", tableName: "claw_installs" },
  { columnName: "bootstrap_source_path", dataType: "TEXT", tableName: "claw_installs" },
  { columnName: "desktop_json", dataType: "TEXT", tableName: "worker_environments" },
  { columnName: "bootstrap_install_kind", dataType: "TEXT", tableName: "worker_environments" },
  { columnName: "extension_adapter_identity", dataType: "TEXT", tableName: "claw_package_refs" },
  { columnName: "extension_detected_format", dataType: "TEXT", tableName: "claw_package_refs" },
  { columnName: "extension_format", dataType: "TEXT", tableName: "claw_package_refs" },
  { columnName: "extension_id", dataType: "TEXT", tableName: "claw_package_refs" },
  { columnName: "extension_mapped_json", dataType: "TEXT", tableName: "claw_package_refs" },
  { columnName: "extension_unavailable_json", dataType: "TEXT", tableName: "claw_package_refs" },
  { columnName: "shared_host", dataType: "INTEGER", tableName: "worker_environments" },
  { columnName: "node_setup_id", dataType: "TEXT", tableName: "worker_environments" },
  { columnName: "node_device_id", dataType: "TEXT", tableName: "worker_environments" },
  { columnName: "terminal_reason", dataType: "TEXT", tableName: "worker_session_placements" },
  { columnName: "terminal_at_ms", dataType: "INTEGER", tableName: "worker_session_placements" },
  {
    columnName: "abandon_source",
    dataType: "INTEGER",
    tableName: "worker_session_placement_moves",
  },
  {
    columnName: "target_machine_class",
    dataType: "TEXT",
    tableName: "worker_session_placement_moves",
  },
  { columnName: "run_end_cleanup_json", dataType: "TEXT", tableName: "worktrees" },
  { columnName: "setup_id", dataType: "TEXT", tableName: "device_bootstrap_tokens" },
  { columnName: "cwd", dataType: "TEXT", tableName: "session_groups" },
  { columnName: "worktree", dataType: "INTEGER", tableName: "session_groups" },
  { columnName: "allowed_hosts", dataType: "TEXT", tableName: "secret_store_entries" },
  { columnName: "device_id", dataType: "TEXT", tableName: "web_push_subscriptions" },
  { columnName: "user_profile_id", dataType: "TEXT", tableName: "web_push_subscriptions" },
  { columnName: "preferences_json", dataType: "TEXT", tableName: "web_push_subscriptions" },
  {
    columnName: "claim_released_time",
    dataType: "INTEGER",
    tableName: "skill_workshop_proposals",
  },
  // 2026-10-27：技能进化门槛从「累计读次数」改成「会话数」，老库现补这两列。
  // 补出来是 NULL ⇒ 读侧 COALESCE 到 use_count 兜底，现有达标技能不掉档。
  { columnName: "session_count", dataType: "INTEGER", tableName: "skill_usage" },
  { columnName: "last_session_id", dataType: "TEXT", tableName: "skill_usage" },
  // 2026-10-31：门槛再改一次，「同一会话内调用 ≥10 次」需要按 (技能, 会话) 计次。
  // 同上：补出来是 NULL ⇒ 读侧 COALESCE(use_count, 1) 兜底（有行即至少调过 1 次）。
  { columnName: "use_count", dataType: "INTEGER", tableName: "skill_usage_sessions" },
  // 2026-11-17 技能自进化 S1：applied 判定的四个承载列。四列**一律裸可空、无默认值**，
  // 老库现补后为 NULL —— 读侧靠 `applied_status IS NULL` 表达「未判定」，不会被误当
  // 已确认；写侧单向翻转（NULL → confirmed/read-only），幂等。
  { columnName: "applied_status", dataType: "TEXT", tableName: "skill_usage_sessions" },
  { columnName: "evidence", dataType: "TEXT", tableName: "skill_usage_sessions" },
  { columnName: "root_session_id", dataType: "TEXT", tableName: "skill_usage_sessions" },
  { columnName: "session_key", dataType: "TEXT", tableName: "skill_usage_sessions" },
] as const satisfies readonly LazyAdditiveStateColumnDefinition[];

function isFirstUseAdditiveStateColumn({
  columnName,
  tableName,
}: LazyAdditiveStateColumnDefinition): boolean {
  return (
    (tableName === "device_bootstrap_tokens" && columnName === "setup_id") ||
    (tableName === "skill_workshop_proposals" && columnName === "claim_released_time") ||
    (tableName === "worker_session_placement_moves" &&
      (columnName === "abandon_source" || columnName === "target_machine_class")) ||
    (tableName === "session_groups" && (columnName === "cwd" || columnName === "worktree")) ||
    (tableName === "web_push_subscriptions" &&
      (columnName === "device_id" ||
        columnName === "user_profile_id" ||
        columnName === "preferences_json"))
  );
}

// Most same-version columns repair during a writable shared-state open. These
// feature-owned columns stay absent until their feature first uses them.
export const CLAW_STARTUP_ADDITIVE_STATE_COLUMN_DEFINITIONS =
  CLAW_LAZY_ADDITIVE_STATE_COLUMN_DEFINITIONS.filter(
    (definition) => !isFirstUseAdditiveStateColumn(definition),
  );

export const CLAW_FIRST_USE_ADDITIVE_STATE_COLUMN_DEFINITIONS =
  CLAW_LAZY_ADDITIVE_STATE_COLUMN_DEFINITIONS.filter(isFirstUseAdditiveStateColumn);
