// Commits detached background results into an existing conversation generation.
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { resolveSessionWorkStartError } from "../config/sessions/lifecycle.js";
import { resolveSessionStorePathCore } from "../config/sessions/paths.js";
import { loadSessionEntryReadOnly } from "../config/sessions/session-accessor.js";
import { appendExactAssistantMessageToSessionTranscript, } from "../config/sessions/transcript.js";
import { OPENCLAW_TRANSCRIPT_ARTIFACT_API, OPENCLAW_TRANSCRIPT_ARTIFACT_PROVIDER, } from "../shared/transcript-only-openclaw-assistant.js";
import { getSessionWorkAdmissionRelease, runExclusiveSessionLifecycleMutation, } from "./session-lifecycle-admission.js";
// Background completions are durable conversation output, so this identity
// must stay outside the transcript-only delivery-mirror model set.
const AUTOMATION_RESULT_MODEL = "automation-result";
/** Serializes a background assistant result behind active work on its target conversation. */
export async function commitBackgroundResultToSession(params) {
    const sessionKey = normalizeOptionalString(params.sessionKey);
    const text = normalizeOptionalString(params.text);
    const idempotencyKey = normalizeOptionalString(params.idempotencyKey);
    if (!sessionKey || !text || !idempotencyKey) {
        return { ok: false, reason: "background session result is missing required data" };
    }
    const storePath = resolveSessionStorePathCore(params.config.session?.store, {
        agentId: params.agentId,
    });
    const expectedSessionId = normalizeOptionalString(params.expectedGeneration.sessionId);
    if (!expectedSessionId) {
        return { ok: false, reason: "background session result has an invalid expected generation" };
    }
    const expectedLifecycleRevision = normalizeOptionalString(params.expectedGeneration.lifecycleRevision);
    const identities = [sessionKey, expectedSessionId];
    return await runExclusiveSessionLifecycleMutation({
        scope: storePath,
        identities,
        signal: params.signal,
        prepare: async () => {
            await getSessionWorkAdmissionRelease({ scope: storePath, identities });
        },
        run: async () => {
            const current = loadSessionEntryReadOnly({
                agentId: params.agentId,
                sessionKey,
                storePath,
                readConsistency: "latest",
            });
            if (current?.sessionId !== expectedSessionId ||
                normalizeOptionalString(current.lifecycleRevision) !== expectedLifecycleRevision) {
                return { ok: false, reason: `session rebound for sessionKey: ${sessionKey}` };
            }
            const unavailable = resolveSessionWorkStartError(sessionKey, current, {
                expectedSessionId,
            });
            if (unavailable) {
                return { ok: false, reason: unavailable };
            }
            const message = {
                role: "assistant",
                content: [{ type: "text", text }],
                api: OPENCLAW_TRANSCRIPT_ARTIFACT_API,
                provider: OPENCLAW_TRANSCRIPT_ARTIFACT_PROVIDER,
                model: AUTOMATION_RESULT_MODEL,
                usage: {
                    input: 0,
                    output: 0,
                    cacheRead: 0,
                    cacheWrite: 0,
                    totalTokens: 0,
                    cost: {
                        input: 0,
                        output: 0,
                        cacheRead: 0,
                        cacheWrite: 0,
                        total: 0,
                    },
                },
                stopReason: "stop",
                timestamp: Date.now(),
                openclawAutomation: params.provenance,
            };
            const appended = await appendExactAssistantMessageToSessionTranscript({
                agentId: params.agentId,
                sessionKey,
                expectedSessionId,
                expectedLifecycleRevision: expectedLifecycleRevision ?? null,
                idempotencyKey,
                message,
                storePath,
                updateMode: "inline",
                config: params.config,
            });
            return appended.ok
                ? { ok: true, messageId: appended.messageId }
                : { ok: false, reason: appended.reason };
        },
    });
}
