import { GATEWAY_CLIENT_MODES, GATEWAY_CLIENT_NAMES } from "../utils/message-channel.js";
import { getGatewayNativeApprovalRuntime } from "./approval-gateway-runtime-context.js";
import { resolveChannelNativeApprovalDeliveryPlan, } from "./approval-native-delivery.js";
import { createApprovalNativeRouteReporter } from "./approval-native-route-coordinator.js";
import { classifyApprovalRequestChannelRoute } from "./approval-request-account-binding.js";
import { createExecApprovalChannelRuntime, } from "./exec-approval-channel-runtime.js";
/** Delivers an approval request to the adapter-planned native targets and returns pending entries. */
export async function deliverApprovalRequestViaChannelNativePlan(params) {
    const deliveryPlan = await resolveChannelNativeApprovalDeliveryPlan({
        cfg: params.cfg,
        accountId: params.accountId,
        approvalKind: params.approvalKind,
        request: params.request,
        adapter: params.adapter,
    });
    const deliveredKeys = new Set();
    const pendingEntries = [];
    const deliveredTargets = [];
    for (const plannedTarget of deliveryPlan.targets) {
        try {
            const preparedTarget = await params.prepareTarget({
                plannedTarget,
                request: params.request,
            });
            if (!preparedTarget) {
                continue;
            }
            // Dedupe after preparation because different surfaces can converge on the same message target.
            if (deliveredKeys.has(preparedTarget.dedupeKey)) {
                params.onDuplicateSkipped?.({
                    plannedTarget,
                    preparedTarget,
                    request: params.request,
                });
                continue;
            }
            const entry = await params.deliverTarget({
                plannedTarget,
                preparedTarget: preparedTarget.target,
                request: params.request,
            });
            if (!entry) {
                continue;
            }
            deliveredKeys.add(preparedTarget.dedupeKey);
            pendingEntries.push(entry);
            deliveredTargets.push(plannedTarget);
            params.onDelivered?.({
                plannedTarget,
                preparedTarget,
                request: params.request,
                entry,
            });
        }
        catch (error) {
            params.onDeliveryError?.({
                error,
                plannedTarget,
                request: params.request,
            });
        }
    }
    return {
        entries: pendingEntries,
        deliveryPlan,
        deliveredTargets,
    };
}
/** Creates the shared gateway approval runtime backed by channel-native delivery hooks. */
export function createChannelNativeApprovalRuntime(adapter) {
    const nowMs = adapter.nowMs ?? Date.now;
    const handledEventKinds = new Set(adapter.eventKinds ?? ["exec"]);
    const gatewayRuntime = getGatewayNativeApprovalRuntime();
    const createRouteReporter = gatewayRuntime?.routeCoordinator.createReporter ?? createApprovalNativeRouteReporter;
    const routeReporter = createRouteReporter({
        handledKinds: handledEventKinds,
        channel: adapter.channel,
        channelLabel: adapter.channelLabel,
        accountId: adapter.accountId,
        // SAFETY: the route coordinator receives only normalized requests from this runtime.
        shouldHandle: (request) => adapter.shouldHandle(request),
        classifyRoute: (request) => classifyApprovalRequestChannelRoute({
            cfg: adapter.cfg,
            request,
            channel: adapter.channel ?? "",
        }),
        requestGateway: async (method, params) => {
            if (gatewayRuntime) {
                if (method !== "send") {
                    throw new Error(`native approval route cannot dispatch ${method}`);
                }
                return await gatewayRuntime.requestRoute(method, params);
            }
            const { callGatewayLeastPrivilege } = await import("../gateway/call.js");
            return await callGatewayLeastPrivilege({
                config: adapter.cfg,
                ...(adapter.gatewayUrl ? { url: adapter.gatewayUrl } : {}),
                method,
                params,
                clientName: GATEWAY_CLIENT_NAMES.GATEWAY_CLIENT,
                mode: GATEWAY_CLIENT_MODES.BACKEND,
            });
        },
    });
    const runtime = createExecApprovalChannelRuntime({
        label: adapter.label,
        clientDisplayName: adapter.clientDisplayName,
        cfg: adapter.cfg,
        gatewayUrl: adapter.gatewayUrl,
        eventKinds: adapter.eventKinds,
        isConfigured: adapter.isConfigured,
        shouldHandle: (request) => {
            const approvalKind = adapter.resolveApprovalKind?.(request) ?? request.approvalKind;
            const selection = routeReporter.selectRequest({
                approvalKind,
                request,
            });
            if (selection.kind === "selected") {
                return true;
            }
            if (selection.kind === "selector-error") {
                void routeReporter.reportSkipped({
                    approvalKind,
                    request,
                    reason: "ineligible",
                });
                throw selection.error;
            }
            void routeReporter.reportSkipped({
                approvalKind,
                request,
                reason: selection.kind,
            });
            return false;
        },
        finalizeResolved: async (params) => {
            try {
                await adapter.finalizeResolved(params);
            }
            finally {
                routeReporter.completeRequest(params.request.id);
            }
        },
        finalizeExpired: adapter.finalizeExpired
            ? async (params) => {
                try {
                    await adapter.finalizeExpired?.(params);
                }
                finally {
                    routeReporter.completeRequest(params.request.id);
                }
            }
            : undefined,
        onStopped: adapter.onStopped,
        beforeGatewayClientStart: () => {
            routeReporter.start();
        },
        nowMs,
        deliverRequested: async (request) => {
            const approvalKind = adapter.resolveApprovalKind?.(request) ?? request.approvalKind;
            let deliveryPlan = {
                targets: [],
                originTarget: null,
                notifyOriginWhenDmOnly: false,
            };
            let deliveredTargets = [];
            try {
                const pendingContent = await adapter.buildPendingContent({
                    request,
                    approvalKind,
                    nowMs: nowMs(),
                });
                const deliveryResult = await deliverApprovalRequestViaChannelNativePlan({
                    cfg: adapter.cfg,
                    accountId: adapter.accountId,
                    approvalKind,
                    request,
                    adapter: adapter.nativeAdapter,
                    prepareTarget: async ({ plannedTarget, request: requestCandidate }) => await adapter.prepareTarget({
                        plannedTarget,
                        request: requestCandidate,
                        approvalKind,
                        pendingContent,
                    }),
                    deliverTarget: async ({ plannedTarget, preparedTarget, request: requestEntry }) => await adapter.deliverTarget({
                        plannedTarget,
                        preparedTarget,
                        request: requestEntry,
                        approvalKind,
                        pendingContent,
                    }),
                    onDeliveryError: adapter.onDeliveryError
                        ? ({ error, plannedTarget, request: requestResult }) => {
                            adapter.onDeliveryError?.({
                                error,
                                plannedTarget,
                                request: requestResult,
                                approvalKind,
                                pendingContent,
                            });
                        }
                        : undefined,
                    onDuplicateSkipped: adapter.onDuplicateSkipped
                        ? ({ plannedTarget, preparedTarget, request: requestValue }) => {
                            adapter.onDuplicateSkipped?.({
                                plannedTarget,
                                preparedTarget,
                                request: requestValue,
                                approvalKind,
                                pendingContent,
                            });
                        }
                        : undefined,
                    onDelivered: adapter.onDelivered
                        ? ({ plannedTarget, preparedTarget, request: requestLocal, entry }) => {
                            adapter.onDelivered?.({
                                plannedTarget,
                                preparedTarget,
                                request: requestLocal,
                                approvalKind,
                                pendingContent,
                                entry,
                            });
                        }
                        : undefined,
                });
                deliveryPlan = deliveryResult.deliveryPlan;
                deliveredTargets = deliveryResult.deliveredTargets;
                return deliveryResult.entries;
            }
            finally {
                await routeReporter.reportDelivery({
                    approvalKind,
                    request,
                    deliveryPlan,
                    deliveredTargets,
                });
            }
        },
    });
    return {
        ...runtime,
        async start() {
            try {
                await runtime.start();
            }
            catch (error) {
                await routeReporter.stop();
                throw error;
            }
        },
        async stop() {
            await runtime.stop();
            await routeReporter.stop();
        },
    };
}
