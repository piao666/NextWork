// Archive regenerated setup markers only while their completed migration still
// describes canonical SQLite. Never give retired JSON authority over live state.
import { createHash } from "node:crypto";
import path from "node:path";
import { root, type Root } from "@openclaw/fs-safe";
import { safeParseJsonRecord } from "@openclaw/normalization-core/json-coercion";
import {
  WORKSPACE_LEGACY_STATE_MIGRATION_KIND,
  WORKSPACE_SETUP_STATE_VERSION,
} from "../agents/workspace-state-store.js";
import { resolveStateDir } from "../config/paths.js";
import { withExistingOpenClawStateDatabaseReadOnly } from "../state/openclaw-state-db-readonly.js";
import type { DB } from "../state/openclaw-state-db.generated.js";
import {
  openOpenClawStateDatabase,
  runOpenClawStateWriteTransaction,
} from "../state/openclaw-state-db.js";
import { formatErrorMessage } from "./errors.js";
import {
  executeSqliteQuerySync,
  executeSqliteQueryTakeFirstSync,
  getNodeSqliteKysely,
} from "./kysely-sync.js";
import { runSqliteDeferredTransactionSync } from "./sqlite-transaction.js";
import { recordLegacyMigrationReceipt } from "./state-migrations.receipts.js";
import {
  type LegacyMigrationSourceClaim,
  legacyMigrationSourceSnapshotsMatch as snapshotsMatch,
} from "./state-migrations.source-snapshot.js";
import type { MigrationMessages } from "./state-migrations.types.js";
import { resolveWorkspaceMigrationSourceKey } from "./state-migrations.workspace-setup-receipts.js";
import {
  parseSource,
  setupFingerprint,
  type SourceSnapshot,
} from "./state-migrations.workspace-setup-store.js";
import type { LegacyWorkspaceStateSource } from "./state-migrations.workspace-setup.types.js";

export const WORKSPACE_SETUP_QUARANTINE_DIRNAME = "workspace-setup-quarantine";
export const WORKSPACE_SETUP_RECOVERY_RESOLUTION = "archived-reappeared-setup";
const MAX_BACKUP_BYTES = 64 * 1024;
const HASH_PATTERN = /^[a-f0-9]{64}$/;
type Database = ReturnType<typeof openOpenClawStateDatabase>["db"];
type RecoveryDatabase = Pick<DB, "workspace_setup_state" | "migration_sources">;

function pendingRecovery(db: Database, source: LegacyWorkspaceStateSource): boolean {
  // Discovery also runs before the first shared-state schema migration.
  if (
    !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='migration_sources'").get()
  ) {
    return false;
  }
  const receipt = executeSqliteQueryTakeFirstSync(
    db,
    getNodeSqliteKysely<RecoveryDatabase>(db)
      .selectFrom("migration_sources")
      .select(["removed_source", "report_json"])
      .where("source_key", "=", resolveWorkspaceMigrationSourceKey(source)),
  );
  return (
    receipt?.removed_source === 0 &&
    safeParseJsonRecord(receipt.report_json)?.resolution === WORKSPACE_SETUP_RECOVERY_RESOLUTION
  );
}

// Include a committed recovery whose final unlink succeeded before a crash.
// Without this probe, the missing file would hide its unfinished removal receipt.
export function hasPendingWorkspaceSetupRecovery(
  source: LegacyWorkspaceStateSource,
  env: NodeJS.ProcessEnv,
): boolean {
  return (
    withExistingOpenClawStateDatabaseReadOnly(({ db }) => pendingRecovery(db, source), { env }) ??
    false
  );
}

function validTimestamp(value: string | null): boolean {
  if (value === null) {
    return true;
  }
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value;
}

function readRecoveryState(db: Database, source: LegacyWorkspaceStateSource) {
  const kysely = getNodeSqliteKysely<RecoveryDatabase>(db);
  const receipt = executeSqliteQueryTakeFirstSync(
    db,
    kysely
      .selectFrom("migration_sources")
      .selectAll()
      .where("source_key", "=", resolveWorkspaceMigrationSourceKey(source)),
  );
  const report = receipt ? safeParseJsonRecord(receipt.report_json) : undefined;
  const canonical = executeSqliteQueryTakeFirstSync(
    db,
    kysely
      .selectFrom("workspace_setup_state")
      .selectAll()
      .where("workspace_key", "=", source.workspaceKey),
  );
  if (
    !receipt ||
    !report ||
    !canonical ||
    !source.workspaceDir ||
    receipt.status !== "completed" ||
    receipt.migration_kind !== WORKSPACE_LEGACY_STATE_MIGRATION_KIND ||
    receipt.target_table !== "workspace_setup_state" ||
    receipt.source_path !== source.sourcePath ||
    report.source !== WORKSPACE_LEGACY_STATE_MIGRATION_KIND ||
    report.target !== "workspace_setup_state" ||
    report.sourceKind !== source.kind ||
    report.workspaceKey !== source.workspaceKey ||
    report.sourceSha256 !== receipt.source_sha256 ||
    !receipt.source_sha256 ||
    !HASH_PATTERN.test(receipt.source_sha256) ||
    receipt.source_size_bytes === null ||
    receipt.source_size_bytes < 1 ||
    receipt.source_size_bytes > MAX_BACKUP_BYTES ||
    canonical.version !== WORKSPACE_SETUP_STATE_VERSION ||
    canonical.workspace_path !== source.workspaceDir ||
    !validTimestamp(canonical.bootstrap_seeded_at) ||
    !validTimestamp(canonical.setup_completed_at)
  ) {
    return null;
  }
  const fingerprint = setupFingerprint({
    workspacePath: canonical.workspace_path,
    bootstrapSeededAt: canonical.bootstrap_seeded_at,
    setupCompletedAt: canonical.setup_completed_at,
  });
  if (report.canonicalFingerprint !== fingerprint) {
    return null;
  }
  return { receipt, report, canonical, fingerprint };
}

