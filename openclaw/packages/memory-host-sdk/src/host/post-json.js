// Memory Host SDK module implements post json behavior.
import { formatErrorMessage } from "./error-utils.js";
import { withRemoteHttpResponse } from "./remote-http.js";
import { readMemoryHostResponseTextSnippet, readResponseJsonWithLimit, } from "./response-snippet.js";
// Shared JSON POST helper for guarded remote memory provider calls.
/** POST JSON, parse bounded response JSON, and attach status metadata when requested. */
export async function postJson(params) {
    return await withRemoteHttpResponse({
        url: params.url,
        ssrfPolicy: params.ssrfPolicy,
        fetchImpl: params.fetchImpl,
        signal: params.signal,
        init: {
            method: "POST",
            headers: params.headers,
            body: JSON.stringify(params.body),
        },
        onResponse: async (res) => {
            if (!res.ok) {
                const text = await readMemoryHostResponseTextSnippet(res, { signal: params.signal });
                const err = new Error(`${params.errorPrefix}: ${res.status} ${formatErrorMessage(text)}`);
                if (params.attachStatus) {
                    err.status = res.status;
                }
                throw err;
            }
            const payload = await readResponseJsonWithLimit(res, {
                errorPrefix: params.errorPrefix,
                maxBytes: params.maxResponseBytes,
                signal: params.signal,
            });
            return await params.parse(payload);
        },
    });
}
