import { randomUUID } from "node:crypto";
import { retainGatewayResponsePayload } from "../../packages/gateway-client/src/protocol-request.js";
import { GatewayClientRequestError } from "../../packages/gateway-client/src/request-error.js";
import { createAbortError } from "../infra/abort-signal.js";
import { resolveSafeTimeoutDelayMs } from "../utils/timer-delay.js";
export function unwrapGatewayMethodDispatchResponse(method, response) {
    if (!response.ok) {
        const requestError = new GatewayClientRequestError({
            code: response.error?.code,
            message: response.error?.message ?? `Gateway method "${method}" failed.`,
            details: response.error?.details,
            retryable: response.error?.retryable,
            retryAfterMs: response.error?.retryAfterMs,
        });
        retainGatewayResponsePayload(requestError, response.payload);
        const cause = response.error?.cause;
        if (cause !== undefined) {
            Object.defineProperty(requestError, "cause", { value: cause });
        }
        throw requestError;
    }
    return response.payload;
}
function resolveDispatchDeadlineMs(timeoutMs) {
    if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs)) {
        return undefined;
    }
    return Date.now() + resolveSafeTimeoutDelayMs(timeoutMs);
}
function resolveRemainingDispatchTimeoutMs(deadlineMs) {
    return deadlineMs === undefined
        ? undefined
        : resolveSafeTimeoutDelayMs(deadlineMs - Date.now(), { minMs: 0 });
}
function resolveDispatchAbortError(method, signal) {
    return signal.reason instanceof Error
        ? signal.reason
        : createAbortError(`gateway request aborted for ${method}`, { cause: signal.reason });
}
/** Reject before a cancelled in-process request can invoke method work. */
export function throwIfGatewayDispatchAborted(method, signal) {
    if (signal?.aborted) {
        throw resolveDispatchAbortError(method, signal);
    }
}
async function waitForDispatch(method, promise, deadlineMs, signal, onSignalAbort) {
    let timeout;
    let onAbort;
    try {
        if (signal?.aborted) {
            throw resolveDispatchAbortError(method, signal);
        }
        const remainingTimeoutMs = resolveRemainingDispatchTimeoutMs(deadlineMs);
        if (remainingTimeoutMs === undefined && !signal) {
            return await promise;
        }
        const cancellation = new Promise((_resolve, reject) => {
            if (remainingTimeoutMs !== undefined) {
                timeout = setTimeout(() => {
                    reject(new Error(`gateway request timeout for ${method}`));
                }, remainingTimeoutMs);
            }
            if (signal) {
                onAbort = () => reject(resolveDispatchAbortError(method, signal));
                signal.addEventListener("abort", onAbort, { once: true });
                if (signal.aborted) {
                    onAbort();
                }
            }
        });
        return await Promise.race([promise, cancellation]);
    }
    catch (error) {
        if (signal?.aborted && onSignalAbort) {
            await Promise.resolve()
                .then(onSignalAbort)
                .catch(() => { });
        }
        throw error;
    }
    finally {
        if (timeout) {
            clearTimeout(timeout);
        }
        if (signal && onAbort) {
            signal.removeEventListener("abort", onAbort);
        }
    }
}
/** Applies the same non-cancelling deadline used by in-process Gateway dispatch. */
export async function waitForGatewayDispatch(method, promise, timeoutMs, signal, onSignalAbort) {
    return await waitForDispatch(method, promise, resolveDispatchDeadlineMs(timeoutMs), signal, onSignalAbort);
}
/** Dispatches one request through the ordinary Gateway router without opening a transport. */
export async function dispatchGatewayRequestInProcessRaw(method, params, options) {
    throwIfGatewayDispatchAborted(method, options.signal);
    let firstResponse;
    let finalResponse;
    let resolveFirstResponse;
    let rejectFirstResponse;
    let resolveFinalResponse;
    let rejectFinalResponse;
    let postFirstResponseError;
    const firstResponsePromise = new Promise((resolve, reject) => {
        resolveFirstResponse = resolve;
        rejectFirstResponse = reject;
    });
    const deadlineMs = resolveDispatchDeadlineMs(options.timeoutMs);
    const { handleGatewayRequest } = await import("./server-methods.js");
    void handleGatewayRequest({
        req: {
            type: "req",
            id: `${options.requestIdPrefix ?? "in-process"}-${randomUUID()}`,
            method,
            params,
        },
        client: options.client,
        isWebchatConnect: options.isWebchatConnect ?? (() => false),
        respond: (ok, payload, error, meta) => {
            const response = { ok, payload, error, ...(meta ? { meta } : {}) };
            if (!firstResponse) {
                firstResponse = response;
                resolveFirstResponse?.(response);
                return;
            }
            if (!finalResponse) {
                finalResponse = response;
                resolveFinalResponse?.(response);
            }
        },
        context: options.context,
        methodRegistry: options.methodRegistry,
        sessionMutationCommitGuard: options.sessionMutationCommitGuard,
        ...(options.signal ? { signal: options.signal } : {}),
    })
        .then(() => {
        if (!firstResponse) {
            rejectFirstResponse?.(new Error(`Gateway method "${method}" completed without a response.`));
        }
    })
        .catch((err) => {
        const error = err instanceof Error ? err : new Error(String(err));
        if (!firstResponse) {
            rejectFirstResponse?.(error);
            return;
        }
        postFirstResponseError = error;
        rejectFinalResponse?.(error);
    });
    firstResponse = await waitForDispatch(method, firstResponsePromise, deadlineMs, options.signal, options.onSignalAbort);
    const firstPayload = firstResponse.payload;
    if (!firstResponse.ok || options.expectFinal !== true || firstPayload?.status !== "accepted") {
        return firstResponse;
    }
    options.onAccepted?.(firstResponse.payload);
    if (postFirstResponseError) {
        throw postFirstResponseError;
    }
    return (finalResponse ??
        (await waitForDispatch(method, new Promise((resolve, reject) => {
            resolveFinalResponse = resolve;
            rejectFinalResponse = reject;
            if (postFirstResponseError) {
                reject(postFirstResponseError);
                return;
            }
            if (finalResponse) {
                resolve(finalResponse);
            }
        }), deadlineMs, options.signal, options.onSignalAbort)));
}
export async function dispatchGatewayRequestInProcess(method, params, options) {
    return unwrapGatewayMethodDispatchResponse(method, await dispatchGatewayRequestInProcessRaw(method, params, options));
}
