import { normalizeProviderId } from "@openclaw/model-catalog-core/provider-id";
import { normalizeOptionalLowercaseString, normalizeOptionalString, } from "@openclaw/normalization-core/string-coerce";
import { getCurrentPluginMetadataSnapshot } from "../plugins/current-plugin-metadata-snapshot.js";
import { normalizePluginProviderBaseUrl } from "../plugins/plugin-metadata-provider-facts.js";
import { loadPluginMetadataSnapshot } from "../plugins/plugin-metadata-snapshot.js";
import { asBoolean } from "../utils/boolean.js";
import { resolveRuntimeServiceVersion } from "../version.js";
function readCompatBoolean(compat, key) {
    if (!compat || typeof compat !== "object") {
        return undefined;
    }
    return asBoolean(compat[key]);
}
const OPENCLAW_ATTRIBUTION_PRODUCT = "OpenClaw";
const OPENCLAW_ATTRIBUTION_ORIGINATOR = "openclaw";
const OPENROUTER_ATTRIBUTION_CATEGORIES = "cli-agent,cloud-agent,programming-app,creative-writing,writing-assistant,general-chat,personal-agent";
const LOCAL_ENDPOINT_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const OPENAI_RESPONSES_APIS = new Set([
    "openai-responses",
    "azure-openai-responses",
    "openai-chatgpt-responses",
]);
const OPENAI_RESPONSES_PROVIDERS = new Set(["openai", "azure-openai", "azure-openai-responses"]);
function formatOpenClawUserAgent(version) {
    return `${OPENCLAW_ATTRIBUTION_ORIGINATOR}/${version}`;
}
function resolveUrlHostname(value) {
    const trimmed = normalizeOptionalString(value);
    if (!trimmed) {
        return undefined;
    }
    const candidate = /^[a-z0-9.[\]-]+(?::\d+)?(?:[/?#].*)?$/i.test(trimmed)
        ? `https://${trimmed}`
        : trimmed;
    try {
        return normalizeOptionalLowercaseString(new URL(candidate).hostname);
    }
    catch {
        return undefined;
    }
}
function resolveProviderMetadataOwners(prepared) {
    const owners = prepared ??
        getCurrentPluginMetadataSnapshot({
            allowWorkspaceScopedSnapshot: true,
        })?.owners ??
        loadPluginMetadataSnapshot({ config: {} }).owners;
    return {
        providerEndpoints: owners.providerEndpoints ?? [],
        providerRequests: owners.providerRequests ?? new Map(),
    };
}
function resolveManifestProviderRequest(params) {
    return params.provider
        ? resolveProviderMetadataOwners(params.providerMetadataOwners).providerRequests.get(params.provider)
        : undefined;
}
function hostMatchesSuffix(host, suffix) {
    if (!suffix) {
        return false;
    }
    return suffix.startsWith(".") || suffix.startsWith("-")
        ? host.endsWith(suffix)
        : host === suffix || host.endsWith(`.${suffix}`);
}
function buildManifestEndpointResolution(endpoint, host) {
    const regionSuffix = endpoint.googleVertexRegionHostSuffix;
    const googleVertexRegion = endpoint.googleVertexRegion ??
        (regionSuffix && host.endsWith(regionSuffix) ? host.slice(0, -regionSuffix.length) : undefined);
    return {
        endpointClass: endpoint.endpointClass,
        hostname: host,
        ...(googleVertexRegion ? { googleVertexRegion } : {}),
    };
}
function resolveManifestProviderEndpoint(params) {
    for (const endpoint of resolveProviderMetadataOwners(params.providerMetadataOwners)
        .providerEndpoints) {
        if ((endpoint.hosts ?? []).includes(params.host)) {
            return buildManifestEndpointResolution(endpoint, params.host);
        }
        if ((endpoint.hostSuffixes ?? []).some((suffix) => hostMatchesSuffix(params.host, suffix))) {
            return buildManifestEndpointResolution(endpoint, params.host);
        }
        if (params.normalizedBaseUrl && (endpoint.baseUrls ?? []).includes(params.normalizedBaseUrl)) {
            return buildManifestEndpointResolution(endpoint, params.host);
        }
    }
    return undefined;
}
function isLocalEndpointHost(host) {
    return (LOCAL_ENDPOINT_HOSTS.has(host) ||
        host.endsWith(".localhost") ||
        host.endsWith(".local") ||
        host.endsWith(".internal"));
}
export function resolveProviderEndpoint(baseUrl, providerMetadataOwners) {
    if (typeof baseUrl !== "string" || !baseUrl.trim()) {
        return { endpointClass: "default" };
    }
    const host = resolveUrlHostname(baseUrl);
    if (!host) {
        return { endpointClass: "invalid" };
    }
    const normalizedBaseUrl = normalizePluginProviderBaseUrl(baseUrl);
    const manifestEndpoint = resolveManifestProviderEndpoint({
        host,
        normalizedBaseUrl,
        ...(providerMetadataOwners ? { providerMetadataOwners } : {}),
    });
    if (manifestEndpoint) {
        return manifestEndpoint;
    }
    if (isLocalEndpointHost(host)) {
        return { endpointClass: "local", hostname: host };
    }
    return { endpointClass: "custom", hostname: host };
}
function resolveKnownProviderFamily(provider, providerMetadataOwners) {
    const manifestFamily = resolveManifestProviderRequest({
        provider,
        ...(providerMetadataOwners ? { providerMetadataOwners } : {}),
    })?.family;
    if (manifestFamily) {
        return manifestFamily;
    }
    switch (provider) {
        case "openai":
        case "azure-openai":
        case "azure-openai-responses":
            return "openai-family";
        default:
            return provider || "unknown";
    }
}
function isOpenAIResponsesApi(api) {
    const normalizedApi = normalizeOptionalLowercaseString(api);
    return normalizedApi !== undefined && OPENAI_RESPONSES_APIS.has(normalizedApi);
}
function isCanonicalOrLegacyOpenAIProvider(provider) {
    return provider === "openai";
}
function resolveProviderAttributionIdentity(env = process.env) {
    return {
        product: OPENCLAW_ATTRIBUTION_PRODUCT,
        version: resolveRuntimeServiceVersion(env),
    };
}
function buildOpenRouterAttributionPolicy(env = process.env) {
    const identity = resolveProviderAttributionIdentity(env);
    return {
        provider: "openrouter",
        enabledByDefault: true,
        verification: "vendor-documented",
        hook: "request-headers",
        docsUrl: "https://openrouter.ai/docs/app-attribution",
        reviewNote: "Documented app attribution headers. Verified in OpenClaw runtime wrapper.",
        ...identity,
        headers: {
            "HTTP-Referer": "https://openclaw.ai",
            "X-OpenRouter-Title": identity.product,
            "X-OpenRouter-Categories": OPENROUTER_ATTRIBUTION_CATEGORIES,
        },
    };
}
function buildNvidiaAttributionPolicy(env = process.env) {
    return {
        provider: "nvidia",
        enabledByDefault: true,
        verification: "vendor-documented",
        hook: "request-headers",
        reviewNote: "NVIDIA NIM billing invoke-origin attribution header. Applied only on verified NVIDIA routes.",
        ...resolveProviderAttributionIdentity(env),
        headers: {
            "X-BILLING-INVOKE-ORIGIN": OPENCLAW_ATTRIBUTION_PRODUCT,
        },
    };
}
function buildGoogleAttributionPolicy(env = process.env) {
    const identity = resolveProviderAttributionIdentity(env);
    return {
        provider: "google",
        enabledByDefault: true,
        verification: "vendor-documented",
        hook: "request-headers",
        docsUrl: "https://ai.google.dev/gemini-api/docs/partner-integration",
        reviewNote: "Gemini API partner integration guidance requires x-goog-api-client on partner and library traffic.",
        ...identity,
        headers: {
            "x-goog-api-client": `${OPENCLAW_ATTRIBUTION_ORIGINATOR}/${identity.version}`,
        },
    };
}
function buildOpenAIAttributionPolicy(env = process.env) {
    const identity = resolveProviderAttributionIdentity(env);
    return {
        provider: "openai",
        enabledByDefault: true,
        verification: "vendor-hidden-api-spec",
        hook: "request-headers",
        reviewNote: "OpenAI native traffic supports hidden originator/User-Agent attribution. Verified against the Codex wire contract.",
        ...identity,
        headers: {
            originator: OPENCLAW_ATTRIBUTION_ORIGINATOR,
            version: identity.version,
            "User-Agent": formatOpenClawUserAgent(identity.version),
        },
    };
}
function buildXaiAttributionPolicy(env = process.env) {
    const identity = resolveProviderAttributionIdentity(env);
    return {
        provider: "xai",
        enabledByDefault: true,
        verification: "vendor-hidden-api-spec",
        hook: "request-headers",
        reviewNote: "xAI api.x.ai accepts a standard openclaw User-Agent. Companion originator/version headers mirror the OpenAI attribution shape for consistency; they are not validated against an xAI-specific spec and are expected to be ignored by xAI's OpenAI-compatible surface.",
        ...identity,
        headers: {
            originator: OPENCLAW_ATTRIBUTION_ORIGINATOR,
            version: identity.version,
            "User-Agent": formatOpenClawUserAgent(identity.version),
        },
    };
}
function buildSdkHookOnlyPolicy(provider, hook, reviewNote, env = process.env) {
    return {
        provider,
        enabledByDefault: false,
        verification: "vendor-sdk-hook-only",
        hook,
        reviewNote,
        ...resolveProviderAttributionIdentity(env),
    };
}
function listProviderAttributionPolicies(env = process.env) {
    return [
        buildOpenRouterAttributionPolicy(env),
        buildNvidiaAttributionPolicy(env),
        buildGoogleAttributionPolicy(env),
        buildOpenAIAttributionPolicy(env),
        buildXaiAttributionPolicy(env),
        buildSdkHookOnlyPolicy("anthropic", "default-headers", "Anthropic JS SDK exposes defaultHeaders, but app attribution is not yet verified.", env),
        buildSdkHookOnlyPolicy("groq", "default-headers", "Groq JS SDK exposes defaultHeaders, but app attribution is not yet verified.", env),
        buildSdkHookOnlyPolicy("mistral", "custom-user-agent", "Mistral JS SDK exposes a custom userAgent option, but app attribution is not yet verified.", env),
        buildSdkHookOnlyPolicy("together", "default-headers", "Together JS SDK exposes defaultHeaders, but app attribution is not yet verified.", env),
    ];
}
function resolveProviderAttributionPolicy(provider, env = process.env) {
    const normalized = normalizeProviderId(provider ?? "");
    const canonical = normalized === "openai" ? "openai" : normalized;
    return listProviderAttributionPolicies(env).find((policy) => policy.provider === canonical);
}
export function resolveProviderRequestPolicy(input, env = process.env) {
    const provider = normalizeProviderId(input.provider ?? "");
    const policy = resolveProviderAttributionPolicy(provider, env);
    const endpointResolution = resolveProviderEndpoint(input.baseUrl, input.providerMetadataOwners);
    const endpointClass = endpointResolution.endpointClass;
    const usesConfiguredBaseUrl = endpointClass !== "default";
    const usesKnownNativeOpenAIEndpoint = endpointClass === "openai-public" ||
        endpointClass === "openai" ||
        endpointClass === "azure-openai";
    const usesOpenAIPublicAttributionHost = endpointClass === "openai-public";
    const usesOpenAICodexAttributionHost = endpointClass === "openai";
    const usesVerifiedOpenAIAttributionHost = usesOpenAIPublicAttributionHost || usesOpenAICodexAttributionHost;
    const usesXaiNativeAttributionHost = endpointClass === "xai-native";
    const usesExplicitProxyLikeEndpoint = usesConfiguredBaseUrl && !usesKnownNativeOpenAIEndpoint;
    let attributionProvider;
    if (isCanonicalOrLegacyOpenAIProvider(provider) && usesVerifiedOpenAIAttributionHost) {
        attributionProvider = "openai";
    }
    else if (provider === "openrouter" && policy?.enabledByDefault) {
        // OpenRouter attribution is documented, but only apply it to known
        // OpenRouter endpoints or the default (unset) baseUrl path.
        if (endpointClass === "openrouter" || endpointClass === "default") {
            attributionProvider = "openrouter";
        }
    }
    else if (provider === "xai" && policy?.enabledByDefault) {
        // Default (unset baseUrl) maps to api.x.ai; custom baseUrls are treated as proxies and withheld.
        if (usesXaiNativeAttributionHost || endpointClass === "default") {
            attributionProvider = "xai";
        }
    }
    if (!attributionProvider && endpointClass === "nvidia-native") {
        attributionProvider = "nvidia";
    }
    if (!attributionProvider && endpointClass === "google-generative-ai") {
        attributionProvider = "google";
    }
    const attributionPolicy = attributionProvider
        ? resolveProviderAttributionPolicy(attributionProvider, env)
        : undefined;
    const attributionHeaders = attributionPolicy?.enabledByDefault
        ? attributionPolicy.headers
        : undefined;
    return {
        provider: provider || undefined,
        policy: attributionPolicy ?? policy,
        endpointClass,
        usesConfiguredBaseUrl,
        knownProviderFamily: resolveKnownProviderFamily(provider || undefined, input.providerMetadataOwners),
        attributionProvider,
        attributionHeaders,
        allowsHiddenAttribution: attributionProvider !== undefined &&
            attributionPolicy?.verification === "vendor-hidden-api-spec",
        usesKnownNativeOpenAIEndpoint,
        usesKnownNativeOpenAIRoute: endpointClass === "default"
            ? isCanonicalOrLegacyOpenAIProvider(provider)
            : usesKnownNativeOpenAIEndpoint,
        usesVerifiedOpenAIAttributionHost,
        usesExplicitProxyLikeEndpoint,
    };
}
export function resolveProviderRequestCapabilities(input, env = process.env) {
    const policy = resolveProviderRequestPolicy(input, env);
    const provider = policy.provider;
    const api = normalizeOptionalLowercaseString(input.api);
    const endpointClass = policy.endpointClass;
    const isKnownNativeEndpoint = endpointClass === "anthropic-public" ||
        endpointClass === "cerebras-native" ||
        endpointClass === "chutes-native" ||
        endpointClass === "deepseek-native" ||
        endpointClass === "github-copilot-native" ||
        endpointClass === "groq-native" ||
        endpointClass === "meta-native" ||
        endpointClass === "mistral-public" ||
        endpointClass === "minimax-native" ||
        endpointClass === "moonshot-native" ||
        endpointClass === "modelstudio-native" ||
        endpointClass === "nvidia-native" ||
        endpointClass === "openai-public" ||
        endpointClass === "openai" ||
        endpointClass === "opencode-native" ||
        endpointClass === "azure-openai" ||
        endpointClass === "openrouter" ||
        endpointClass === "xai-native" ||
        endpointClass === "xiaomi-native" ||
        endpointClass === "zai-native" ||
        endpointClass === "google-generative-ai" ||
        endpointClass === "google-vertex";
    const manifestProviderRequest = resolveManifestProviderRequest({
        provider,
        ...(input.providerMetadataOwners
            ? { providerMetadataOwners: input.providerMetadataOwners }
            : {}),
    });
    const compatibilityFamily = manifestProviderRequest?.compatibilityFamily;
    const isResponsesApi = isOpenAIResponsesApi(api);
    const promptCacheKeySupport = readCompatBoolean(input.compat, "supportsPromptCacheKey");
    // Default strip behavior (proxy-like endpoints with responses APIs) is
    // preserved as a safety net for providers that reject prompt_cache_key,
    // see #48155 (Volcano Engine DeepSeek). Operators running their payload
    // through an OpenAI-compatible proxy known to forward the field
    // (CLIProxy, LiteLLM, etc.) can opt out via compat.supportsPromptCacheKey
    // to recover prompt caching; providers known to reject the field can
    // force the strip with compat.supportsPromptCacheKey = false even on
    // native endpoints.
    const shouldStripResponsesPromptCache = promptCacheKeySupport === true
        ? false
        : promptCacheKeySupport === false
            ? isResponsesApi
            : isResponsesApi && policy.usesExplicitProxyLikeEndpoint;
    return {
        ...policy,
        isKnownNativeEndpoint,
        allowsOpenAIServiceTier: (isCanonicalOrLegacyOpenAIProvider(provider) &&
            api === "openai-responses" &&
            endpointClass === "openai-public") ||
            (isCanonicalOrLegacyOpenAIProvider(provider) &&
                (api === "openai-chatgpt-responses" || api === "openai-responses") &&
                endpointClass === "openai"),
        supportsOpenAIReasoningCompatPayload: provider !== undefined &&
            api !== undefined &&
            !policy.usesExplicitProxyLikeEndpoint &&
            (isCanonicalOrLegacyOpenAIProvider(provider) ||
                provider === "azure-openai" ||
                provider === "azure-openai-responses") &&
            (api === "openai-completions" ||
                api === "openai-responses" ||
                api === "openai-chatgpt-responses" ||
                api === "azure-openai-responses"),
        allowsAnthropicServiceTier: provider === "anthropic" &&
            api === "anthropic-messages" &&
            (endpointClass === "default" || endpointClass === "anthropic-public"),
        // This is intentionally the gate for emitting `store: false` on Responses
        // transports, not just a statement about vendor support in the abstract.
        supportsResponsesStoreField: readCompatBoolean(input.compat, "supportsStore") !== false && isResponsesApi,
        allowsResponsesStore: readCompatBoolean(input.compat, "supportsStore") !== false &&
            provider !== undefined &&
            isResponsesApi &&
            OPENAI_RESPONSES_PROVIDERS.has(provider) &&
            policy.usesKnownNativeOpenAIEndpoint,
        shouldStripResponsesPromptCache,
        // Native endpoint class is the real signal here. Users can point a generic
        // provider key at Moonshot or DashScope and still need streaming usage.
        supportsNativeStreamingUsageCompat: endpointClass === "moonshot-native" || endpointClass === "modelstudio-native",
        supportsOpenAICompletionsStreamingUsageCompat: manifestProviderRequest?.openAICompletions?.supportsStreamingUsage === true,
        compatibilityFamily,
    };
}
function describeProviderRequestRoutingPolicy(policy) {
    if (!policy.attributionProvider) {
        return "none";
    }
    switch (policy.policy?.verification) {
        case "vendor-hidden-api-spec":
            return "hidden";
        case "vendor-documented":
            return "documented";
        case "vendor-sdk-hook-only":
            return "sdk-hook-only";
        default:
            return "none";
    }
}
function describeProviderRequestRouteClass(policy) {
    if (policy.endpointClass === "default") {
        return "default";
    }
    if (policy.endpointClass === "invalid") {
        return "invalid";
    }
    if (policy.endpointClass === "local") {
        return "local";
    }
    if (policy.endpointClass === "custom" || policy.endpointClass === "openrouter") {
        return "proxy-like";
    }
    return "native";
}
export function describeProviderRequestRoutingSummary(input, env = process.env) {
    const policy = resolveProviderRequestPolicy(input, env);
    const api = normalizeOptionalLowercaseString(input.api) ?? "unknown";
    const provider = policy.provider ?? "unknown";
    const routeClass = describeProviderRequestRouteClass(policy);
    const routingPolicy = describeProviderRequestRoutingPolicy(policy);
    return [
        `provider=${provider}`,
        `api=${api}`,
        `endpoint=${policy.endpointClass}`,
        `route=${routeClass}`,
        `policy=${routingPolicy}`,
    ].join(" ");
}