type RecoveryState = NonNullable<ReturnType<typeof readRecoveryState>>;

function assertUnchanged(
  db: Database,
  source: LegacyWorkspaceStateSource,
  expected: RecoveryState,
): RecoveryState {
  const current = readRecoveryState(db, source);
  if (
    !current ||
    current.fingerprint !== expected.fingerprint ||
    current.receipt.report_json !== expected.receipt.report_json ||
    current.receipt.source_sha256 !== expected.receipt.source_sha256 ||
    current.receipt.removed_source !== expected.receipt.removed_source
  ) {
    throw new Error(
      "workspace setup recovery state changed; preserved the legacy source for retry",
    );
  }
  return current;
}

function backupRelativePath(source: LegacyWorkspaceStateSource, sha256: string): string {
  const keyHash = createHash("sha256")
    .update(resolveWorkspaceMigrationSourceKey(source))
    .digest("hex");
  return path.join(WORKSPACE_SETUP_QUARANTINE_DIRNAME, keyHash, sha256 + ".json");
}

async function verifyBackup(
  archive: Root,
  relativePath: string,
  sha256: string,
  size: number,
): Promise<void> {
  const bytes = await archive.readBytes(relativePath, { maxBytes: size });
  if (bytes.length !== size || createHash("sha256").update(bytes).digest("hex") !== sha256) {
    throw new Error("workspace setup backup verification failed; preserved the legacy source");
  }
}

