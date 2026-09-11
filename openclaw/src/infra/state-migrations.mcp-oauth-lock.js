import { randomUUID } from "node:crypto";
import path from "node:path";
import { getFileLockProcessStartTime } from "../shared/pid-alive.js";
import { asFsSafeFileLockRoot, createFileLockManager } from "./file-lock-manager.js";
import { isDefinitelyStaleLegacyMcpOAuthLock } from "./state-migrations.mcp-oauth-lock-stale.js";
const LOCK_RETRIES = 20;
const LOCK_RETRY_FACTOR = 1.3;
const LOCK_RETRY_MIN_MS = 25;
const LOCK_RETRY_MAX_MS = 500;
const MCP_OAUTH_LOCKS = createFileLockManager("openclaw.mcp-oauth-legacy-migration");
function createLockPayload() {
    const payload = {
        pid: process.pid,
        createdAt: new Date().toISOString(),
        nonce: randomUUID(),
    };
    const starttime = getFileLockProcessStartTime(process.pid);
    if (starttime !== null) {
        payload.starttime = starttime;
    }
    return payload;
}
function readLegacyRawPayload(payload) {
    return payload &&
        typeof payload === "object" &&
        "raw" in payload &&
        typeof payload.raw === "string"
        ? payload.raw
        : "";
}
/** Share the retired runtime's sidecar protocol without leaving the pinned state root. */
export async function withRootBoundedLegacyFileLock(params, run) {
    const targetPath = path.resolve(params.stateRoot.rootReal, params.targetRelativePath);
    return await MCP_OAUTH_LOCKS.withLock(targetPath, {
        lockPath: `${targetPath}.lock`,
        lockRoot: asFsSafeFileLockRoot(params.stateRoot),
        retry: {
            retries: LOCK_RETRIES,
            factor: LOCK_RETRY_FACTOR,
            minTimeout: LOCK_RETRY_MIN_MS,
            maxTimeout: LOCK_RETRY_MAX_MS,
        },
        staleRecovery: "fail-closed",
        payload: createLockPayload,
        parsePayload: (raw) => ({ raw }),
        shouldReclaim: ({ payload }) => isDefinitelyStaleLegacyMcpOAuthLock({
            raw: readLegacyRawPayload(payload),
        }),
    }, run);
}
