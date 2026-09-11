/**
 * Direct SDK/HTTP calls for providers that support native PDF document input.
 * This bypasses shared model runtime's content type system which does not have a "document" type.
 */
import { resolveAnthropicMessagesUrl } from "@openclaw/ai/transports";
import { readResponseBodySnippet } from "../../infra/http-error-body.js";
import { postJsonRequest, readProviderJsonResponse, resolveProviderHttpRequestConfigWithOriginTrust, } from "../../media-understanding/shared.js";
import { normalizeProviderTransportWithPlugin } from "../../plugins/provider-runtime.js";
import { isRecord } from "../../utils.js";
import { normalizeSecretInput } from "../../utils/normalize-secret-input.js";
import { createProviderErrorTextRedactor } from "../provider-http-errors.js";
import { unwrapSecretSentinelsForProviderEgress } from "../provider-secret-egress.js";
import { resolveProviderTransportSsrFPolicy } from "../provider-transport-fetch.js";
const NATIVE_PDF_PROVIDER_FETCH_TIMEOUT_MS = 120000;
const NATIVE_PDF_ERROR_BODY_MAX_BYTES = 8 * 1024;
const NATIVE_PDF_ERROR_BODY_MAX_CHARS = 400;
async function postNativePdfJson(params) {
    const headers = new Headers(params.headers);
    for (const [name, value] of headers.entries()) {
        headers.set(name, unwrapSecretSentinelsForProviderEgress(value, `${params.failureLabel} header handoff`));
    }
    const redactErrorText = createProviderErrorTextRedactor({
        headers,
        request: params.request,
        defaultAuthHeader: params.defaultAuthHeader,
    });
    const { response, release } = await postJsonRequest({
        url: params.url,
        headers,
        body: params.body,
        timeoutMs: NATIVE_PDF_PROVIDER_FETCH_TIMEOUT_MS,
        ...(params.signal ? { signal: params.signal } : {}),
        fetchFn: fetch,
        allowPrivateNetwork: params.allowPrivateNetwork,
        ssrfPolicy: params.ssrfPolicy,
        dispatcherPolicy: params.dispatcherPolicy,
    });
    try {
        if (!response.ok) {
            const body = await readResponseBodySnippet(response, {
                maxBytes: NATIVE_PDF_ERROR_BODY_MAX_BYTES,
                maxChars: NATIVE_PDF_ERROR_BODY_MAX_CHARS,
                redact: redactErrorText,
            });
            throw new Error(`${params.failureLabel} (${response.status} ${redactErrorText(response.statusText)})${body ? `: ${body}` : ""}`);
        }
        const json = await readProviderJsonResponse(response, params.responseLabel);
        if (!isRecord(json)) {
            throw new Error(params.nonJsonMessage);
        }
        return json;
    }
    finally {
        await release();
    }
}
export async function anthropicAnalyzePdf(params) {
    const apiKey = normalizeSecretInput(params.apiKey);
    if (!apiKey) {
        throw new Error("Anthropic PDF: apiKey required");
    }
    const content = [];
    for (const pdf of params.pdfs) {
        content.push({
            type: "document",
            source: {
                type: "base64",
                media_type: "application/pdf",
                data: pdf.base64,
            },
        });
    }
    content.push({ type: "text", text: params.prompt });
    const { baseUrl, allowPrivateNetwork, headers, dispatcherPolicy, trustConfiguredBaseUrlOrigin } = resolveProviderHttpRequestConfigWithOriginTrust({
        baseUrl: params.baseUrl,
        defaultBaseUrl: resolveAnthropicMessagesUrl(undefined).replace(/\/messages$/u, ""),
        defaultHeaders: {
            ...params.requestConfig?.headers,
            "x-api-key": apiKey,
            "anthropic-version": "2023-06-01",
            "anthropic-beta": "pdfs-2024-09-25",
        },
        request: params.requestConfig?.request,
        provider: "anthropic",
        api: "anthropic-messages",
        capability: "other",
        transport: "http",
    });
    headers.set("Content-Type", "application/json");
    const url = resolveAnthropicMessagesUrl(baseUrl);
    const json = await postNativePdfJson({
        url,
        headers,
        body: {
            model: params.modelId,
            max_tokens: params.maxTokens ?? 4096,
            messages: [{ role: "user", content }],
        },
        allowPrivateNetwork,
        ssrfPolicy: resolveProviderTransportSsrFPolicy({
            baseUrl,
            url,
            allowPrivateNetwork,
            trustConfiguredBaseUrlOrigin,
        }),
        dispatcherPolicy,
        failureLabel: "Anthropic PDF request failed",
        responseLabel: "Anthropic PDF response",
        nonJsonMessage: "Anthropic PDF response was not JSON.",
        request: params.requestConfig?.request,
        defaultAuthHeader: "x-api-key",
        signal: params.signal,
    });
    const responseContent = json.content;
    if (!Array.isArray(responseContent)) {
        throw new Error("Anthropic PDF response missing content array.");
    }
    const text = responseContent
        .filter((block) => block.type === "text" && typeof block.text === "string")
        .map((block) => block.text)
        .join("");
    if (!text.trim()) {
        throw new Error("Anthropic PDF returned no text.");
    }
    return text.trim();
}
export async function geminiAnalyzePdf(params) {
    const apiKey = normalizeSecretInput(params.apiKey);
    if (!apiKey) {
        throw new Error("Gemini PDF: apiKey required");
    }
    const parts = [];
    for (const pdf of params.pdfs) {
        parts.push({
            inline_data: {
                mime_type: "application/pdf",
                data: pdf.base64,
            },
        });
    }
    parts.push({ text: params.prompt });
    const transport = normalizeProviderTransportWithPlugin({
        provider: "google",
        context: {
            provider: "google",
            api: "google-generative-ai",
            baseUrl: params.baseUrl,
        },
    }) ?? { baseUrl: params.baseUrl };
    const { baseUrl, allowPrivateNetwork, headers, dispatcherPolicy, trustConfiguredBaseUrlOrigin } = resolveProviderHttpRequestConfigWithOriginTrust({
        baseUrl: transport.baseUrl,
        defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
        defaultHeaders: {
            ...params.requestConfig?.headers,
            "x-goog-api-key": apiKey,
        },
        request: params.requestConfig?.request,
        provider: "google",
        api: "google-generative-ai",
        capability: "other",
        transport: "http",
    });
    headers.set("Content-Type", "application/json");
    const normalizedBaseUrl = baseUrl.replace(/\/v1beta$/i, "");
    const url = `${normalizedBaseUrl}/v1beta/models/${encodeURIComponent(params.modelId)}:generateContent`;
    const json = await postNativePdfJson({
        url,
        headers,
        body: {
            contents: [{ role: "user", parts }],
        },
        allowPrivateNetwork,
        ssrfPolicy: resolveProviderTransportSsrFPolicy({
            baseUrl,
            url,
            allowPrivateNetwork,
            trustConfiguredBaseUrlOrigin,
        }),
        dispatcherPolicy,
        failureLabel: "Gemini PDF request failed",
        responseLabel: "Gemini PDF response",
        nonJsonMessage: "Gemini PDF response was not JSON.",
        request: params.requestConfig?.request,
        defaultAuthHeader: "x-goog-api-key",
        signal: params.signal,
    });
    const candidates = json.candidates;
    if (!Array.isArray(candidates) || candidates.length === 0) {
        throw new Error("Gemini PDF returned no candidates.");
    }
    const candidate = candidates.at(0);
    if (!candidate) {
        throw new Error("Gemini PDF returned no candidates.");
    }
    const textParts = candidate.content?.parts?.filter((part) => typeof part.text === "string") ?? [];
    const text = textParts.map((part) => part.text).join("");
    if (!text.trim()) {
        throw new Error("Gemini PDF returned no text.");
    }
    return text.trim();
}
