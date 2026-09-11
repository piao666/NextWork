import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { formatErrorMessage as errorMessage } from "../../infra/errors.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { getFileLockProcessStartTime } from "../../shared/pid-alive.js";
import { lockWorktreeForProcess, unlockWorktree } from "./git-lock.js";
import { abortWorktreeRemovalRow, admitWorktreeRunLeaseRow, claimWorktreeRemovalRow, finalizeWorktreeRemovalRows, getRegistryWorktree, hasLiveWorktreeRunLeaseRow, listRegistryWorktrees, releaseWorktreeRunLeaseRow, } from "./registry.js";
const log = createSubsystemLogger("agents/worktrees");
const RELEASE_MAX_ATTEMPTS = 3;
// The git lock is a per-process single-holder resource; a parent and a same-process
// child that share one worktree refcount it here so a child release does not unlock
// the parent's still-live checkout.
const heldGitLocks = new Map();
const gitLockTransitionTails = new Map();
let ownerChecks = {};
let resolveSelfStartTime = getFileLockProcessStartTime;
let releaseRunLeaseRow = releaseWorktreeRunLeaseRow;
let unlockWorktreeImpl = unlockWorktree;
const pendingLeaseCleanups = new Set();
let exitCleanupRegistered = false;
async function withGitLockTransition(id, operation) {
    const previous = gitLockTransitionTails.get(id) ?? Promise.resolve();
    let finish;
    const current = new Promise((resolve) => {
        finish = resolve;
    });
    const tail = previous.then(() => current);
    gitLockTransitionTails.set(id, tail);
    await previous;
    try {
        return await operation();
    }
    finally {
        finish();
        if (gitLockTransitionTails.get(id) === tail) {
            gitLockTransitionTails.delete(id);
        }
    }
}
async function retainGitLock(env, id) {
    await withGitLockTransition(id, async () => {
        const held = heldGitLocks.get(id) ?? { refcount: 0, gitLocked: false };
        const needsLock = held.refcount === 0 && !held.gitLocked;
        held.refcount += 1;
        heldGitLocks.set(id, held);
        if (!needsLock) {
            return;
        }
        const record = getRegistryWorktree(env, id);
        if (!record) {
            return;
        }
        try {
            await lockWorktreeForProcess(record);
            held.gitLocked = true;
        }
        catch (error) {
            heldGitLocks.delete(id);
            throw new Error(`managed worktree is unusable because its Git removal guard could not be acquired: ${record.path}; repair the checkout or create a new worktree before retrying: ${errorMessage(error)}`, { cause: error });
        }
    });
}
async function releaseGitLock(cleanup) {
    return await withGitLockTransition(cleanup.id, async () => {
        let held = heldGitLocks.get(cleanup.id);
        if (!cleanup.refcountReleased) {
            cleanup.refcountReleased = true;
            if (held) {
                held.refcount -= 1;
            }
        }
        held = heldGitLocks.get(cleanup.id);
        if (!held) {
            cleanup.gitUnlockPending = false;
            return true;
        }
        if (held.refcount > 0) {
            // A newer holder adopted a guard whose prior unlock failed. Its own final
            // release now owns the unlock; stale cleanup must not drop that generation.
            cleanup.gitUnlockPending = false;
            return true;
        }
        if (!held.gitLocked) {
            heldGitLocks.delete(cleanup.id);
            cleanup.gitUnlockPending = false;
            return true;
        }
        const record = getRegistryWorktree(cleanup.env, cleanup.id);
        if (!record) {
            heldGitLocks.delete(cleanup.id);
            cleanup.gitUnlockPending = false;
            return true;
        }
        try {
            await unlockWorktreeImpl(record);
        }
        catch (error) {
            cleanup.gitUnlockPending = true;
            log.warn(`failed to unlock worktree ${cleanup.id}: ${errorMessage(error)}`);
            return false;
        }
        heldGitLocks.delete(cleanup.id);
        cleanup.gitUnlockPending = false;
        return true;
    });
}
async function realpathOrSelf(candidate) {
    try {
        return await fs.realpath(candidate);
    }
    catch {
        return path.resolve(candidate);
    }
}
export async function resolveWorktreeIdForPath(params) {
    const env = params.env ?? process.env;
    const boundId = params.sessionEntry?.worktree?.id;
    if (boundId !== undefined) {
        // The session's stored binding is authoritative: if that worktree is gone the
        // run must fail closed rather than silently continue as an unmanaged directory.
        const record = getRegistryWorktree(env, boundId);
        if (!record || record.removedAt !== undefined) {
            throw new Error(`managed worktree was removed: ${record?.path ?? boundId}`);
        }
        return boundId;
    }
    const records = listRegistryWorktrees(env).filter((record) => record.removedAt === undefined);
    if (records.length === 0) {
        return undefined;
    }
    const bases = new Map();
    for (const record of records) {
        bases.set(record.id, await realpathOrSelf(record.path));
    }
    const seen = new Set();
    for (const candidate of params.candidatePaths) {
        if (!candidate || seen.has(candidate)) {
            continue;
        }
        seen.add(candidate);
        const real = await realpathOrSelf(candidate);
        for (const record of records) {
            const base = bases.get(record.id);
            if (base && (real === base || real.startsWith(`${base}${path.sep}`))) {
                return record.id;
            }
        }
    }
    return undefined;
}
function deleteRunLeaseRowWithRetries(cleanup) {
    for (let attempt = 1; attempt <= RELEASE_MAX_ATTEMPTS; attempt += 1) {
        try {
            releaseRunLeaseRow(cleanup.env, cleanup.id, cleanup.token);
            return true;
        }
        catch (error) {
            log.warn(`failed to release worktree run lease for ${cleanup.id} (attempt ${attempt}): ${errorMessage(error)}`);
        }
    }
    return false;
}
// Drives a lease cleanup as far as it can and returns true only once both the token
// row and the git guard are released. Keeps everything until each step succeeds so a
// removal stays correctly blocked while cleanup is still owed.
async function runLeaseCleanup(cleanup) {
    if (!cleanup.rowDeleted) {
        if (!deleteRunLeaseRowWithRetries(cleanup)) {
            return false;
        }
        cleanup.rowDeleted = true;
    }
    return await releaseGitLock(cleanup);
}
async function drainPendingLeaseCleanups() {
    for (const cleanup of pendingLeaseCleanups) {
        if (await runLeaseCleanup(cleanup)) {
            pendingLeaseCleanups.delete(cleanup);
        }
    }
}
function ensureExitCleanupRegistered() {
    if (exitCleanupRegistered) {
        return;
    }
    exitCleanupRegistered = true;
    // A row that never deleted keeps its worktree unremovable until this process ends;
    // delete it synchronously on exit so a live-pid lease row does not linger.
    process.on("exit", () => {
        for (const cleanup of pendingLeaseCleanups) {
            if (!cleanup.rowDeleted) {
                try {
                    releaseRunLeaseRow(cleanup.env, cleanup.id, cleanup.token);
                }
                catch {
                    // Best effort at exit; the dead pid also lets a later process prune it.
                }
            }
        }
    });
}
export async function acquireWorktreeRunLease(id, opts = {}) {
    const env = opts.env ?? process.env;
    ensureExitCleanupRegistered();
    // Retry any cleanup a prior run could not finish before starting a new one.
    await drainPendingLeaseCleanups();
    const token = randomUUID();
    const pid = process.pid;
    const startTime = resolveSelfStartTime(pid);
    admitWorktreeRunLeaseRow(env, {
        worktreeId: id,
        token,
        pid,
        startTime,
        now: Date.now(),
        checks: ownerChecks,
    });
    const cleanup = {
        env,
        id,
        token,
        rowDeleted: false,
        refcountReleased: false,
        gitUnlockPending: false,
    };
    // Serialize refcount and Git transitions so a cleanup retry cannot unlock a
    // newer same-process holder after a prior generation's unlock failed.
    try {
        await retainGitLock(env, id);
    }
    catch (error) {
        // The failed retain already discarded its in-memory holder; cleanup owns only
        // the durable row and keeps it fenced if deletion cannot complete yet.
        cleanup.refcountReleased = true;
        if (!(await runLeaseCleanup(cleanup))) {
            pendingLeaseCleanups.add(cleanup);
        }
        throw error;
    }
    let released = false;
    return {
        id,
        token,
        release: async () => {
            if (released) {
                return;
            }
            released = true;
            if (!(await runLeaseCleanup(cleanup))) {
                pendingLeaseCleanups.add(cleanup);
            }
        },
    };
}
export function claimWorktreeRemoval(env, params) {
    const pid = process.pid;
    claimWorktreeRemovalRow(env, {
        ...params,
        pid,
        startTime: resolveSelfStartTime(pid),
        now: Date.now(),
        checks: ownerChecks,
    });
}
export function finalizeWorktreeRemoval(env, worktreeId) {
    finalizeWorktreeRemovalRows(env, worktreeId);
}
export function abortWorktreeRemoval(env, worktreeId, token) {
    abortWorktreeRemovalRow(env, worktreeId, token);
}
export function hasLiveWorktreeRunLease(env, worktreeId) {
    return hasLiveWorktreeRunLeaseRow(env, worktreeId, ownerChecks);
}
const testing = {
    setProcessStartTimeResolverForTest(resolver) {
        resolveSelfStartTime = resolver ?? getFileLockProcessStartTime;
        ownerChecks = { ...ownerChecks, getProcessStartTime: resolver ?? undefined };
    },
    setDeadPidResolverForTest(resolver) {
        ownerChecks = { ...ownerChecks, isPidDefinitelyDead: resolver ?? undefined };
    },
    setReleaseRowImplForTest(impl) {
        releaseRunLeaseRow = impl ?? releaseWorktreeRunLeaseRow;
    },
    setUnlockImplForTest(impl) {
        unlockWorktreeImpl = impl ?? unlockWorktree;
    },
    async drainPendingCleanupsForTest() {
        await drainPendingLeaseCleanups();
    },
    resetForTest() {
        heldGitLocks.clear();
        gitLockTransitionTails.clear();
        pendingLeaseCleanups.clear();
        ownerChecks = {};
        resolveSelfStartTime = getFileLockProcessStartTime;
        releaseRunLeaseRow = releaseWorktreeRunLeaseRow;
        unlockWorktreeImpl = unlockWorktree;
    },
};
if (process.env.VITEST || process.env.NODE_ENV === "test") {
    globalThis[Symbol.for("openclaw.worktreeRunLeaseTestApi")] = {
        testing,
    };
}
