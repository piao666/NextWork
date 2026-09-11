/**
 * Runs the fail-closed before_agent_run gate and persists blocked turns.
 */
import { resolveBlockMessage } from "../../../plugins/hook-decision-types.js";
import { sanitizeCompactionReplayMessages } from "../../compaction-replay.js";
import { log } from "../logger.js";
import { flushSessionManagerTranscript } from "./attempt-transcript-helpers.js";
import { sessionMessagesContainIdempotencyKey } from "./pre-persisted-user-turn.js";
export async function runEmbeddedAttemptBeforeAgentRun(input) {
    if (!input.hookRunner?.hasHooks("before_agent_run")) {
        return undefined;
    }
    const persistBlockedBeforeAgentRun = async (block) => {
        const idempotencyKey = `hook-block:before_agent_run:user:${input.attempt.runId}`;
        if (sessionMessagesContainIdempotencyKey(input.activeSession.messages, idempotencyKey)) {
            return true;
        }
        const nowMs = Date.now();
        const redactedUserMessage = {
            role: "user",
            content: [{ type: "text", text: block.message }],
            timestamp: nowMs,
            idempotencyKey,
            __openclaw: {
                beforeAgentRunBlocked: {
                    blockedBy: block.pluginId,
                    blockedAt: nowMs,
                },
            },
        };
        try {
            await input.withOwnedTranscriptWrite(() => {
                input.sessionManager.appendMessage(redactedUserMessage);
                flushSessionManagerTranscript(input.sessionManager);
            });
            input.activeSession.agent.state.messages = sanitizeCompactionReplayMessages(input.sessionManager.buildSessionContext().messages);
            return true;
        }
        catch (err) {
            log.warn(`before_agent_run block: failed to persist redacted user message: ${err?.message ?? String(err)}`);
            return false;
        }
    };
    let beforeRunResult;
    try {
        beforeRunResult = await input.hookRunner.runBeforeAgentRun({
            prompt: input.modelPrompt,
            systemPrompt: input.systemPrompt,
            /** Gives hooks an isolated message snapshot they cannot mutate in-session. */
            messages: input.hookMessages.map((message) => structuredClone(message)),
            channelId: input.hookContext.channelId,
            accountId: input.attempt.agentAccountId ?? undefined,
            senderId: input.attempt.senderId ?? undefined,
            senderIsOwner: input.attempt.senderIsOwner ?? undefined,
        }, input.hookContext);
    }
    catch {
        log.warn("before_agent_run hook failed; blocking request");
        const blockedBy = "before_agent_run";
        const message = resolveBlockMessage({ outcome: "block", reason: "before_agent_run hook failed" }, { blockedBy });
        await persistBlockedBeforeAgentRun({ message, pluginId: blockedBy });
        return { blockedBy, promptError: new Error(message) };
    }
    const beforeRunDecision = beforeRunResult?.decision;
    if (beforeRunDecision?.outcome !== "block") {
        return undefined;
    }
    const blockedBy = beforeRunResult?.pluginId ?? "unknown";
    const message = resolveBlockMessage(beforeRunDecision, { blockedBy });
    log.warn(`before_agent_run hook blocked by ${blockedBy}`);
    await persistBlockedBeforeAgentRun({ message, pluginId: blockedBy });
    return { blockedBy, promptError: new Error(message) };
}
