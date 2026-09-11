import { WORKER_INFERENCE_MAX_CONTEXT_MESSAGES, WORKER_PROTOCOL_MAX_INFERENCE_PAYLOAD_BYTES, } from "../../../packages/gateway-protocol/src/schema/worker-inference.js";
import { resolvePreparedRunAdmission, resolveAdmittedRunActiveAssertion, } from "../../agents/admitted-run-context.js";
import { isDefaultAgentRuntimeId, normalizeOptionalAgentRuntimeId, OPENCLAW_AGENT_RUNTIME_ID, } from "../../agents/agent-runtime-id.js";
import { buildUsageAgentMetaFields, resolveFinalAssistantRawText, resolveFinalAssistantVisibleText, resolveReportedModelRef, } from "../../agents/embedded-agent-runner/run/helpers.js";
import { createUsageAccumulator, mergeUsageIntoAccumulator, } from "../../agents/embedded-agent-runner/usage-accumulator.js";
import { resolveDefaultModelForAgent } from "../../agents/model-selection-config.js";
import { resolveEffectiveAgentRuntime } from "../../agents/thinking-runtime.js";
import { hasNonzeroUsage, normalizeUsage } from "../../agents/usage.js";
import { emitTrustedDiagnosticEvent, isDiagnosticsEnabled } from "../../infra/diagnostic-events.js";
import { windowWorkerReplayMessages, fitWorkerReplayImages, } from "../../worker/replay-message-window.js";
import { toWorkerTranscriptMessage, } from "../../worker/transcript-message.js";
import { parseWorkerRuntimeResult } from "../../worker/worker-process-protocol.js";
import { measureAgentRuntimeIdentityTokenBytes, mintAgentRuntimeIdentityToken, } from "../agent-runtime-identity-token.js";
import { bindWorkerTurnAdmissionContinuation, bindWorkerTurnExecutionIdentity, } from "./placement-turn-claim-events.js";
function buildWorkerAgentRuntimeIdentity(params) {
    const { turn } = params;
    // Worker-local process keys isolate ephemeral state only. The signed caller
    // identity retains the host-owned session and route used by approvals.
    return {
        agentId: params.agentId,
        sessionKey: params.sessionKey,
        operationalRunInstance: params.admittedRunContext.operationalRunInstance,
        executionIdentityToken: params.admittedRunContext.executionIdentityToken,
        turnSourceChannel: turn.messageChannel ?? turn.messageProvider,
        turnSourceTo: turn.currentMessagingTarget ?? turn.currentChannelId,
        turnSourceAccountId: turn.agentAccountId,
        turnSourceThreadId: turn.currentThreadTs,
        workerTurnClaim: params.turnClaim,
    };
}
export async function prepareWorkerAgentRuntimeIdentity(params) {
    const admittedRunContext = await resolvePreparedRunAdmission({
        runId: params.turn.runId,
        runtimeKind: "worker",
        runtimeInstanceId: params.runtimeInstanceId,
        admittedRunContext: params.turn.admittedRunContext,
        preparedRunAdmission: params.turn.preparedRunAdmission,
    });
    const assertActive = resolveAdmittedRunActiveAssertion(admittedRunContext, params.turn.abortSignal);
    if (!assertActive) {
        throw new Error("Worker turn has no active admitted execution authority");
    }
    assertActive();
    const runtimeIdentity = buildWorkerAgentRuntimeIdentity({ ...params, admittedRunContext });
    // Worker session RPC carries no raw identity token. Bind provenance to the exact
    // host claim before launch so child lineage cannot become bearer authority.
    if (runtimeIdentity.executionIdentityToken) {
        bindWorkerTurnExecutionIdentity(params.placements, params.turnClaim, runtimeIdentity.executionIdentityToken, admittedRunContext.operationalRunInstance, { agentId: params.agentId, sessionKey: params.sessionKey });
    }
    bindWorkerTurnAdmissionContinuation(params.placements, params.turnClaim, admittedRunContext.operationalRunInstance, params.turn.prepareAssistantTranscriptMessage);
    return {
        operationalRunInstance: admittedRunContext.operationalRunInstance,
        runtimeIdentity,
        assertActive,
    };
}
export function emitProviderReplayRejected(config, details) {
    if (isDiagnosticsEnabled(config)) {
        emitTrustedDiagnosticEvent({
            type: "payload.large",
            surface: "worker.provider-replay",
            action: "rejected",
            ...details,
        });
    }
}
export function windowInitialMessages(messages) {
    const windowed = windowWorkerReplayMessages(messages, WORKER_INFERENCE_MAX_CONTEXT_MESSAGES - 1);
    if (windowed.kind === "provider-replay-unavailable") {
        return windowed;
    }
    const projected = [];
    for (const message of windowed.messages) {
        const result = toWorkerTranscriptMessage(message, "inference");
        if (!result) {
            continue;
        }
        if (result.kind === "provider-replay-unavailable") {
            return result;
        }
        projected.push(result.message);
    }
    return { kind: "complete", messages: projected };
}
/** Fits replay context before minting the exact worker-bound identity bearer. */
export async function fitLaunchDescriptorWithRuntimeIdentity(params) {
    const tokenBytes = measureAgentRuntimeIdentityTokenBytes(params.runtimeIdentity);
    const plan = fitLaunchDescriptor((messages) => params.build("x".repeat(tokenBytes), messages), params.messages, params.measure);
    if (plan.kind !== "launch") {
        return plan;
    }
    const token = await mintAgentRuntimeIdentityToken(params.runtimeIdentity);
    if (Buffer.byteLength(token, "utf8") !== tokenBytes) {
        throw new Error("Agent runtime identity changed while preparing worker launch");
    }
    return {
        kind: "launch",
        plan: {
            ...plan.plan,
            assignment: { ...plan.plan.assignment, agentRuntimeIdentityToken: token },
        },
    };
}
function fitLaunchDescriptor(build, messages, measure) {
    let initialMessages = fitWorkerReplayImages(messages, (candidate) => measure(build(candidate))) ?? messages;
    while (true) {
        const plan = build(initialMessages);
        const bytes = measure(plan);
        if (bytes <= WORKER_PROTOCOL_MAX_INFERENCE_PAYLOAD_BYTES) {
            return { kind: "launch", plan };
        }
        const replayIndex = initialMessages.findLastIndex((message) => message.role === "assistant" && message.providerReplay !== undefined);
        if (replayIndex === 0) {
            return {
                kind: "provider-replay-unavailable",
                reason: "provider-replay-launch-payload-limit",
                bytes,
                limitBytes: WORKER_PROTOCOL_MAX_INFERENCE_PAYLOAD_BYTES,
            };
        }
        const nextTurn = initialMessages.findIndex((message, index) => index > 0 && message.role === "user");
        // A replay owner is a valid context start because its checkpoint replaces
        // the discarded prefix; never advance past it to reach a later user turn.
        const nextStart = replayIndex > 0 && (nextTurn < 0 || nextTurn > replayIndex) ? replayIndex : nextTurn;
        if (nextStart < 0) {
            throw new Error("Worker turn context exceeds the launch descriptor payload limit");
        }
        initialMessages = initialMessages.slice(nextStart);
    }
}
export function parseRuntimeResult(stdout) {
    let value;
    try {
        value = JSON.parse(stdout.trim());
    }
    catch (error) {
        throw new Error("Worker process returned invalid output", { cause: error });
    }
    const result = parseWorkerRuntimeResult(value);
    if (!result) {
        throw new Error("Worker process returned invalid output");
    }
    if (result.status === "not-started") {
        throw new Error(result.errorText);
    }
    return result;
}
export function assistantText(message) {
    if (message.role !== "assistant") {
        return "";
    }
    return message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
}
export function buildWorkerTurnResult(params) {
    const usageAccumulator = createUsageAccumulator();
    const assistants = params.messages.filter((message) => message.role === "assistant");
    let lastRunPromptUsage;
    for (const assistant of assistants) {
        const usage = normalizeUsage(assistant.usage);
        mergeUsageIntoAccumulator(usageAccumulator, usage);
        if (hasNonzeroUsage(usage)) {
            lastRunPromptUsage = usage;
        }
    }
    const lastAssistant = assistants.at(-1);
    const usageMeta = buildUsageAgentMetaFields({
        usageAccumulator,
        latestUsage: lastAssistant?.usage,
        lastRunPromptUsage,
    });
    const reportedModelRef = resolveReportedModelRef({
        ...params.modelRef,
        assistant: lastAssistant,
    });
    const replyText = params.workspaceConflictSummary === undefined
        ? params.text
        : params.text
            ? `${params.text}\n\n${params.workspaceConflictSummary}`
            : params.workspaceConflictSummary;
    return {
        ...(replyText ? { payloads: [{ text: replyText }] } : {}),
        meta: {
            durationMs: params.durationMs,
            agentMeta: {
                sessionId: params.sessionId,
                sessionFile: params.sessionFile,
                provider: reportedModelRef.provider,
                model: reportedModelRef.model,
                usage: usageMeta.usage,
                lastCallUsage: usageMeta.lastCallUsage,
                promptTokens: usageMeta.promptTokens,
            },
            stopReason: params.terminal.stopReason,
            finalAssistantVisibleText: resolveFinalAssistantVisibleText(params.terminal),
            finalAssistantRawText: resolveFinalAssistantRawText(params.terminal),
        },
    };
}
function resolveTurnModelRef(params) {
    const explicitProvider = params.provider?.trim();
    const explicitModel = params.model?.trim();
    const defaults = explicitProvider && explicitModel
        ? undefined
        : resolveDefaultModelForAgent({ cfg: params.config ?? {}, agentId: params.agentId });
    return {
        provider: explicitProvider ?? defaults?.provider ?? "",
        model: explicitModel ?? defaults?.model ?? "",
    };
}
export function assertSupportedTurn(params) {
    if (params.clientTools?.length) {
        throw new Error("Cloud worker turns do not support client-provided tools");
    }
    const modelRef = resolveTurnModelRef(params);
    const explicitRuntime = normalizeOptionalAgentRuntimeId(params.agentHarnessId) ??
        normalizeOptionalAgentRuntimeId(params.agentHarnessRuntimeOverride);
    const runtime = explicitRuntime && !isDefaultAgentRuntimeId(explicitRuntime)
        ? explicitRuntime
        : resolveEffectiveAgentRuntime({
            cfg: params.config ?? {},
            provider: modelRef.provider,
            modelId: modelRef.model,
            agentId: params.agentId,
            sessionKey: params.sessionKey,
        });
    if (runtime !== OPENCLAW_AGENT_RUNTIME_ID) {
        throw new Error(`Cloud worker turns require the OpenClaw runtime, not ${runtime}`);
    }
    return modelRef;
}
