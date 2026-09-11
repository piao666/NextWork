/**
 * Session manager wrapper for tool-result transcript guards.
 *
 * Installs message-write hooks, input provenance handling, and pending tool-result flush behavior once per manager.
 */
import { getGlobalHookRunner } from "../plugins/hook-runner-global.js";
import { applyInputProvenanceToUserMessage, } from "../sessions/input-provenance.js";
import { attachRuntimeUserTurnTranscriptRecorder, takeRuntimeUserTurnTranscriptContext, takeRuntimeUserTurnTranscriptRecorder, } from "../sessions/user-turn-transcript-runtime-context.js";
import { mergePreparedUserTurnMessageForRuntime, restorePreparedUserTurnOperationalMetaForRuntime, } from "../sessions/user-turn-transcript.js";
import { resolveLiveToolResultMaxChars } from "./embedded-agent-runner/tool-result-truncation.js";
import { runAgentHarnessBeforeMessageWriteHook } from "./harness/hook-helpers.js";
import { projectAgentHarnessTranscriptMessageForDisplay } from "./harness/transcript-visibility.js";
import { installSessionToolResultGuard } from "./session-tool-result-guard.js";
import { copyCodeModeSourceAppend, } from "./transcript-code-mode-source.js";
import { redactTranscriptMessage } from "./transcript-redact.js";
/**
 * Apply the tool-result guard to a SessionManager exactly once and expose
 * a flush method on the instance for easy teardown handling.
 */
