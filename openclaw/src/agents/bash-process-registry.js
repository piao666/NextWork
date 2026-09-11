import { sliceUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
import { createDeferredCore } from "../shared/deferred.js";
import { readEnvInt } from "./bash-tools.shared.js";
const DEFAULT_JOB_TTL_MS = 30 * 60 * 1000; // 30 minutes
const MIN_JOB_TTL_MS = 60 * 1000; // 1 minute
const MAX_JOB_TTL_MS = 3 * 60 * 60 * 1000; // 3 hours
const DEFAULT_PENDING_OUTPUT_CHARS = 30000;
const MAX_FINISHED_SESSION_COUNT = 50;
const MAX_FINISHED_SESSION_OUTPUT_CHARS = 2000000;
function clampTtl(value) {
    if (value === undefined || Number.isNaN(value)) {
        return DEFAULT_JOB_TTL_MS;
    }
    return Math.min(Math.max(value, MIN_JOB_TTL_MS), MAX_JOB_TTL_MS);
}
let jobTtlMs = clampTtl(readEnvInt("OPENCLAW_BASH_JOB_TTL_MS", "PI_BASH_JOB_TTL_MS"));
const runningSessions = new Map();
const finishedSessions = new Map();
// Display uses start chronology; retained records are evicted in completion order.
let processSessionStartOrders = new WeakMap();
let nextProcessSessionStartOrder = 0;
// Promotion stays live when process removal clears its presentation state.
const activeExecSessions = new Map();
let finishedSessionOutputChars = 0;
let sweeper = null;
/** Return whether a process session id is live, retained, or reserved for notification. */
export function isProcessSessionIdTaken(id) {
    return runningSessions.has(id) || finishedSessions.has(id) || activeExecSessions.has(id);
}
/** Adds a running session and starts retention sweeping if needed. */
export function addSession(session) {
    processSessionStartOrders.set(session, nextProcessSessionStartOrder++);
    runningSessions.set(session.id, session);
    activeExecSessions.set(session.id, { session, promoted: session.backgrounded });
    startSweeper();
}
/** Sorts registered process records newest-first, including same-millisecond starts. */
export function compareProcessSessionStartOrder(left, right) {
    return (right.startedAt - left.startedAt ||
        processSessionStartOrders.get(right) - processSessionStartOrders.get(left));
}
/** Returns a running session by id. */
export function getSession(id) {
    return runningSessions.get(id);
}
/** Returns a retained finished background session by id. */
export function getFinishedSession(id) {
    return finishedSessions.get(id);
}
function deleteFinishedSession(id) {
    const session = finishedSessions.get(id);
    if (!session) {
        return false;
    }
    finishedSessions.delete(id);
    finishedSessionOutputChars -= session.aggregated.length;
    return true;
}
/** Removes visible session records without changing live-process activity. */
export function deleteSession(id) {
    runningSessions.delete(id);
    deleteFinishedSession(id);
}
/** Removes completed process records belonging to retired session identities. */
export function clearFinishedSessionsForScopes(scopeKeys) {
    const retiredScopes = new Set();
    for (const scopeKey of scopeKeys) {
        const normalizedScope = scopeKey.trim();
        if (normalizedScope) {
            retiredScopes.add(normalizedScope);
        }
    }
    if (retiredScopes.size === 0) {
        return;
    }
    for (const [id, session] of finishedSessions) {
        if (session.scopeKey && retiredScopes.has(session.scopeKey)) {
            deleteFinishedSession(id);
        }
    }
}
/** Appends process output while enforcing aggregate and pending-output caps. */
export function appendOutput(session, stream, chunk) {
    if (typeof session.pendingOutput === "string") {
        return;
    }
    const streamChars = stream === "stdout" ? session.pendingStdoutChars : session.pendingStderrChars;
    const pendingCap = Math.min(session.pendingMaxOutputChars ?? DEFAULT_PENDING_OUTPUT_CHARS, session.maxOutputChars);
    session.pendingOutput.push({ stream, text: chunk });
    let pendingChars = streamChars + chunk.length;
    if (pendingChars > pendingCap) {
        session.truncated = true;
        session.pendingOutputDropped = true;
        pendingChars = capPendingStream(session.pendingOutput, stream, pendingChars, pendingCap);
    }
    if (stream === "stdout") {
        session.pendingStdoutChars = pendingChars;
    }
    else {
        session.pendingStderrChars = pendingChars;
    }
    session.totalOutputChars += chunk.length;
    const aggregated = trimWithCap(session.aggregated + chunk, session.maxOutputChars);
    session.truncated =
        session.truncated || aggregated.length < session.aggregated.length + chunk.length;
    session.aggregated = aggregated;
    session.tail = tail(session.aggregated, 2000);
}
/** Drains pending chunks in producer callback order for a process poll. */
function drainSession(session) {
    const pending = session.pendingOutput;
    const output = typeof pending === "string" ? pending : pending.map((chunk) => chunk.text).join("");
    const outputDropped = session.pendingOutputDropped;
    // Draining a terminal record must not reopen it to late producer callbacks.
    session.pendingOutput = typeof pending === "string" ? "" : [];
    session.pendingStdoutChars = 0;
    session.pendingStderrChars = 0;
    session.pendingOutputDropped = false;
    return { output, outputDropped };
}
/** Stages one poll result until the agent transcript acknowledges its attachment. */
export function prepareSessionPoll(session, scope) {
    if (!scope) {
        return { ...drainSession(session), acknowledge() { } };
    }
    const pending = session.pendingPollDelivery;
    if (pending) {
        // The first retry claims the staged bytes for its turn. Parallel siblings then
        // observe that scope and cannot duplicate the recovery result.
        if (pending.scope === scope) {
            return { output: "", outputDropped: false, acknowledge() { } };
        }
        pending.scope = scope;
        return {
            output: pending.output,
            outputDropped: pending.outputDropped,
            acknowledge() {
                if (session.pendingPollDelivery === pending) {
                    session.pendingPollDelivery = undefined;
                }
            },
        };
    }
    const drained = drainSession(session);
    if (drained.output.length === 0 && !drained.outputDropped) {
        return { ...drained, acknowledge() { } };
    }
    const delivery = { ...drained, scope };
    session.pendingPollDelivery = delivery;
    return {
        ...drained,
        acknowledge() {
            if (session.pendingPollDelivery === delivery) {
                session.pendingPollDelivery = undefined;
            }
        },
    };
}
/** Returns whether a prior poll has output ready for immediate replay. */
export function hasPendingPollDelivery(session) {
    return session.pendingPollDelivery !== undefined;
}
/** Moves a session to finished state and records exit metadata. */
export function markExited(session, exitCode, exitSignal, status, exitReason, noOutputTimedOut) {
    // Visibility can be cleared before process termination. Keep suspension
    // blocked until the process owner reports the actual terminal transition.
    session.terminalStatus = status;
    session.exited = true;
    session.exitCode = exitCode;
    session.exitSignal = exitSignal;
    session.exitReason = exitReason;
    session.noOutputTimedOut = noOutputTimedOut;
    session.tail = tail(session.aggregated, 2000);
    // Finalizer diagnostics are already appended. Freeze output before retention
    // accounts for its size, and release the live per-callback chunk objects.
    const pending = drainSession(session);
    session.pendingOutput = pending.output;
    session.pendingOutputDropped = pending.outputDropped;
    moveToFinished(session);
    const active = activeExecSessions.get(session.id);
    if (active?.session === session) {
        activeExecSessions.delete(session.id);
        // The exec owner's synchronous task/notification callbacks run before
        // these promise continuations resume and release the environment state.
        active.settled?.resolve();
    }
}
/** Marks a running session as reconnectable after the exec call returns. */
export function markBackgrounded(session) {
    session.backgrounded = true;
    const active = activeExecSessions.get(session.id);
    if (active?.session === session) {
        active.promoted = true;
    }
}
/** Records that a terminal process poll consumed the process result. */
export function markTerminalPollObserved(session) {
    session.terminalPollObserved = true;
}
/** Retains the precise completion-event removal handle on its process owner. */
export function recordNotifyOnExitRemoval(session, remove) {
    if (session.terminalPollObserved) {
        remove();
        return;
    }
    session.notifyOnExitRemoval = remove;
}
/** Acknowledges one completion event without touching unrelated queue entries. */
export function acknowledgeNotifyOnExit(record) {
    const remove = record.notifyOnExitRemoval;
    if (!remove) {
        return;
    }
    remove();
    record.notifyOnExitRemoval = undefined;
}
/** Reports owner-tracked process liveness even after visibility is removed. */
export function hasActiveBackgroundExecSession(sessionId) {
    return activeExecSessions.get(sessionId)?.promoted === true;
}
/** Returns the number of live background exec sessions without exposing process details. */
export function getActiveBackgroundExecSessionCount() {
    let count = 0;
    for (const { promoted } of activeExecSessions.values()) {
        if (promoted) {
            count += 1;
        }
    }
    return count;
}
/** Joins registered exec cleanup, including foreground and hidden processes. */
export async function waitForExecScope(scopeKey) {
    while (true) {
        const pending = Array.from(activeExecSessions.values())
            .filter(({ session }) => session.scopeKey === scopeKey)
            .map((active) => (active.settled ??= createDeferredCore()).promise);
        if (pending.length === 0) {
            return;
        }
        await Promise.all(pending);
    }
}
function moveToFinished(session) {
    runningSessions.delete(session.id);
    // The supervisor owns the raw process. The registry releases only the
    // prepared stdin wrapper retained for process-tool input.
    const stdin = session.stdin;
    if (stdin) {
        if (typeof stdin.destroy === "function") {
            stdin.destroy();
        }
        else if (typeof stdin.end === "function") {
            stdin.end();
        }
        delete session.stdin;
    }
    if (!session.backgrounded) {
        return;
    }
    // Keep full completed logs; evict older records rather than silently
    // truncating the process poll/log contract or dropping the newest result.
    deleteFinishedSession(session.id);
    finishedSessions.set(session.id, Object.assign(session, { endedAt: Date.now() }));
    finishedSessionOutputChars += session.aggregated.length;
    while (finishedSessions.size > MAX_FINISHED_SESSION_COUNT ||
        (finishedSessions.size > 1 && finishedSessionOutputChars > MAX_FINISHED_SESSION_OUTPUT_CHARS)) {
        const oldestSessionId = finishedSessions.keys().next().value;
        if (oldestSessionId === undefined) {
            break;
        }
        deleteFinishedSession(oldestSessionId);
    }
}
/** Returns the last `max` characters of text without adding ellipses. */
export function tail(text, max = 2000) {
    if (text.length <= max) {
        return text;
    }
    return sliceUtf16Safe(text, text.length - max);
}
function capPendingStream(output, stream, pendingCharsInput, cap) {
    let pendingChars = pendingCharsInput;
    let overflow = pendingChars - cap;
    for (let index = 0; index < output.length && overflow > 0;) {
        const chunk = output[index];
        if (!chunk || chunk.stream !== stream) {
            index += 1;
            continue;
        }
        if (chunk.text.length <= overflow) {
            overflow -= chunk.text.length;
            pendingChars -= chunk.text.length;
            output.splice(index, 1);
            continue;
        }
        const trimmed = sliceUtf16Safe(chunk.text, overflow);
        const removedChars = chunk.text.length - trimmed.length;
        pendingChars -= removedChars;
        chunk.text = trimmed;
        break;
    }
    return pendingChars;
}
/** Keeps only the last `max` characters for bounded aggregate output storage. */
function trimWithCap(text, max) {
    return tail(text, max);
}
/** Lists backgrounded running sessions visible to reconnect/poll callers. */
export function listRunningSessions() {
    return Array.from(runningSessions.values()).filter((s) => s.backgrounded);
}
/** Lists retained finished background sessions. */
export function listFinishedSessions() {
    return Array.from(finishedSessions.values());
}
/** Test-only reset for in-memory registry state and retention timers. */
function resetProcessRegistryForTests() {
    runningSessions.clear();
    finishedSessions.clear();
    processSessionStartOrders = new WeakMap();
    nextProcessSessionStartOrder = 0;
    finishedSessionOutputChars = 0;
    for (const active of activeExecSessions.values()) {
        active.settled?.resolve();
    }
    activeExecSessions.clear();
    stopSweeper();
}
if (process.env.VITEST || process.env.NODE_ENV === "test") {
    globalThis[Symbol.for("openclaw.bashProcessRegistryTestApi")] =
        { resetProcessRegistryForTests };
}
/** Overrides finished-session retention TTL, clamped to supported bounds. */
export function setJobTtlMs(value) {
    if (value === undefined || Number.isNaN(value)) {
        return;
    }
    jobTtlMs = clampTtl(value);
    stopSweeper();
    startSweeper();
}
function pruneFinishedSessions() {
    const cutoff = Date.now() - jobTtlMs;
    for (const [id, session] of finishedSessions.entries()) {
        if (session.endedAt < cutoff) {
            deleteFinishedSession(id);
        }
    }
}
function startSweeper() {
    if (sweeper) {
        return;
    }
    sweeper = setInterval(pruneFinishedSessions, Math.max(30000, jobTtlMs / 6));
    sweeper.unref?.();
}
function stopSweeper() {
    if (!sweeper) {
        return;
    }
    clearInterval(sweeper);
    sweeper = null;
}
