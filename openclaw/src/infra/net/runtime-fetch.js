import { normalizeHeadersInitForFetch } from "../fetch-headers.js";
import { isFormDataLike } from "./form-data.js";
import { loadUndiciRuntimeDeps } from "./undici-runtime.js";
function normalizeRuntimeFormData(body, RuntimeFormData) {
    // Node global FormData and undici runtime FormData can differ; rebuild into
    // the runtime constructor so multipart uploads stream correctly.
    if (!isFormDataLike(body) || typeof RuntimeFormData !== "function") {
        return body;
    }
    if (body instanceof RuntimeFormData) {
        return body;
    }
    // Node's global FormData and undici's runtime FormData can be different
    // constructors. Rebuild entries so runtime fetch can stream multipart bodies.
    const next = new RuntimeFormData();
    for (const [key, value] of body.entries()) {
        const namedValue = value;
        // File.name is the standard filename property; skip empty/whitespace-only values
        const fileName = typeof namedValue.name === "string" && namedValue.name.trim() ? namedValue.name : undefined;
        if (fileName) {
            next.append(key, value, fileName);
        }
        else {
            next.append(key, value);
        }
    }
    // undici.FormData is structurally compatible with BodyInit but lives in a separate
    // type namespace; the cast avoids a cross-implementation assignability error.
    return next;
}
function normalizeRuntimeRequestInit(init, RuntimeFormData) {
    if (!init) {
        return init;
    }
    const normalizedHeaders = normalizeHeadersInitForFetch(init.headers);
    const initWithNormalizedHeaders = normalizedHeaders === init.headers ? init : { ...init, headers: normalizedHeaders };
    if (!init.body) {
        return initWithNormalizedHeaders;
    }
    const body = normalizeRuntimeFormData(init.body, RuntimeFormData);
    if (body === init.body) {
        return initWithNormalizedHeaders;
    }
    // The rebuilt FormData will choose its own boundary and length; stale caller
    // values make undici send an invalid multipart request.
    const headers = new Headers(normalizedHeaders);
    headers.delete("content-length");
    headers.delete("content-type");
    return {
        ...initWithNormalizedHeaders,
        headers,
        body,
    };
}
/** Returns true for Vitest-style mocked fetch functions that should stay injectable. */
export function isMockedFetch(fetchImpl) {
    if (typeof fetchImpl !== "function") {
        return false;
    }
    return typeof fetchImpl.mock === "object";
}
/** Uses the undici runtime fetch so callers can pass dispatcher-aware options. */
export async function fetchWithRuntimeDispatcher(input, init) {
    return await fetchWithPreparedRuntimeDispatcher(loadUndiciRuntimeDeps(), input, init);
}
/** Uses one prepared Undici snapshot so reusable fetch wrappers stay stable. */
export function fetchWithPreparedRuntimeDispatcher(runtimeDeps, input, init) {
    const runtimeFetch = runtimeDeps.fetch;
    return runtimeFetch(input, normalizeRuntimeRequestInit(init, runtimeDeps.FormData));
}
/**
 * Uses test-injected global fetch when present, otherwise preserves dispatcher
 * support by routing through the undici runtime fetch.
 */
export async function fetchWithRuntimeDispatcherOrMockedGlobal(input, init) {
    if (isMockedFetch(globalThis.fetch)) {
        return await globalThis.fetch(input, init);
    }
    return await fetchWithRuntimeDispatcher(input, init);
}