/** Called under the owning migration's stopped-Gateway lease. */
export async function recoverReappearedWorkspaceSetup(params: {
  source: LegacyWorkspaceStateSource;
  sourceRoot: Root;
  sourceClaim: LegacyMigrationSourceClaim<SourceSnapshot>;
  env: NodeJS.ProcessEnv;
  hasSource: boolean;
  hasClaim: boolean;
  assertIdentity: () => void;
  beforeClaim?: (source: LegacyWorkspaceStateSource) => void;
  removeSource?: (sourcePath: string) => Promise<void> | void;
}): Promise<MigrationMessages | null> {
  const { source, sourceClaim, env } = params;
  if (source.kind !== "setup" || (params.hasSource && params.hasClaim)) {
    return null;
  }
  const db = openOpenClawStateDatabase({ env }).db;
  let state = runSqliteDeferredTransactionSync(db, () => readRecoveryState(db, source));
  if (!state) {
    return pendingRecovery(db, source)
      ? {
          changes: [],
          warnings: [
            "Cannot verify pending workspace setup recovery against canonical SQLite state.",
          ],
        }
      : null;
  }
  const pendingCleanup =
    state.receipt.removed_source === 0 &&
    state.report.resolution === WORKSPACE_SETUP_RECOVERY_RESOLUTION;
  if (!pendingCleanup && state.receipt.removed_source !== 1) {
    return null;
  }
  if (!pendingCleanup && !params.hasSource && !params.hasClaim) {
    return null;
  }

  let claimedByThisRun = false;
  let backupPath: string | undefined;
  try {
    params.assertIdentity();
    let snapshot =
      params.hasSource || params.hasClaim ? await sourceClaim.read(params.hasClaim) : null;
    const parsed = snapshot ? parseSource(source, snapshot) : null;
    if (parsed && parsed.kind !== "setup") {
      return null;
    }
    if (!pendingCleanup) {
      if (!snapshot || !parsed || parsed.kind !== "setup" || parsed.recordCount === 0) {
        return null;
      }
      // The existing database must already contain every incoming milestone.
      // Missing facts still go through the ordinary import/merge policy.
      if (
        (parsed.value.bootstrapSeededAt && !state.canonical.bootstrap_seeded_at) ||
        (parsed.value.setupCompletedAt && !state.canonical.setup_completed_at)
      ) {
        return null;
      }
      const differs =
        (parsed.value.bootstrapSeededAt &&
          parsed.value.bootstrapSeededAt !== state.canonical.bootstrap_seeded_at) ||
        (parsed.value.setupCompletedAt &&
          parsed.value.setupCompletedAt !== state.canonical.setup_completed_at);
      if (!differs) {
        return null;
      }
    } else if (snapshot && snapshot.sha256 !== state.receipt.source_sha256) {
      throw new Error("workspace setup source changed during recovery; preserved both generations");
    }

    if (params.hasSource && snapshot) {
      claimedByThisRun = true;
      snapshot = await sourceClaim.claim({
        snapshot,
        beforeClaim: () => {
          params.beforeClaim?.(source);
          params.assertIdentity();
        },
        mismatchMessage: "legacy workspace source changed before recovery could claim it",
      });
    }
    const sha256 = snapshot?.sha256 ?? state.receipt.source_sha256!;
    const size = snapshot?.size ?? state.receipt.source_size_bytes!;
    const relativePath = backupRelativePath(source, sha256);
    const stateDir = resolveStateDir(env);
    const archive = await root(stateDir, {
      hardlinks: "reject",
      symlinks: "reject",
    });
    backupPath = path.join(stateDir, relativePath);
    if (pendingCleanup) {
      if (state.report.backupPath !== backupPath) {
        throw new Error("workspace setup recovery backup path changed");
      }
    } else if (!(await archive.exists(relativePath))) {
      // Read the claimed bytes again instead of re-encoding decoded JSON, so a
      // legacy UTF-8 BOM and original whitespace survive the independent copy.
      const bytes = await params.sourceRoot.readBytes(sourceClaim.claimRelativePath, {
        maxBytes: size,
      });
      if (bytes.length !== size || createHash("sha256").update(bytes).digest("hex") !== sha256) {
        throw new Error("legacy workspace claim changed before backup");
      }
      await archive.create(relativePath, bytes, { mode: 0o600 });
    }
    await verifyBackup(archive, relativePath, sha256, size);
    if (!pendingCleanup) {
      params.assertIdentity();
      if (
        !snapshot ||
        !snapshotsMatch(snapshot, await sourceClaim.read(true)) ||
        (await sourceClaim.exists())
      ) {
        throw new Error("legacy workspace source changed before recovery commit");
      }
      const expected = state;
      state = runOpenClawStateWriteTransaction(
        ({ db: writer }) => {
          assertUnchanged(writer, source, expected);
          const reportJson = JSON.stringify({
            ...expected.report,
            sourceSha256: sha256,
            sourceRecordCount: parsed!.recordCount,
            previousSourceSha256: expected.receipt.source_sha256,
            authoritative: false,
            imported: false,
            resolution: WORKSPACE_SETUP_RECOVERY_RESOLUTION,
            backupPath,
          });
          recordLegacyMigrationReceipt(writer, {
            sourceKey: expected.receipt.source_key,
            migrationKind: WORKSPACE_LEGACY_STATE_MIGRATION_KIND,
            sourcePath: source.sourcePath,
            targetTable: "workspace_setup_state",
            sourceSha256: sha256,
            sourceSizeBytes: size,
            sourceRecordCount: parsed!.recordCount,
            runId: `${expected.receipt.source_key}:${sha256.slice(0, 16)}`,
            now: Date.now(),
            reportJson,
            upsert: true,
          });
          const recorded = readRecoveryState(writer, source);
          if (
            !recorded ||
            recorded.receipt.source_sha256 !== sha256 ||
            recorded.receipt.report_json !== reportJson
          ) {
            throw new Error("workspace setup recovery receipt verification failed");
          }
          return recorded;
        },
        { env },
      );
    }
    // A committed receipt with removed_source=0 is a cleanup-only retry. Never
    // overwrite it using a concurrently regenerated file or an unverified copy.
    if (snapshot) {
      if (!snapshotsMatch(snapshot, await sourceClaim.read(true))) {
        throw new Error("workspace setup claim changed before cleanup");
      }
      params.assertIdentity();
      runSqliteDeferredTransactionSync(db, () => assertUnchanged(db, source, state!));
      await sourceClaim.remove({
        removeSource: params.removeSource,
        remainingMessage: "legacy workspace source remains after recovery cleanup",
      });
    }
    const expected = state;
    runOpenClawStateWriteTransaction(
      ({ db: writer }) => {
        assertUnchanged(writer, source, expected);
        executeSqliteQuerySync(
          writer,
          getNodeSqliteKysely<RecoveryDatabase>(writer)
            .updateTable("migration_sources")
            .set({ removed_source: 1 })
            .where("source_key", "=", expected.receipt.source_key),
        );
      },
      { env },
    );
    return {
      changes: [
        `Archived reappeared workspace setup state at ${source.sourcePath}; backup: ${backupPath}.`,
      ],
      warnings: [],
      notices: [
        "Preserved canonical SQLite workspace setup state verified by its completed migration receipt.",
      ],
    };
  } catch (error) {
    const restoreError = claimedByThisRun ? await sourceClaim.restore() : null;
    return {
      changes: [],
      warnings: [
        "Failed recovering reappeared workspace setup state: " +
          formatErrorMessage(error) +
          (backupPath ? `; backup: ${backupPath}` : "") +
          (restoreError ? `; restore failure: ${restoreError}` : ""),
      ],
    };
  }
}
