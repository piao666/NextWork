import { publishTranscriptUpdate, resolveSessionTranscriptRuntimeTarget, withTranscriptWriteLock, } from "../config/sessions/session-accessor.js";
import { normalizeAgentId } from "../routing/session-key.js";
import { formatSessionTranscriptMemoryHitKey, } from "./session-transcript-memory-hit.js";
/** Resolves, locks, and publishes one projected transcript write context. */
export async function withProjectedSessionTranscriptWriteLock(params, run, projectContext, publishQueuedUpdate) {
    const storageTarget = await resolveSessionTranscriptRuntimeTarget(params);
    const agentId = normalizeAgentId(storageTarget.agentId);
    const target = {
        agentId,
        memoryKey: formatSessionTranscriptMemoryHitKey({
            agentId,
            sessionId: storageTarget.sessionId,
        }),
        sessionId: storageTarget.sessionId,
        sessionKey: storageTarget.sessionKey,
        targetKind: "runtime-session",
    };
    const boundScope = {
        ...params,
        sessionId: storageTarget.sessionId,
        sessionKey: storageTarget.sessionKey,
    };
    // Publish only after the write callback commits, so failed transactions cannot
    // expose transcript updates to gateway subscribers.
    const queuedUpdates = [];
    const result = await withTranscriptWriteLock(boundScope, async (locked) => await run(projectContext({
        target,
        readEvents: locked.readEvents,
        appendMessage: (options) => locked.appendMessage({
            ...options,
            ...(params.config !== undefined ? { config: params.config } : {}),
        }),
        publishUpdate: async (update) => {
            queuedUpdates.push(update ? { ...update } : undefined);
        },
    }, locked)));
    for (const update of queuedUpdates) {
        if (publishQueuedUpdate) {
            await publishQueuedUpdate({
                ...boundScope,
                ...(update !== undefined ? { update } : {}),
            });
            continue;
        }
        await publishTranscriptUpdate(boundScope, {
            ...update,
            agentId: storageTarget.agentId,
            sessionKey: storageTarget.sessionKey,
            target: {
                agentId: storageTarget.agentId,
                sessionId: storageTarget.sessionId,
                sessionKey: storageTarget.sessionKey,
            },
        });
    }
    return result;
}
