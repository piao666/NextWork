// Runs the gateway-backed runtime that delivers native approval events.
import { readConnectErrorDetailCode } from "../../packages/gateway-protocol/src/connect-error-details.js";
import { startGatewayClientWhenEventLoopReady } from "../gateway/client-start-readiness.js";
import { isApprovalMethod } from "../gateway/method-scopes.js";
import { createOperatorApprovalsGatewayClient } from "../gateway/operator-approvals-client.js";
import { createSubsystemLogger } from "../logging/subsystem.js";
import { createDeferredCore } from "../shared/deferred.js";
import { createPendingApprovalRegistry } from "../shared/pending-approval-registry.js";
import { getGatewayNativeApprovalRuntime } from "./approval-gateway-runtime-context.js";
import { isGatewayNativeApprovalMethod, } from "./approval-gateway-runtime-methods.js";
import { normalizeApprovalRequest, } from "./approval-types.js";
import { formatErrorMessage } from "./errors.js";
/** Error raised when the gateway pauses approval reconnects after a terminal startup failure. */
export class ExecApprovalChannelRuntimeTerminalStartError extends Error {
    detailCode;
    constructor(info, cause) {
        super(`native approval gateway client paused reconnect after startup auth failure` +
            ` (${info.detailCode ?? "unknown"}): gateway closed (${info.code}): ${info.reason}`, cause === undefined ? undefined : { cause });
        this.name = "ExecApprovalChannelRuntimeTerminalStartError";
        this.detailCode = info.detailCode;
    }
}
/** Narrows terminal approval runtime startup failures for bootstrap retry policy. */
export function isExecApprovalChannelRuntimeTerminalStartError(error) {
    return error instanceof ExecApprovalChannelRuntimeTerminalStartError;
}
function resolveApprovalReplayMethods(eventKinds) {
    const methods = [];
    if (eventKinds.has("exec")) {
        methods.push("exec.approval.list");
    }
    if (eventKinds.has("plugin")) {
        methods.push("plugin.approval.list");
    }
    return methods;
}
function readGatewayConnectErrorDetailCode(error) {
    if (!error || typeof error !== "object") {
        return null;
    }
    return readConnectErrorDetailCode(error.details);
}
/** Creates the gateway-backed approval runtime that tracks pending requests and finalization. */
export function createExecApprovalChannelRuntime(adapter) {
    const log = createSubsystemLogger(adapter.label);
    const nowMs = adapter.nowMs ?? Date.now;
    const eventKinds = new Set(adapter.eventKinds ?? ["exec"]);
    const configuredGatewayRuntime = getGatewayNativeApprovalRuntime();
    const pending = createPendingApprovalRegistry();
    let gatewayClient = null;
    let gatewayRuntime;
    let unsubscribeGatewayRuntime = null;
    let started = false;
    let shouldRun = false;
    let startPromise = null;
    let replayPromise = null;
    const shouldKeepRunning = () => shouldRun;
    const spawn = (label, promise) => {
        void promise.catch((err) => {
            const message = formatErrorMessage(err);
            log.error(`${label}: ${message}`);
        });
    };
    const stopClientIfInactive = (client) => {
        if (shouldKeepRunning()) {
            return false;
        }
        gatewayClient = null;
        client.stop();
        return true;
    };
    const finalizeExpiredEntry = async (entry) => {
        log.debug(`expired ${entry.id}`);
        await adapter.finalizeExpired?.(entry.value);
    };
    const handleExpired = async (approvalId) => {
        const entry = pending.remove(approvalId);
        if (!entry) {
            return;
        }
        await finalizeExpiredEntry(entry);
    };
    const handleRequested = async (requestInput, opts) => {
        if (opts?.ignoreIfInactive && !shouldKeepRunning()) {
            return;
        }
        const request = normalizeApprovalRequest(requestInput);
        if (pending.has(request.id)) {
            log.debug(`ignored duplicate request ${request.id}`);
            return;
        }
        if (opts?.alreadyAccepted !== true && !adapter.shouldHandle(request)) {
            return;
        }
        log.debug(`received request ${request.id}`);
        const entry = pending.begin(request.id, { request, entries: [] });
        let entries;
        try {
            entries = await adapter.deliverRequested(request);
        }
        catch (err) {
            pending.remove(request.id, entry);
            throw err;
        }
        if (!pending.isCurrent(entry)) {
            return;
        }
        if (!entries.length) {
            pending.remove(request.id, entry);
            return;
        }
        await pending.completeDelivery(entry, { request, entries });
        if (!pending.isCurrent(entry)) {
            return;
        }
        const timeoutMs = Math.max(0, request.expiresAtMs - nowMs());
        pending.scheduleExpiry(entry, timeoutMs, (expired) => {
            spawn("error handling approval expiration", finalizeExpiredEntry(expired));
        });
    };
    const handleResolved = async (resolved) => {
        const settled = pending.settle(resolved.id, async (entry) => {
            log.debug(`resolved ${resolved.id} with ${resolved.decision}`);
            await adapter.finalizeResolved({
                request: entry.value.request,
                resolved,
                entries: entry.value.entries,
            });
        });
        if (settled.status === "taken") {
            await settled.terminal(settled.entry);
        }
    };
    const handleGatewayEvent = (evt) => {
        if (evt.event === "exec.approval.requested" && eventKinds.has("exec")) {
            spawn("error handling approval request", handleRequested(evt.payload, { ignoreIfInactive: true }));
            return;
        }
        if (evt.event === "plugin.approval.requested" && eventKinds.has("plugin")) {
            spawn("error handling approval request", handleRequested(evt.payload, { ignoreIfInactive: true }));
            return;
        }
        if (evt.event === "exec.approval.resolved" && eventKinds.has("exec")) {
            spawn("error handling approval resolved", handleResolved(evt.payload));
            return;
        }
        if (evt.event === "plugin.approval.resolved" && eventKinds.has("plugin")) {
            spawn("error handling approval resolved", handleResolved(evt.payload));
        }
    };
    const replayPendingApprovals = async (client, externalClient) => {
        try {
            for (const method of resolveApprovalReplayMethods(eventKinds)) {
                if (externalClient && stopClientIfInactive(externalClient)) {
                    return;
                }
                const pendingRequests = await client.request(method, {});
                if (externalClient && stopClientIfInactive(externalClient)) {
                    return;
                }
                for (const request of pendingRequests) {
                    if (externalClient && stopClientIfInactive(externalClient)) {
                        return;
                    }
                    await handleRequested(request, { ignoreIfInactive: true });
                }
            }
        }
        catch (error) {
            if (!shouldKeepRunning()) {
                return;
            }
            throw error;
        }
    };
    const startPendingApprovalReplay = (client, externalClient) => {
        const promise = replayPendingApprovals(client, externalClient)
            .catch((err) => {
            const message = formatErrorMessage(err);
            log.error(`error replaying pending approvals: ${message}`);
        })
            .finally(() => {
            if (replayPromise === promise) {
                replayPromise = null;
            }
        });
        replayPromise = promise;
    };
    const waitForPendingApprovalReplay = async () => {
        const replay = replayPromise;
        if (!replay) {
            return;
        }
        await replay.catch(() => { });
    };
    return {
        async start() {
            if (started) {
                return;
            }
            if (startPromise) {
                await startPromise;
                return;
            }
            shouldRun = true;
            startPromise = (async () => {
                if (!adapter.isConfigured()) {
                    log.debug("disabled");
                    return;
                }
                if (configuredGatewayRuntime) {
                    await adapter.beforeGatewayClientStart?.();
                    gatewayRuntime = configuredGatewayRuntime;
                    // Subscribe before replay so a request created during the list calls is not lost.
                    unsubscribeGatewayRuntime = gatewayRuntime.subscribe({
                        eventKinds,
                        // SAFETY: Gateway-owned subscribers publish the canonical normalized request union.
                        shouldHandle: (request) => shouldKeepRunning() &&
                            adapter.shouldHandle(request),
                        onRequested: (request) => {
                            spawn("error handling approval request", handleRequested(request, {
                                ignoreIfInactive: true,
                                alreadyAccepted: true,
                            }));
                        },
                        onResolved: (resolved) => {
                            spawn("error handling approval resolved", handleResolved(resolved));
                        },
                    });
                    if (!shouldRun) {
                        unsubscribeGatewayRuntime();
                        unsubscribeGatewayRuntime = null;
                        gatewayRuntime = undefined;
                        return;
                    }
                    started = true;
                    startPendingApprovalReplay({ request: gatewayRuntime.request });
                    return;
                }
                const ready = createDeferredCore();
                let lastConnectError = null;
                const client = await createOperatorApprovalsGatewayClient({
                    config: adapter.cfg,
                    gatewayUrl: adapter.gatewayUrl,
                    clientDisplayName: adapter.clientDisplayName,
                    onEvent: handleGatewayEvent,
                    onHelloOk: () => {
                        log.debug("connected to gateway");
                        ready.resolve();
                    },
                    onConnectError: (err) => {
                        log.error(`connect error: ${err.message}`);
                        lastConnectError = err;
                        if (readGatewayConnectErrorDetailCode(err)) {
                            return;
                        }
                        ready.reject(err);
                    },
                    onReconnectPaused: (info) => {
                        ready.reject(new ExecApprovalChannelRuntimeTerminalStartError(info, lastConnectError));
                    },
                    onClose: (code, reason) => {
                        log.debug(`gateway closed: ${code} ${reason}`);
                        ready.reject(lastConnectError ?? new Error(`gateway closed: ${code} ${reason}`));
                    },
                });
                if (!shouldRun) {
                    client.stop();
                    return;
                }
                await adapter.beforeGatewayClientStart?.();
                gatewayClient = client;
                try {
                    const readiness = await startGatewayClientWhenEventLoopReady(client, {
                        clientOptions: {},
                    });
                    if (!readiness.ready) {
                        throw new Error(readiness.aborted
                            ? "gateway approval runtime start aborted before readiness"
                            : "gateway readiness unavailable before exec approval runtime start");
                    }
                    await ready.promise;
                    if (stopClientIfInactive(client)) {
                        return;
                    }
                    started = true;
                    startPendingApprovalReplay(client, client);
                }
                catch (error) {
                    gatewayClient = null;
                    started = false;
                    client.stop();
                    throw error;
                }
            })().finally(() => {
                startPromise = null;
            });
            await startPromise;
        },
        async stop() {
            shouldRun = false;
            if (startPromise) {
                await startPromise.catch(() => { });
            }
            const wasActive = started || gatewayClient !== null || replayPromise !== null;
            started = false;
            unsubscribeGatewayRuntime?.();
            unsubscribeGatewayRuntime = null;
            gatewayRuntime = undefined;
            gatewayClient?.stop();
            gatewayClient = null;
            await waitForPendingApprovalReplay();
            if (!wasActive) {
                await adapter.onStopped?.();
                return;
            }
            pending.clear();
            await adapter.onStopped?.();
            log.debug("stopped");
        },
        handleRequested,
        handleResolved,
        handleExpired,
        async request(method, params) {
            if (!isApprovalMethod(method)) {
                throw new Error(`${adapter.label}: operator approvals runtime cannot dispatch ${method}; use a write-capable gateway client`);
            }
            if (gatewayRuntime) {
                if (!isGatewayNativeApprovalMethod(method)) {
                    throw new Error(`${adapter.label}: Gateway-owned approval runtime cannot dispatch ${method}`);
                }
                return await gatewayRuntime.request(method, params, {
                    clientDisplayName: adapter.clientDisplayName,
                });
            }
            if (!gatewayClient) {
                throw new Error(`${adapter.label}: gateway client not connected`);
            }
            return (await gatewayClient.request(method, params));
        },
    };
}
