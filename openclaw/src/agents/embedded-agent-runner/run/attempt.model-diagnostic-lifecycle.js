import { withProviderAcceptanceObserver } from "@openclaw/ai/transports";
import { isPromiseLike } from "@openclaw/normalization-core/promise-like";
import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
import { fireAndForgetBoundedHook } from "../../../hooks/fire-and-forget.js";
import { diagnosticErrorCategory, diagnosticErrorFailureKind, diagnosticHttpStatusCode, diagnosticProviderRequestIdHash, } from "../../../infra/diagnostic-error-metadata.js";
import { areDiagnosticsEnabledForProcess, } from "../../../infra/diagnostic-events.js";
import { emitCoreModelRequestEndedDiagnosticEvent, emitCoreModelRequestStartedDiagnosticEvent, } from "../../../infra/diagnostic-model-request.js";
import { createChildDiagnosticTraceContext, freezeDiagnosticTraceContext, } from "../../../infra/diagnostic-trace-context.js";
import { formatPropagatedDiagnosticTraceparent } from "../../../infra/diagnostic-trace-propagation.js";
import { emitDiagnosticsTimelineEvent } from "../../../infra/diagnostics-timeline.js";
import { getGlobalHookRunner } from "../../../plugins/hook-runner-global.js";
const TRACEPARENT_HEADER_NAME = "traceparent";
const TIMELINE_ATTRIBUTE_MAX_LENGTH = 256;
function baseModelCallEvent(ctx, callId, trace, promptStats) {
    return {
        runId: ctx.runId,
        callId,
        ...(ctx.sessionKey && { sessionKey: ctx.sessionKey }),
        ...(ctx.sessionId && { sessionId: ctx.sessionId }),
        provider: ctx.provider,
        model: ctx.model,
        ...(ctx.api && { api: ctx.api }),
        ...(ctx.transport && { transport: ctx.transport }),
        observationUnit: "request",
        ...(ctx.contextTokenBudget ? { contextTokenBudget: ctx.contextTokenBudget } : {}),
        ...(ctx.contextWindowSource ? { contextWindowSource: ctx.contextWindowSource } : {}),
        ...(ctx.contextWindowReferenceTokens
            ? { contextWindowReferenceTokens: ctx.contextWindowReferenceTokens }
            : {}),
        ...(promptStats ? { promptStats } : {}),
        trace,
    };
}
function modelContentPrivateData(modelContent) {
    return modelContent ? { modelContent } : undefined;
}
function boundedTimelineAttribute(value) {
    return truncateUtf16Safe(value?.trim() ?? "", TIMELINE_ATTRIBUTE_MAX_LENGTH) || undefined;
}
function emitProviderRequestTimelineEvent(eventBase, startedAt, durationMs, ok, responseStatus, providerAcceptanceKind) {
    const provider = boundedTimelineAttribute(eventBase.provider);
    const model = boundedTimelineAttribute(eventBase.model);
    const api = boundedTimelineAttribute(eventBase.api);
    const transport = boundedTimelineAttribute(eventBase.transport);
    emitDiagnosticsTimelineEvent({
        type: "provider.request",
        name: "provider.request",
        timestamp: new Date(startedAt).toISOString(),
        runId: eventBase.runId,
        spanId: eventBase.callId,
        durationMs,
        provider,
        operation: api ?? transport ?? "model.call",
        ok,
        ...(responseStatus !== undefined ? { status: responseStatus } : {}),
        attributes: {
            ...(model ? { model } : {}),
            ...(api ? { api } : {}),
            ...(transport ? { transport } : {}),
            providerAccepted: providerAcceptanceKind !== undefined,
            ...(providerAcceptanceKind ? { providerAcceptanceKind } : {}),
        },
    });
}
function modelCallErrorFields(err) {
    const upstreamRequestIdHash = diagnosticProviderRequestIdHash(err);
    const failureKind = diagnosticErrorFailureKind(err);
    return {
        errorCategory: diagnosticErrorCategory(err),
        ...(failureKind ? { failureKind, memory: processMemoryUsageSnapshot() } : {}),
        ...(upstreamRequestIdHash ? { upstreamRequestIdHash } : {}),
    };
}
function processMemoryUsageSnapshot() {
    try {
        const memory = process.memoryUsage();
        return {
            rssBytes: memory.rss,
            heapTotalBytes: memory.heapTotal,
            heapUsedBytes: memory.heapUsed,
            externalBytes: memory.external,
            arrayBuffersBytes: memory.arrayBuffers,
        };
    }
    catch {
        return undefined;
    }
}
function modelCallHookEventBase(eventBase) {
    return {
        runId: eventBase.runId,
        callId: eventBase.callId,
        ...(eventBase.sessionKey ? { sessionKey: eventBase.sessionKey } : {}),
        ...(eventBase.sessionId ? { sessionId: eventBase.sessionId } : {}),
        provider: eventBase.provider,
        model: eventBase.model,
        ...(eventBase.api ? { api: eventBase.api } : {}),
        ...(eventBase.transport ? { transport: eventBase.transport } : {}),
        ...(eventBase.contextTokenBudget ? { contextTokenBudget: eventBase.contextTokenBudget } : {}),
        ...(eventBase.contextWindowSource
            ? { contextWindowSource: eventBase.contextWindowSource }
            : {}),
        ...(eventBase.contextWindowReferenceTokens
            ? { contextWindowReferenceTokens: eventBase.contextWindowReferenceTokens }
            : {}),
    };
}
function modelCallHookContext(eventBase) {
    return Object.freeze({
        runId: eventBase.runId,
        trace: eventBase.trace,
        ...(eventBase.sessionKey ? { sessionKey: eventBase.sessionKey } : {}),
        ...(eventBase.sessionId ? { sessionId: eventBase.sessionId } : {}),
        modelProviderId: eventBase.provider,
        modelId: eventBase.model,
        ...(eventBase.contextTokenBudget ? { contextTokenBudget: eventBase.contextTokenBudget } : {}),
        ...(eventBase.contextWindowSource
            ? { contextWindowSource: eventBase.contextWindowSource }
            : {}),
        ...(eventBase.contextWindowReferenceTokens
            ? { contextWindowReferenceTokens: eventBase.contextWindowReferenceTokens }
            : {}),
    });
}
function dispatchModelCallStartedHook(eventBase) {
    const hookRunner = getGlobalHookRunner();
    if (!hookRunner?.hasHooks("model_call_started")) {
        return;
    }
    const event = Object.freeze(modelCallHookEventBase(eventBase));
    const hookCtx = modelCallHookContext(eventBase);
    fireAndForgetBoundedHook(() => hookRunner.runModelCallStarted(event, hookCtx), "model_call_started plugin hook failed");
}
function dispatchModelCallEndedHook(eventBase, fields) {
    const hookRunner = getGlobalHookRunner();
    if (!hookRunner?.hasHooks("model_call_ended")) {
        return;
    }
    const event = Object.freeze({
        ...modelCallHookEventBase(eventBase),
        ...fields,
    });
    const hookCtx = modelCallHookContext(eventBase);
    fireAndForgetBoundedHook(() => hookRunner.runModelCallEnded(event, hookCtx), "model_call_ended plugin hook failed");
}
function emitModelCallCompleted(eventBase, startedAt, observer, ownerGeneration) {
    if (observer.state.terminalEventEmitted) {
        return;
    }
    observer.state.terminalEventEmitted = true;
    const durationMs = Date.now() - startedAt;
    const sizeTimingFields = observer.sizeTimingFields();
    emitProviderRequestTimelineEvent(eventBase, startedAt, durationMs, true, observer.state.responseStatus, observer.state.providerAcceptanceKind);
    emitCoreModelRequestEndedDiagnosticEvent({
        type: "model.call.completed",
        ...eventBase,
        durationMs,
        ...sizeTimingFields,
        ...observer.usageField(),
    }, ownerGeneration, modelContentPrivateData(observer.completedContent()));
    if (!observer.state.suppressPluginHooks) {
        dispatchModelCallEndedHook(eventBase, {
            durationMs,
            outcome: "completed",
            ...sizeTimingFields,
        });
    }
}
function emitModelCallError(eventBase, startedAt, observer, err, ownerGeneration) {
    if (observer.state.terminalEventEmitted) {
        return;
    }
    observer.state.terminalEventEmitted = true;
    const durationMs = Date.now() - startedAt;
    const sizeTimingFields = observer.sizeTimingFields();
    const fields = modelCallErrorFields(err);
    const errorStatus = diagnosticHttpStatusCode(err);
    const responseStatus = observer.state.responseStatus ?? (errorStatus === undefined ? undefined : Number(errorStatus));
    emitProviderRequestTimelineEvent(eventBase, startedAt, durationMs, false, responseStatus, observer.state.providerAcceptanceKind);
    emitCoreModelRequestEndedDiagnosticEvent({
        type: "model.call.error",
        ...eventBase,
        durationMs,
        ...sizeTimingFields,
        ...fields,
        ...observer.usageField(),
    }, ownerGeneration, modelContentPrivateData(observer.completedContent()));
    if (!observer.state.suppressPluginHooks) {
        dispatchModelCallEndedHook(eventBase, {
            durationMs,
            outcome: "error",
            ...sizeTimingFields,
            ...fields,
        });
    }
}
function withDiagnosticRequestContext(options, trace, observer, callId) {
    const traceparent = formatPropagatedDiagnosticTraceparent(trace);
    const originalOnPayload = options?.onPayload;
    const originalOnResponse = options?.onResponse;
    const onPayload = (payload, model) => {
        if (!originalOnPayload) {
            observer.assignRequestPayloadBytes(payload);
            return undefined;
        }
        const result = originalOnPayload(payload, model);
        if (isPromiseLike(result)) {
            return result.then((replacement) => {
                observer.assignRequestPayloadBytes(replacement ?? payload);
                return replacement;
            });
        }
        observer.assignRequestPayloadBytes(result ?? payload);
        return result;
    };
    const onResponse = (response, model) => {
        // Retrying providers can expose several responses; the terminal request status
        // is the latest response observed before the model call completes or fails.
        observer.state.responseStatus = response.status;
        return originalOnResponse?.(response, model);
    };
    const headers = {};
    for (const [key, value] of Object.entries(options?.headers ?? {})) {
        if (key.toLowerCase() === TRACEPARENT_HEADER_NAME) {
            continue;
        }
        headers[key] = value;
    }
    if (traceparent) {
        headers[TRACEPARENT_HEADER_NAME] = traceparent;
    }
    const requestOptions = {
        ...options,
        requestId: callId,
        ...((options?.headers || traceparent) && { headers }),
        onPayload,
        onResponse,
    };
    return withProviderAcceptanceObserver(requestOptions, (acceptance) => {
        observer.state.providerAcceptanceKind = acceptance.kind;
        if (acceptance.kind === "http_response") {
            observer.state.responseStatus = acceptance.status;
        }
    });
}
export function createModelLifecycle(params) {
    const callId = params.ctx.nextCallId();
    const trace = freezeDiagnosticTraceContext(createChildDiagnosticTraceContext(params.ctx.trace));
    const observer = params.createObserver(areDiagnosticsEnabledForProcess());
    const eventBase = baseModelCallEvent(params.ctx, callId, trace, observer.promptStats);
    emitCoreModelRequestStartedDiagnosticEvent(eventBase, params.ctx.ownerGeneration, params.requestTimeoutMs, modelContentPrivateData(observer.modelContent));
    if (params.ctx.suppressPluginHooks !== true) {
        dispatchModelCallStartedHook(eventBase);
    }
    params.ctx.onStarted?.();
    const startedAt = Date.now();
    const propagatedOptions = withDiagnosticRequestContext(params.options, trace, observer, callId);
    return {
        eventBase,
        observer,
        propagatedOptions,
        startedAt,
        emitCompleted() {
            emitModelCallCompleted(eventBase, startedAt, observer, params.ctx.ownerGeneration);
        },
        emitError(err) {
            emitModelCallError(eventBase, startedAt, observer, err, params.ctx.ownerGeneration);
        },
    };
}