export function guardSessionManager(sessionManager, opts) {
    const guardedSessionManager = sessionManager;
    let prepareAssistantTranscriptMessage = opts?.trigger === "memory" ? undefined : opts?.prepareAssistantTranscriptMessage;
    let skipBeforeMessageWriteHooks = opts?.skipBeforeMessageWriteHooks;
    if (typeof guardedSessionManager.flushPendingToolResults === "function") {
        guardedSessionManager.setTranscriptRunContext?.(opts?.runId, prepareAssistantTranscriptMessage, skipBeforeMessageWriteHooks);
        return guardedSessionManager;
    }
    const hookRunner = getGlobalHookRunner();
    let pendingPreparedUserTurnMessage = opts?.preparedUserTurnMessage;
    let queuedUserTurnTranscriptRecorder;
    const runtimeUserMessageByPersistedMessage = new WeakMap();
    const beforeMessageWrite = (event, sourceAppend) => {
        const runtimeUserMessage = runtimeUserMessageByPersistedMessage.get(event.message);
        let message = event.message;
        let changed = false;
        if ((!skipBeforeMessageWriteHooks && hookRunner?.hasHooks("before_message_write")) ||
            prepareAssistantTranscriptMessage) {
            const preparedMessage = message.role === "user"
                ? { ...message, __openclaw: { ...Reflect.get(message, "__openclaw") } }
                : undefined;
            const next = runAgentHarnessBeforeMessageWriteHook({
                message,
                agentId: opts?.agentId,
                sessionKey: opts?.sessionKey,
                prepareAssistantTranscriptMessage,
                skipBeforeMessageWriteHooks,
            });
            if (!next) {
                runtimeUserMessageByPersistedMessage.delete(event.message);
                queuedUserTurnTranscriptRecorder?.markBlocked();
                queuedUserTurnTranscriptRecorder = undefined;
                return { block: true };
            }
            message = restorePreparedUserTurnOperationalMetaForRuntime({
                runtimeMessage: next,
                preparedMessage,
            });
            changed = true;
        }
        copyCodeModeSourceAppend(event.message, message, sourceAppend);
        const redacted = redactTranscriptMessage(message, opts?.config, sourceAppend);
        if (redacted !== message) {
            message = redacted;
            changed = true;
        }
        const projectedMessage = projectAgentHarnessTranscriptMessageForDisplay({
            hidden: opts?.trigger === "memory",
            message,
        });
        if (projectedMessage !== message) {
            copyCodeModeSourceAppend(message, projectedMessage, sourceAppend);
            message = projectedMessage;
            changed = true;
        }
        if (message.role !== "user" && queuedUserTurnTranscriptRecorder) {
            queuedUserTurnTranscriptRecorder.markBlocked();
            queuedUserTurnTranscriptRecorder = undefined;
        }
        if (message.role === "user" && queuedUserTurnTranscriptRecorder) {
            message = attachRuntimeUserTurnTranscriptRecorder(message, queuedUserTurnTranscriptRecorder);
            queuedUserTurnTranscriptRecorder = undefined;
        }
        if (runtimeUserMessage && message.role === "user") {
            runtimeUserMessageByPersistedMessage.set(message, runtimeUserMessage);
        }
        return changed ? { message } : undefined;
    };
    const transform = hookRunner?.hasHooks("tool_result_persist")
        ? (message, meta) => {
            const out = hookRunner.runToolResultPersist({
                toolName: meta.toolName,
                toolCallId: meta.toolCallId,
                message,
                isSynthetic: meta.isSynthetic,
            }, {
                agentId: opts?.agentId,
                sessionKey: opts?.sessionKey,
                toolName: meta.toolName,
                toolCallId: meta.toolCallId,
            });
            return out?.message ?? message;
        }
        : undefined;
    const guard = installSessionToolResultGuard(sessionManager, {
        sessionKey: opts?.sessionKey,
        agentId: opts?.agentId,
        runId: opts?.runId,
        transformMessageForPersistence: (message) => {
            queuedUserTurnTranscriptRecorder = undefined;
            const withProvenance = applyInputProvenanceToUserMessage(message, opts?.inputProvenance);
            const runtimeContext = takeRuntimeUserTurnTranscriptContext(message);
            const prepared = runtimeContext?.message ?? pendingPreparedUserTurnMessage;
            const recorder = runtimeContext?.recorder ??
                (prepared !== undefined && prepared === pendingPreparedUserTurnMessage
                    ? opts?.preparedUserTurnTranscriptRecorder
                    : undefined);
            if (message.role === "user") {
                opts?.onUserMessagePreparingForPersistence?.(message, recorder, prepared);
            }
            const merged = mergePreparedUserTurnMessageForRuntime({
                runtimeMessage: withProvenance,
                ...(prepared ? { preparedMessage: prepared } : {}),
            });
            if (merged !== withProvenance) {
                queuedUserTurnTranscriptRecorder = recorder;
                if (!runtimeContext) {
                    pendingPreparedUserTurnMessage = undefined;
                }
            }
            if (message.role === "user" && merged.role === "user") {
                // Persistence callbacks may be re-entrant. Correlate through the exact
                // transformed object instead of a mutable latest-message slot.
                runtimeUserMessageByPersistedMessage.set(merged, message);
            }
            return merged;
        },
        transformToolResultForPersistence: transform,
        allowSyntheticToolResults: opts?.allowSyntheticToolResults,
        missingToolResultText: opts?.missingToolResultText,
        allowedToolNames: opts?.allowedToolNames,
        beforeMessageWriteHook: beforeMessageWrite,
        redactLoggingConfig: opts?.config?.logging,
        maxToolResultChars: typeof opts?.contextWindowTokens === "number"
            ? resolveLiveToolResultMaxChars({
                contextWindowTokens: opts.contextWindowTokens,
            })
            : undefined,
        suppressNextUserMessagePersistence: opts?.suppressNextUserMessagePersistence,
        suppressTranscriptOnlyAssistantPersistence: opts?.suppressTranscriptOnlyAssistantPersistence,
        suppressAssistantErrorPersistence: opts?.suppressAssistantErrorPersistence,
        onMessagePersisted: opts?.onMessagePersisted,
        withCompactionPersistence: opts?.withCompactionPersistence,
        onUserMessagePersisted: async (message, persistence) => {
            const runtimeMessage = runtimeUserMessageByPersistedMessage.get(message);
            runtimeUserMessageByPersistedMessage.delete(message);
            const recorder = takeRuntimeUserTurnTranscriptRecorder(message);
            if (persistence.anchor) {
                recorder?.markRuntimePersisted(message, persistence.anchor);
            }
            else {
                recorder?.markRuntimePersisted(message);
            }
            await opts?.onUserMessagePersisted?.(message, runtimeMessage);
        },
        onUserMessagePersistenceSuppressed: async (message) => {
            const runtimeMessage = runtimeUserMessageByPersistedMessage.get(message);
            runtimeUserMessageByPersistedMessage.delete(message);
            await opts?.onUserMessagePersistenceSuppressed?.(message, runtimeMessage);
        },
        onUserMessageBlocked: opts?.onUserMessageBlocked,
        onAssistantErrorMessagePersisted: opts?.onAssistantErrorMessagePersisted,
    });
    guardedSessionManager.flushPendingToolResults = guard.flushPendingToolResults;
    guardedSessionManager.clearPendingToolResults = guard.clearPendingToolResults;
    guardedSessionManager.clearNextUserMessagePersistenceSuppression =
        guard.clearNextUserMessagePersistenceSuppression;
    guardedSessionManager.setTranscriptRunContext = (runId, prepare, skipHooks) => {
        guard.setTranscriptRunId(runId);
        prepareAssistantTranscriptMessage = prepare;
        skipBeforeMessageWriteHooks = skipHooks;
    };
    return guardedSessionManager;
}
