/**
 * Nested agent-step executor.
 *
 * Sends annotated inter-session messages through in-process or Gateway execution and reads the assistant reply.
 */
import crypto from "node:crypto";
import { getRuntimeConfig } from "../../config/config.js";
import { resolveSessionStorePathCore } from "../../config/sessions/paths.js";
import { annotateInterSessionPromptText } from "../../sessions/input-provenance.js";
import { recordSessionParticipantBestEffort } from "../../sessions/session-participant-recording.js";
import { INTERNAL_MESSAGE_CHANNEL } from "../../utils/message-channel.js";
import { retireSessionMcpRuntimeForSessionKey } from "../agent-bundle-mcp-tools.js";
import { resolveNestedAgentLaneForSession } from "../lanes.js";
import { waitForAgentRunAndReadUpdatedAssistantReply } from "../run-wait.js";
import { callAgentToolGatewayRequest, } from "./in-process-gateway.js";
const defaultAgentStepDeps = {
    agentCommandFromIngress: (async (...args) => {
        const { agentCommandFromIngress } = await import("../../commands/agent.js");
        return await agentCommandFromIngress(...args);
    }),
};
let agentStepDeps = defaultAgentStepDeps;
function extractAgentCommandReply(result) {
    const candidate = result;
    const error = candidate?.meta?.error &&
        typeof candidate.meta.error === "object" &&
        !Array.isArray(candidate.meta.error)
        ? candidate.meta.error
        : undefined;
    // Plain incomplete-turn output is a control failure; trusted terminal tool presentations remain deliverable.
    if (error?.kind === "incomplete_turn" && error.terminalPresentation !== true) {
        return undefined;
    }
    const payloads = candidate?.payloads;
    if (!Array.isArray(payloads)) {
        return undefined;
    }
    const texts = payloads
        .map((payload) => payload &&
        typeof payload === "object" &&
        typeof payload.text === "string"
        ? payload.text
        : "")
        .filter((text) => text.trim().length > 0);
    return texts.length > 0 ? texts.join("\n\n") : undefined;
}
/** Sends one annotated message to a target session and returns the resulting assistant text. */
export async function runAgentStep(params) {
    const promptedAt = Date.now();
    const stepIdem = crypto.randomUUID();
    const inputProvenance = {
        kind: "inter_session",
        sourceSessionKey: params.sourceSessionKey,
        sourceChannel: params.sourceChannel,
        sourceTool: params.sourceTool ?? "sessions_send",
    };
    // Mark inter-session prompts so downstream transcripts can distinguish tool-routed text.
    const message = annotateInterSessionPromptText(params.message, inputProvenance);
    const lane = params.lane ?? resolveNestedAgentLaneForSession(params.sessionKey);
    const channel = params.channel ?? INTERNAL_MESSAGE_CHANNEL;
    const gatewayCall = params.callGateway ?? callAgentToolGatewayRequest;
    if (params.transcriptMessage !== undefined) {
        // Intentional direct in-process exception: the public agent schema rejects transcriptMessage.
        // Keep announce bookkeeping off the wire without expanding the model-authored RPC surface.
        const result = await agentStepDeps.agentCommandFromIngress({
            message,
            ...(params.agentId ? { agentId: params.agentId } : {}),
            transcriptMessage: params.transcriptMessage,
            sessionKey: params.sessionKey,
            deliver: false,
            sourceReplyDeliveryMode: "message_tool_only",
            channel,
            lane,
            runId: stepIdem,
            extraSystemPrompt: params.extraSystemPrompt,
            inputProvenance,
            allowModelOverride: false,
        });
        await retireSessionMcpRuntimeForSessionKey({
            sessionKey: params.sessionKey,
            reason: "nested-agent-step-complete",
        });
        return extractAgentCommandReply(result);
    }
    const response = await gatewayCall({
        method: "agent",
        params: {
            message,
            ...(params.agentId ? { agentId: params.agentId } : {}),
            sessionKey: params.sessionKey,
            idempotencyKey: stepIdem,
            deliver: false,
            sourceReplyDeliveryMode: "message_tool_only",
            channel,
            lane,
            extraSystemPrompt: params.extraSystemPrompt,
            inputProvenance,
        },
        timeoutMs: 10000,
    });
    if (params.sourceAgentId && params.agentId) {
        recordSessionParticipantBestEffort({
            identity: { type: "agent", id: params.sourceAgentId },
            agentId: params.agentId,
            sessionKey: params.sessionKey,
            storePath: resolveSessionStorePathCore(getRuntimeConfig().session?.store, {
                agentId: params.agentId,
            }),
            promptedAt,
        });
    }
    const stepRunId = typeof response?.runId === "string" && response.runId ? response.runId : "";
    const resolvedRunId = stepRunId || stepIdem;
    // Gateway agent calls can return before the assistant reply is persisted.
    const result = await waitForAgentRunAndReadUpdatedAssistantReply({
        runId: resolvedRunId,
        sessionKey: params.sessionKey,
        agentId: params.agentId,
        timeoutMs: Math.min(params.timeoutMs, 60000),
        callGateway: gatewayCall,
    });
    if (result.status === "ok" || result.status === "error") {
        await retireSessionMcpRuntimeForSessionKey({
            sessionKey: params.sessionKey,
            reason: "nested-agent-step-complete",
        });
    }
    if (result.status !== "ok") {
        return undefined;
    }
    return result.replyText;
}
/** Test-only dependency overrides for gateway and in-process command execution. */
const testing = {
    setDepsForTest(overrides) {
        agentStepDeps = overrides
            ? {
                ...defaultAgentStepDeps,
                ...overrides,
            }
            : defaultAgentStepDeps;
    },
};
if (process.env.VITEST || process.env.NODE_ENV === "test") {
    globalThis[Symbol.for("openclaw.agentStepTestApi")] = {
        testing,
    };
}
