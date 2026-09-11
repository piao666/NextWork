import { recordSessionParticipant } from "../config/sessions/session-accessor.js";
/** Defers participant history persistence so it can never delay or abort an admitted turn. */
export function recordSessionParticipantBestEffort(params) {
    const promptedAt = params.promptedAt ?? Date.now();
    queueMicrotask(() => {
        try {
            recordSessionParticipant({
                agentId: params.agentId,
                sessionKey: params.sessionKey,
                storePath: params.storePath,
            }, {
                identity: params.identity,
                promptedAt,
                sessionAgentId: params.agentId,
            });
        }
        catch (error) {
            params.onError?.(error);
        }
    });
}
