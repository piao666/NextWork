// Applies idle and overall deadlines to fetch response-body reads.
import { toErrorObject } from "@openclaw/normalization-core/error-coercion";
import { resolveTimerTimeoutMs } from "@openclaw/normalization-core/number-coercion";
function createResponseBodyTimeoutError(message) {
    const error = new Error(message);
    error.name = "TimeoutError";
    return error;
}
async function withCancellableTimeout(params) {
    const timeoutMs = resolveTimerTimeoutMs(params.timeoutMs, 1);
    let timeoutId;
    let timedOut = false;
    return await new Promise((resolve, reject) => {
        const clear = () => {
            if (timeoutId !== undefined) {
                clearTimeout(timeoutId);
                timeoutId = undefined;
            }
        };
        timeoutId = setTimeout(() => {
            timedOut = true;
            const error = params.onTimeout({ timeoutMs });
            clear();
            void params.cancel(error).catch(() => undefined);
            reject(error);
        }, timeoutMs);
        if (typeof timeoutId === "object" && "unref" in timeoutId) {
            timeoutId.unref();
        }
        void Promise.resolve()
            .then(params.read)
            .then((value) => {
            clear();
            if (!timedOut) {
                resolve(value);
            }
        }, (error) => {
            clear();
            if (!timedOut) {
                reject(toErrorObject(error, "Non-Error rejection"));
            }
        });
    });
}
/** Reads one chunk, rejecting and cancelling the reader after an idle timeout. */
export async function readChunkWithIdleTimeout(reader, chunkTimeoutMs, onIdleTimeout) {
    return await withCancellableTimeout({
        timeoutMs: chunkTimeoutMs,
        onTimeout: ({ timeoutMs }) => onIdleTimeout?.({ chunkTimeoutMs: timeoutMs }) ??
            createResponseBodyTimeoutError(`Media download stalled: no data received for ${timeoutMs}ms`),
        // Cancellation releases fetch sockets and buffers instead of letting the
        // pending read continue after the caller has failed.
        cancel: async (error) => await reader.cancel(error),
        read: async () => await reader.read(),
    });
}
export async function withResponseBodyTimeout(params) {
    if (params.timeoutMs === undefined) {
        return await params.read();
    }
    return await withCancellableTimeout({
        timeoutMs: params.timeoutMs,
        onTimeout: ({ timeoutMs }) => params.onTimeout?.({ timeoutMs }) ??
            createResponseBodyTimeoutError(`Response body timed out after ${timeoutMs}ms`),
        // Fetch resolves at headers. Body cancellation owns socket cleanup when
        // the separate whole-body deadline wins.
        cancel: params.cancel,
        read: params.read,
    });
}
