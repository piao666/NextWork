import {
  SQLITE_READONLY_CHILD_ARG,
  prepareSqliteReadOnlyLocationInProcess,
  prepareSqliteReadOnlyLocationSyncInProcess,
} from "./sqlite-readonly-location.js";
import {
  SQLITE_READONLY_RESULT_FILE_ARG,
  writeSqliteReadOnlyResultFile,
} from "./sqlite-readonly-result-file.js";

function formatWorkerError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// The sync strategy raw-copies without attaching SQLite to the source, so sync
// callers stay byte-neutral on the live family; the async strategy holds a read
// transaction on the source and may update its WAL index.
async function runWorker(): Promise<void> {
  const mode = process.argv[3];
  const pathname = process.argv[4];
  const resultPath = process.argv[6];
  if (
    (mode !== "sync" && mode !== "async") ||
    !pathname ||
    process.argv[5] !== SQLITE_READONLY_RESULT_FILE_ARG ||
    !resultPath
  ) {
    process.exitCode = 1;
    process.stderr.write(
      "SQLite read-only worker requires a mode, a database path, and a result file\n",
    );
    return;
  }
  try {
    const prepared =
      mode === "sync"
        ? prepareSqliteReadOnlyLocationSyncInProcess(pathname)
        : await prepareSqliteReadOnlyLocationInProcess(pathname);
    try {
      writeSqliteReadOnlyResultFile(resultPath, { ok: true, location: prepared.location });
    } catch (error) {
      prepared.cleanup();
      throw error;
    }
  } catch (error) {
    process.exitCode = 1;
    writeSqliteReadOnlyResultFile(resultPath, { ok: false, message: formatWorkerError(error) });
  }
}

if (process.argv[2] === SQLITE_READONLY_CHILD_ARG) {
  void runWorker().catch((error: unknown) => {
    process.exitCode = 1;
    process.stderr.write(
      `SQLite read-only worker failed to write its result: ${formatWorkerError(error)}\n`,
    );
  });
}
