// Implements session abort commands and active-run stop targeting.
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { logVerbose } from "../../globals.js";
import { createInternalHookEvent, triggerInternalHook } from "../../hooks/internal-hooks.js";
import { resolveAbortCutoffFromContext, shouldPersistAbortCutoff, } from "./abort-cutoff.js";
import { abortSessionRunTargetWithOutcome, formatAbortReplyText, isAbortTrigger, setAbortMemory, stopSubagentsForRequester, } from "./abort.js";
import { rejectUnauthorizedCommand } from "./command-gates.js";
import { persistAbortTargetEntry, resolveCommandSessionEntryForKey, } from "./commands-session-store.js";
import { clearSessionQueues } from "./queue.js";
import { replyRunRegistry } from "./reply-run-registry.js";
function resolveAbortTarget(params) {
    const targetSessionKey = normalizeOptionalString(params.ctx.CommandTargetSessionKey) || params.sessionKey;
    const { entry, key } = resolveCommandSessionEntryForKey(params.sessionStore, targetSessionKey);
    if (entry && key) {
        return {
            entry,
            key,
            sessionId: replyRunRegistry.resolveSessionId(key) ?? entry.sessionId,
        };
    }
    if (params.sessionEntry &&
        params.sessionKey &&
        (!targetSessionKey || targetSessionKey === params.sessionKey)) {
        return {
            entry: params.sessionEntry,
            key: params.sessionKey,
            sessionId: replyRunRegistry.resolveSessionId(params.sessionKey) ?? params.sessionEntry.sessionId,
        };
    }
    return {
        entry: undefined,
        key: targetSessionKey,
        sessionId: targetSessionKey ? replyRunRegistry.resolveSessionId(targetSessionKey) : undefined,
    };
}
function resolveAbortCutoffForTarget(params) {
    if (!shouldPersistAbortCutoff({
        commandSessionKey: params.commandSessionKey,
        targetSessionKey: params.targetSessionKey,
    })) {
        return undefined;
    }
    return resolveAbortCutoffFromContext(params.ctx);
}
async function applyAbortTarget(params) {
    const { abortTarget } = params;
    const abortOutcome = abortSessionRunTargetWithOutcome({
        key: abortTarget.key,
        sessionId: abortTarget.sessionId,
    });
    if (abortOutcome.active && !abortOutcome.aborted) {
        return abortOutcome;
    }
    const persisted = await persistAbortTargetEntry({
        entry: abortTarget.entry,
        key: abortTarget.key,
        sessionStore: params.sessionStore,
        storePath: params.storePath,
        abortCutoff: params.abortCutoff,
    });
    if (!persisted && params.abortKey) {
        setAbortMemory(params.abortKey, true);
    }
    return abortOutcome;
}
function buildAbortTargetApplyParams(params, abortTarget) {
    return {
        abortTarget,
        sessionStore: params.sessionStore,
        storePath: params.storePath,
        abortKey: params.command.abortKey,
        abortCutoff: resolveAbortCutoffForTarget({
            ctx: params.ctx,
            commandSessionKey: params.sessionKey,
            targetSessionKey: abortTarget.key,
        }),
    };
}
export const handleStopCommand = async (params, allowTextCommands) => {
    if (!allowTextCommands) {
        return null;
    }
    if (params.command.commandBodyNormalized !== "/stop") {
        return null;
    }
    const unauthorizedStop = rejectUnauthorizedCommand(params, "/stop");
    if (unauthorizedStop) {
        return unauthorizedStop;
    }
    const abortTarget = resolveAbortTarget({
        ctx: params.ctx,
        sessionKey: params.sessionKey,
        sessionEntry: params.sessionEntry,
        sessionStore: params.sessionStore,
    });
    const cleared = clearSessionQueues([abortTarget.key, abortTarget.sessionId]);
    if (cleared.followupCleared > 0 || cleared.laneCleared > 0) {
        logVerbose(`stop: cleared followups=${cleared.followupCleared} lane=${cleared.laneCleared} keys=${cleared.keys.join(",")}`);
    }
    const abortOutcome = await applyAbortTarget(buildAbortTargetApplyParams(params, abortTarget));
    // Trigger internal hook for stop command
    const hookEvent = createInternalHookEvent("command", "stop", abortTarget.key ?? params.sessionKey ?? "", {
        sessionEntry: abortTarget.entry,
        sessionId: abortTarget.sessionId,
        commandSource: params.command.surface,
        senderId: params.command.senderId,
    });
    await triggerInternalHook(hookEvent);
    const { stopped, failed } = await stopSubagentsForRequester({
        cfg: params.cfg,
        requesterSessionKey: abortTarget.key ?? params.sessionKey,
    });
    const rejectionReason = abortOutcome.active && !abortOutcome.aborted ? "finalizing" : undefined;
    return {
        shouldContinue: false,
        reply: { text: formatAbortReplyText(stopped, rejectionReason, failed) },
    };
};
export const handleAbortTrigger = async (params, allowTextCommands) => {
    if (!allowTextCommands) {
        return null;
    }
    if (!isAbortTrigger(params.command.rawBodyNormalized)) {
        return null;
    }
    const unauthorizedAbortTrigger = rejectUnauthorizedCommand(params, "abort trigger");
    if (unauthorizedAbortTrigger) {
        return unauthorizedAbortTrigger;
    }
    const abortTarget = resolveAbortTarget({
        ctx: params.ctx,
        sessionKey: params.sessionKey,
        sessionEntry: params.sessionEntry,
        sessionStore: params.sessionStore,
    });
    const abortOutcome = await applyAbortTarget(buildAbortTargetApplyParams(params, abortTarget));
    const rejectionReason = abortOutcome.active && !abortOutcome.aborted ? "finalizing" : undefined;
    return {
        shouldContinue: false,
        reply: { text: formatAbortReplyText(undefined, rejectionReason) },
    };
};
