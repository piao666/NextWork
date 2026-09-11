import { codeModeToolSurfaceObserver, resolveOpenAIReasoningEffortForModel, supportsOpenAIReasoningEffort, } from "@openclaw/ai/internal/openai";
import { filterCodeModePayloadTools, isCodeModeModelVisibleToolName, readCodeModePayloadToolName, flattenCompletionMessagesToStringContent, stripCompletionMessagesToRoleContent, applyOpenAIResponsesPayloadPolicy, resolveOpenAIResponsesPayloadPolicy, } from "@openclaw/ai/transports";
import { isPromiseLike } from "@openclaw/normalization-core/promise-like";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
// OpenAI stream wrapper normalizes OpenAI-compatible streamed tool and text events.
import { normalizeFastMode, normalizeOptionalLowercaseString, readStringValue, } from "@openclaw/normalization-core/string-coerce";
import { patchCodexNativeWebSearchPayload, resolveCodexNativeSearchActivation, } from "../../../agents/codex-native-web-search-core.js";
import { resolveOpenAITextVerbosity, } from "../../../agents/openai-text-verbosity.js";
import { createOpenAIResponsesTransportStreamFn } from "../../../agents/openai-transport-stream.js";
import { getModelProviderRequestRouteFacts, resolveProviderRequestPolicyConfig, } from "../../../agents/provider-request-config.js";
import { isCodeModeDiagnosticEnabled, logCodeModeDiagnostic, } from "../../../logging/code-mode-diagnostic.js";
import { createSubsystemLogger } from "../../../logging/subsystem.js";
import { streamSimple } from "../../stream.js";
import { mapThinkingLevelToReasoningEffort } from "./reasoning-effort-utils.js";
import { streamWithPayloadPatch } from "./stream-payload-utils.js";
const log = createSubsystemLogger("llm/providers/stream-wrappers");
export { resolveOpenAITextVerbosity };
function resolveOpenAITextVerbosityForModel(model, verbosity) {
    const api = normalizeOptionalLowercaseString(model.api);
    const provider = normalizeOptionalLowercaseString(model.provider);
    const id = normalizeOptionalLowercaseString(model.id);
    if (api === "openai-responses" && provider === "openai" && id === "chat-latest") {
        return "medium";
    }
    return verbosity;
}
function resolveOpenAIRequestCapabilities(model) {
    const compat = model.compat && typeof model.compat === "object"
        ? model.compat
        : undefined;
    return resolveProviderRequestPolicyConfig({
        provider: readStringValue(model.provider),
        api: readStringValue(model.api),
        baseUrl: readStringValue(model.baseUrl),
        compat,
        capability: "llm",
        transport: "stream",
        routeFacts: getModelProviderRequestRouteFacts(model),
    }).capabilities;
}
function shouldApplyOpenAIAttributionHeaders(model) {
    const attributionProvider = resolveOpenAIRequestCapabilities(model).attributionProvider;
    return attributionProvider === "openai" ? attributionProvider : undefined;
}
function shouldUseCodexNativeTransport(model) {
    const api = readStringValue(model.api);
    if (api !== "openai-chatgpt-responses") {
        return false;
    }
    return resolveOpenAIRequestCapabilities(model).endpointClass === "openai";
}
function shouldApplyOpenAIServiceTier(model) {
    return resolveOpenAIResponsesPayloadPolicy(model, { storeMode: "disable" }).allowsServiceTier;
}
function isCodeModeEnabled(config) {
    const tools = config?.tools;
    if (!tools || typeof tools !== "object") {
        return false;
    }
    const codeMode = tools.codeMode;
    if (codeMode === true) {
        return true;
    }
    return Boolean(codeMode &&
        typeof codeMode === "object" &&
        codeMode.enabled === true);
}
function filterCodeModePayloadHookResult(payload, nextPayload, visibleToolNames, allowedHostedToolTypes, observer) {
    const finalPayload = nextPayload === undefined ? payload : nextPayload;
    filterCodeModePayloadTools(finalPayload, visibleToolNames, allowedHostedToolTypes, observer);
    return nextPayload === undefined ? undefined : finalPayload;
}
function resolveCodeModeVisibleToolNames(context) {
    if (!Array.isArray(context.tools)) {
        return undefined;
    }
    const names = new Set(context.tools
        .map(readCodeModePayloadToolName)
        .filter((name) => typeof name === "string"));
    return isCodeModeModelVisibleToolName("exec", names) &&
        isCodeModeModelVisibleToolName("wait", names)
        ? names
        : undefined;
}
function shouldApplyOpenAIReasoningCompatibility(model) {
    const api = readStringValue(model.api);
    const provider = readStringValue(model.provider);
    if (!api || !provider) {
        return false;
    }
    return resolveOpenAIRequestCapabilities(model).supportsOpenAIReasoningCompatPayload;
}
function shouldFlattenOpenAICompletionMessages(model) {
    const compat = model.compat && typeof model.compat === "object"
        ? model.compat
        : undefined;
    return model.api === "openai-completions" && compat?.requiresStringContent === true;
}
function shouldStripOpenAICompletionTools(model) {
    const compat = model.compat && typeof model.compat === "object"
        ? model.compat
        : undefined;
    return model.api === "openai-completions" && compat?.supportsTools === false;
}
function shouldStripOpenAICompletionMessageKeys(model) {
    const compat = model.compat && typeof model.compat === "object"
        ? model.compat
        : undefined;
    return model.api === "openai-completions" && compat?.strictMessageKeys === true;
}
function hasResponsesWebSearchTool(tools) {
    if (!Array.isArray(tools)) {
        return false;
    }
    return tools.some((tool) => {
        if (!isRecord(tool)) {
            return false;
        }
        if (tool.type === "web_search") {
            return true;
        }
        if (tool.type === "function" && tool.name === "web_search") {
            return true;
        }
        const fn = tool.function;
        return isRecord(fn) && fn.name === "web_search";
    });
}
function resolveOpenAIThinkingPayloadEffort(params) {
    const provider = normalizeOptionalLowercaseString(params.model.provider);
    const defaultEffort = mapThinkingLevelToReasoningEffort(params.thinkingLevel);
    const usesNativeMax = provider === "openai" && supportsOpenAIReasoningEffort(params.model, "max");
    // Native max-capable models have family-specific lower bounds. Compatible
    // providers keep literal minimal and max/xhigh until their owners opt in.
    const needsModelAwareEffort = provider === "openai" &&
        (params.thinkingLevel === "max" || (params.thinkingLevel === "minimal" && usesNativeMax));
    const mapped = needsModelAwareEffort
        ? (resolveOpenAIReasoningEffortForModel({
            model: params.model,
            effort: params.thinkingLevel,
        }) ?? defaultEffort)
        : defaultEffort;
    if (mapped !== "minimal" || !hasResponsesWebSearchTool(params.payloadObj.tools)) {
        return mapped;
    }
    return (resolveOpenAIReasoningEffortForModel({
        model: params.model,
        effort: "low",
    }) ?? mapped);
}
function raiseMinimalReasoningForResponsesWebSearchPayload(params) {
    const reasoning = params.payloadObj.reasoning;
    if (!isRecord(reasoning) || reasoning.effort !== "minimal") {
        return;
    }
    if (!hasResponsesWebSearchTool(params.payloadObj.tools)) {
        return;
    }
    const nextEffort = resolveOpenAIReasoningEffortForModel({
        model: params.model,
        effort: "low",
    });
    if (nextEffort && nextEffort !== "minimal" && nextEffort !== "none") {
        reasoning.effort = nextEffort;
    }
}
function normalizeOpenAIServiceTier(value) {
    if (typeof value !== "string") {
        return undefined;
    }
    const normalized = normalizeOptionalLowercaseString(value);
    if (normalized === "auto" ||
        normalized === "default" ||
        normalized === "flex" ||
        normalized === "priority") {
        return normalized;
    }
    return undefined;
}
/** @deprecated OpenAI provider-owned stream helper; do not use from third-party plugins. */
export function resolveOpenAIServiceTier(extraParams) {
    const raw = extraParams?.serviceTier ?? extraParams?.service_tier;
    const normalized = normalizeOpenAIServiceTier(raw);
    if (raw !== undefined && normalized === undefined) {
        const rawSummary = typeof raw === "string" ? raw : typeof raw;
        log.warn(`ignoring invalid OpenAI service tier param: ${rawSummary}`);
    }
    return normalized;
}
function normalizeOpenAIFastMode(value) {
    if (typeof value === "function") {
        return normalizeOpenAIFastMode(value());
    }
    const fastMode = normalizeFastMode(value);
    return fastMode === "auto" ? undefined : fastMode;
}
/** @deprecated OpenAI provider-owned stream helper; do not use from third-party plugins. */
export function resolveOpenAIFastMode(extraParams) {
    const raw = extraParams?.fastMode ?? extraParams?.fast_mode;
    const normalized = normalizeOpenAIFastMode(raw);
    if (raw !== undefined &&
        normalized === undefined &&
        typeof raw !== "function" &&
        normalizeFastMode(raw) !== "auto") {
        const rawSummary = typeof raw === "string" ? raw : typeof raw;
        log.warn(`ignoring invalid OpenAI fast mode param: ${rawSummary}`);
    }
    return normalized;
}
function applyOpenAIFastModePayloadOverrides(params) {
    if (params.payloadObj.service_tier === undefined && shouldApplyOpenAIServiceTier(params.model)) {
        params.payloadObj.service_tier = "priority";
    }
}
/** @deprecated OpenAI provider-owned stream helper; do not use from third-party plugins. */
export function createOpenAIResponsesContextManagementWrapper(baseStreamFn, extraParams) {
    const underlying = baseStreamFn ?? streamSimple;
    return (model, context, options) => {
        const policy = resolveOpenAIResponsesPayloadPolicy(model, {
            extraParams,
            enablePromptCacheStripping: true,
            enableServerCompaction: true,
            storeMode: "provider-policy",
        });
        if (policy.explicitStore === undefined &&
            !policy.useServerCompaction &&
            !policy.shouldStripStore &&
            !policy.shouldStripPromptCache &&
            !policy.shouldStripDisabledReasoningPayload) {
            return underlying(model, context, options);
        }
        const originalOnPayload = options?.onPayload;
        const effectiveStore = policy.shouldStripStore ? false : policy.explicitStore;
        const replayResponsesItemIds = effectiveStore ??
            options?.replayResponsesItemIds;
        const nextOptions = {
            ...options,
            ...(replayResponsesItemIds === undefined ? {} : { replayResponsesItemIds }),
            onPayload: (payload) => {
                if (payload && typeof payload === "object") {
                    applyOpenAIResponsesPayloadPolicy(payload, policy);
                }
                return originalOnPayload?.(payload, model);
            },
        };
        return underlying(model, context, nextOptions);
    };
}
/** @deprecated OpenAI provider-owned stream helper; do not use from third-party plugins. */
export function createOpenAIReasoningCompatibilityWrapper(baseStreamFn) {
    const underlying = baseStreamFn ?? streamSimple;
    return (model, context, options) => {
        if (!shouldApplyOpenAIReasoningCompatibility(model)) {
            return underlying(model, context, options);
        }
        return streamWithPayloadPatch(underlying, model, context, options, (payloadObj) => {
            applyOpenAIResponsesPayloadPolicy(payloadObj, resolveOpenAIResponsesPayloadPolicy(model, { storeMode: "preserve" }));
        });
    };
}
/** @deprecated OpenAI provider-owned stream helper; do not use from third-party plugins. */
export function createOpenAIStringContentWrapper(baseStreamFn) {
    const underlying = baseStreamFn ?? streamSimple;
    return (model, context, options) => {
        if (!shouldFlattenOpenAICompletionMessages(model)) {
            return underlying(model, context, options);
        }
        return streamWithPayloadPatch(underlying, model, context, options, (payloadObj) => {
            if (!Array.isArray(payloadObj.messages)) {
                return;
            }
            payloadObj.messages = flattenCompletionMessagesToStringContent(payloadObj.messages);
        });
    };
}
/** @deprecated OpenAI provider-owned stream helper; do not use from third-party plugins. */
export function createOpenAICompletionsStrictMessageKeysWrapper(baseStreamFn) {
    const underlying = baseStreamFn ?? streamSimple;
    return (model, context, options) => {
        if (!shouldStripOpenAICompletionMessageKeys(model)) {
            return underlying(model, context, options);
        }
        return streamWithPayloadPatch(underlying, model, context, options, (payloadObj) => {
            if (!Array.isArray(payloadObj.messages)) {
                return;
            }
            payloadObj.messages = stripCompletionMessagesToRoleContent(payloadObj.messages);
        });
    };
}
/** @deprecated OpenAI provider-owned stream helper; do not use from third-party plugins. */
export function createOpenAICompletionsToolsCompatWrapper(baseStreamFn) {
    const underlying = baseStreamFn ?? streamSimple;
    return (model, context, options) => {
        if (!shouldStripOpenAICompletionTools(model)) {
            return underlying(model, context, options);
        }
        return streamWithPayloadPatch(underlying, model, context, options, (payloadObj) => {
            delete payloadObj.tools;
            delete payloadObj.tool_choice;
            delete payloadObj.parallel_tool_calls;
        });
    };
}
/** @deprecated OpenAI provider-owned stream helper; do not use from third-party plugins. */
export function createOpenAIThinkingLevelWrapper(baseStreamFn, thinkingLevel) {
    const underlying = baseStreamFn ?? streamSimple;
    if (!thinkingLevel) {
        return underlying;
    }
    return (model, context, options) => {
        if (!shouldApplyOpenAIReasoningCompatibility(model)) {
            if (thinkingLevel === "off") {
                return underlying(model, context, options);
            }
            return streamWithPayloadPatch(underlying, model, context, options, (payloadObj) => {
                raiseMinimalReasoningForResponsesWebSearchPayload({ model, payloadObj });
            });
        }
        return streamWithPayloadPatch(underlying, model, context, options, (payloadObj) => {
            const existingReasoning = payloadObj.reasoning;
            if (thinkingLevel === "off") {
                if (existingReasoning !== undefined) {
                    delete payloadObj.reasoning;
                }
                return;
            }
            const reasoningEffort = resolveOpenAIThinkingPayloadEffort({
                model,
                payloadObj,
                thinkingLevel,
            });
            if (existingReasoning === "none") {
                payloadObj.reasoning = { effort: reasoningEffort };
                return;
            }
            if (existingReasoning &&
                typeof existingReasoning === "object" &&
                !Array.isArray(existingReasoning)) {
                existingReasoning.effort = reasoningEffort;
                raiseMinimalReasoningForResponsesWebSearchPayload({ model, payloadObj });
            }
        });
    };
}
/** @deprecated OpenAI provider-owned stream helper; do not use from third-party plugins. */
export function createOpenAIFastModeWrapper(baseStreamFn, enabled = true) {
    const underlying = baseStreamFn ?? streamSimple;
    return (model, context, options) => {
        if (normalizeOpenAIFastMode(enabled) !== true ||
            (model.api !== "openai-responses" &&
                model.api !== "openai-chatgpt-responses" &&
                model.api !== "azure-openai-responses") ||
            model.provider !== "openai") {
            return underlying(model, context, options);
        }
        const originalOnPayload = options?.onPayload;
        return underlying(model, context, {
            ...options,
            onPayload: (payload) => {
                if (payload && typeof payload === "object") {
                    applyOpenAIFastModePayloadOverrides({
                        payloadObj: payload,
                        model,
                    });
                }
                return originalOnPayload?.(payload, model);
            },
        });
    };
}
/** @deprecated OpenAI provider-owned stream helper; do not use from third-party plugins. */
export function createOpenAIServiceTierWrapper(baseStreamFn, serviceTier) {
    const underlying = baseStreamFn ?? streamSimple;
    return (model, context, options) => {
        if (!shouldApplyOpenAIServiceTier(model)) {
            return underlying(model, context, options);
        }
        return streamWithPayloadPatch(underlying, model, context, options, (payloadObj) => {
            if (payloadObj.service_tier === undefined) {
                payloadObj.service_tier = serviceTier;
            }
        });
    };
}
/** @deprecated OpenAI provider-owned stream helper; do not use from third-party plugins. */
export function createOpenAITextVerbosityWrapper(baseStreamFn, verbosity) {
    const underlying = baseStreamFn ?? streamSimple;
    return (model, context, options) => {
        if (model.api !== "openai-responses" && model.api !== "openai-chatgpt-responses") {
            return underlying(model, context, options);
        }
        const resolvedVerbosity = resolveOpenAITextVerbosityForModel(model, verbosity);
        const shouldOverrideExistingVerbosity = model.api === "openai-chatgpt-responses" || resolvedVerbosity !== verbosity;
        const originalOnPayload = options?.onPayload;
        return underlying(model, context, {
            ...options,
            onPayload: (payload) => {
                if (payload && typeof payload === "object") {
                    const payloadObj = payload;
                    const existingText = payloadObj.text && typeof payloadObj.text === "object"
                        ? payloadObj.text
                        : {};
                    if (shouldOverrideExistingVerbosity || existingText.verbosity === undefined) {
                        payloadObj.text = { ...existingText, verbosity: resolvedVerbosity };
                    }
                }
                return originalOnPayload?.(payload, model);
            },
        });
    };
}
/** @deprecated OpenAI Codex provider-owned stream helper; do not use from third-party plugins. */
export function createCodexNativeWebSearchWrapper(baseStreamFn, params) {
    const underlying = baseStreamFn ?? streamSimple;
    return (model, context, options) => {
        // Under `tools.codeMode.enabled: "auto"` the config alone cannot prove the
        // surface; the run-level wrapper passes it down via stream options so the
        // provider-family wrapper stays aligned for the same request.
        const codeModeSurfaceFromOptions = options?.openclawCodeModeToolSurface === true;
        const codeModeVisibleToolNames = resolveCodeModeVisibleToolNames(context);
        const resolveNativeSearchActivation = () => resolveCodexNativeSearchActivation({
            config: params.config,
            modelProvider: readStringValue(model.provider),
            modelApi: readStringValue(model.api),
            modelId: readStringValue(model.id),
            agentId: params.agentId,
            sessionKey: params.sessionKey,
            sandboxToolPolicy: params.sandboxToolPolicy,
            messageProvider: params.messageProvider,
            agentAccountId: params.agentAccountId,
            groupId: params.groupId,
            groupChannel: params.groupChannel,
            groupSpace: params.groupSpace,
            spawnedBy: params.spawnedBy,
            senderId: params.senderId,
            senderName: params.senderName,
            senderUsername: params.senderUsername,
            senderE164: params.senderE164,
            agentDir: params.agentDir,
        });
        if ((params.codeModeToolSurfaceEnabled === true ||
            codeModeSurfaceFromOptions ||
            isCodeModeEnabled(params.config)) &&
            codeModeVisibleToolNames) {
            // Every spread below must retain this request-scoped Set so the provider policy owner
            // and final Responses egress agree on the same hosted-tool authorization fact.
            const allowedHostedToolTypes = options
                ?.openclawCodeModeAllowedHostedToolTypes ?? new Set();
            const activation = params.nativeWebSearchAllowedByToolPolicy === false
                ? undefined
                : resolveNativeSearchActivation();
            if (activation?.state === "native_active") {
                allowedHostedToolTypes.add("web_search");
            }
            if (activation?.state === "native_active" || activation?.codexNativeEnabled) {
                const outcome = activation.state === "native_active"
                    ? `activating (${activation.codexMode})`
                    : `skipping (${activation.inactiveReason ?? "inactive"})`;
                log.debug(`${outcome} Codex native web search alongside code mode for ${model.provider ?? "unknown"}/${model.id ?? "unknown"}`);
            }
            const originalOnPayload = options?.onPayload;
            const codeModeDiagnosticsEnabled = isCodeModeDiagnosticEnabled();
            const existingToolSurfaceObserver = codeModeToolSurfaceObserver.get(options);
            const existingToolSurfaceCollector = codeModeToolSurfaceObserver.getCollector(options);
            const observedBeforeToolIdentities = new Set();
            const collectToolSurface = existingToolSurfaceCollector ??
                (codeModeDiagnosticsEnabled
                    ? ({ beforeToolIdentities }) => {
                        for (const identity of beforeToolIdentities) {
                            observedBeforeToolIdentities.add(identity);
                        }
                    }
                    : undefined);
            let diagnosticEmitted = false;
            const observeToolSurface = existingToolSurfaceObserver ??
                (codeModeDiagnosticsEnabled
                    ? ({ beforeToolIdentities, afterToolIdentities }) => {
                        for (const identity of beforeToolIdentities) {
                            observedBeforeToolIdentities.add(identity);
                        }
                        if (diagnosticEmitted) {
                            return;
                        }
                        diagnosticEmitted = true;
                        const retained = new Set(afterToolIdentities);
                        const allBeforeToolIdentities = [...observedBeforeToolIdentities];
                        logCodeModeDiagnostic(log, "provider-tool-surface", {
                            provider: readStringValue(model.provider),
                            model: readStringValue(model.id),
                            beforeToolIdentities: allBeforeToolIdentities,
                            afterToolIdentities,
                            removedToolIdentities: allBeforeToolIdentities.filter((identity) => !retained.has(identity)),
                        });
                    }
                    : undefined);
            const codeModeOptions = {
                ...options,
                openclawCodeModeToolSurface: true,
                openclawCodeModeAllowedHostedToolTypes: allowedHostedToolTypes,
                onPayload: (payload) => {
                    if (activation?.state === "native_active") {
                        patchCodexNativeWebSearchPayload({ payload, config: params.config });
                    }
                    filterCodeModePayloadHookResult(payload, undefined, codeModeVisibleToolNames, allowedHostedToolTypes, collectToolSurface);
                    const nextPayload = originalOnPayload?.(payload, model);
                    if (isPromiseLike(nextPayload)) {
                        return Promise.resolve(nextPayload).then((resolvedPayload) => filterCodeModePayloadHookResult(payload, resolvedPayload, codeModeVisibleToolNames, allowedHostedToolTypes, observeToolSurface));
                    }
                    return filterCodeModePayloadHookResult(payload, nextPayload, codeModeVisibleToolNames, allowedHostedToolTypes, observeToolSurface);
                },
            };
            if (observeToolSurface && !existingToolSurfaceObserver) {
                codeModeToolSurfaceObserver.set(codeModeOptions, observeToolSurface, collectToolSurface);
            }
            return underlying(model, context, codeModeOptions);
        }
        if (params.nativeWebSearchAllowedByToolPolicy === false) {
            log.debug(`skipping Codex native web search (tool_policy_denied) for ${model.provider ?? "unknown"}/${model.id ?? "unknown"}`);
            return underlying(model, context, options);
        }
        const activation = resolveNativeSearchActivation();
        if (activation.state !== "native_active") {
            if (activation.codexNativeEnabled) {
                log.debug(`skipping Codex native web search (${activation.inactiveReason ?? "inactive"}) for ${model.provider ?? "unknown"}/${model.id ?? "unknown"}`);
            }
            return underlying(model, context, options);
        }
        log.debug(`activating Codex native web search (${activation.codexMode}) for ${model.provider ?? "unknown"}/${model.id ?? "unknown"}`);
        const originalOnPayload = options?.onPayload;
        return underlying(model, context, {
            ...options,
            onPayload: (payload) => {
                const result = patchCodexNativeWebSearchPayload({
                    payload,
                    config: params.config,
                });
                if (result.status === "payload_not_object") {
                    log.debug("Skipping Codex native web search injection because provider payload is not an object");
                }
                else if (result.status === "native_tool_already_present") {
                    log.debug("Codex native web search tool already present in provider payload");
                }
                else if (result.status === "injected") {
                    log.debug("Injected Codex native web search tool into provider payload");
                }
                return originalOnPayload?.(payload, model);
            },
        });
    };
}
/** @deprecated OpenAI provider-owned stream helper; do not use from third-party plugins. */
export function createOpenAIAttributionHeadersWrapper(baseStreamFn, opts) {
    const underlying = baseStreamFn ?? streamSimple;
    return (model, context, options) => {
        const attributionProvider = shouldApplyOpenAIAttributionHeaders(model);
        if (!attributionProvider) {
            return underlying(model, context, options);
        }
        const shouldCreateCodexTransport = shouldUseCodexNativeTransport(model) &&
            (baseStreamFn === undefined || baseStreamFn === streamSimple);
        const streamFn = shouldCreateCodexTransport
            ? (opts?.codexNativeTransportStreamFn ?? createOpenAIResponsesTransportStreamFn())
            : underlying;
        return streamFn(model, context, {
            ...options,
            headers: resolveProviderRequestPolicyConfig({
                provider: attributionProvider,
                api: readStringValue(model.api),
                baseUrl: readStringValue(model.baseUrl),
                capability: "llm",
                transport: "stream",
                routeFacts: getModelProviderRequestRouteFacts(model),
                callerHeaders: options?.headers,
                precedence: "defaults-win",
            }).headers,
        });
    };
}
/* oxlint-disable max-lines -- TODO: split this grandfathered oversized file. */
