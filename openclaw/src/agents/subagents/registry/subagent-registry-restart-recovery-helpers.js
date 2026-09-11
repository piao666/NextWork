import { createHash } from "node:crypto";
import { loadSessionEntry } from "../../../config/sessions/session-accessor.js";
import * as agentEvents from "../../../infra/agent-events.js";
import { formatSystemTurnPrompt } from "../../../sessions/system-turn-prompt.js";
import { truncateUtf16Safe } from "../../../utils.js";
export function getRestartRecoveryReplayError(entry) {
    return entry.terminalOwner !== "interrupted-recovery" ||
        entry.pauseReason === "sessions_yield" ||
        entry.execution.status !== "terminal" ||
        typeof entry.execution.endedAt !== "number" ||
        entry.execution.outcome?.status !== "error" ||
        entry.endedReason !== "subagent-error"
        ? undefined
        : (entry.execution.outcome.error ?? "subagent run interrupted by gateway restart");
}
export function isRestartRecoveryLifecycleCurrent(receipt) {
    return (!receipt.lifecycleGeneration ||
        agentEvents.isAgentEventLifecycleGenerationCurrent(receipt.lifecycleGeneration));
}
export function buildRestartRecoveryResumeMessage(task, lastHumanMessage) {
    const boundContext = (text) => text.length > 2000 ? `${truncateUtf16Safe(text, 2000)}...` : text;
    return formatSystemTurnPrompt(`Your previous turn was interrupted by a gateway restart. ` +
        `Your original task was:\n\n${boundContext(task)}\n\n` +
        (lastHumanMessage
            ? `The last message from the user before the interruption was:\n\n${boundContext(lastHumanMessage)}\n\n`
            : "") +
        `Please continue where you left off.`);
}
export function buildRestartRecoveryIdempotencyKey(runId, sessionMarker) {
    return `subagent-recovery:${createHash("sha256")
        .update(runId)
        .update("\0")
        .update(sessionMarker)
        .digest("hex")}`;
}
export function assertRestartRecoverySnapshotCurrent(params) {
    const current = loadSessionEntry({
        storePath: params.storePath,
        sessionKey: params.childSessionKey,
        clone: false,
    });
    if (!params.isOwnerCurrent() ||
        current?.sessionId !== params.sessionId ||
        (params.sessionLifecycleRevision !== undefined &&
            current.lifecycleRevision !== params.sessionLifecycleRevision) ||
        current.updatedAt !== params.updatedAt ||
        current.abortedLastRun !== true) {
        throw new Error("subagent restart recovery session snapshot changed before dispatch");
    }
}
