// Memory Host SDK module implements batch http behavior.
import { retryAsync } from "@openclaw/retry";
import { postJson } from "./post-json.js";
// JSON POST helper for batch APIs with provider-style transient retry.
/** POST JSON and retry provider 429/5xx failures with bounded backoff. */
export async function postJsonWithRetry(params) {
    const retry = params.retryImpl ?? retryAsync;
    return await retry(async () => {
        return await postJson({
            url: params.url,
            headers: params.headers,
            ssrfPolicy: params.ssrfPolicy,
            fetchImpl: params.fetchImpl,
            body: params.body,
            errorPrefix: params.errorPrefix,
            attachStatus: true,
            parse: async (payload) => payload,
        });
    }, {
        attempts: 3,
        minDelayMs: 300,
        maxDelayMs: 2000,
        jitter: 0.2,
        shouldRetry: (err) => {
            const status = err.status;
            return status === 429 || (typeof status === "number" && status >= 500);
        },
    });
}
