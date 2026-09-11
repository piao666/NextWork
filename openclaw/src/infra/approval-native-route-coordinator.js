// Coordinates native approval delivery routing and notices.
import { normalizeLowercaseStringOrEmpty, normalizeOptionalString, } from "@openclaw/normalization-core/string-coerce";
import { describeApprovalDeliveryDestination, resolveAmbiguousApprovalRouteNoticeText, resolveApprovalDeliveryFailedNoticeText, resolveApprovalRoutedElsewhereNoticeText, } from "./approval-native-route-notice.js";
import { buildChannelApprovalNativeTargetKey } from "./approval-native-target-key.js";
function createApprovalNativeRouteCoordinatorState() {
    return {
        activeRuntimes: new Map(),
        pendingNotices: new Map(),
        selections: new Map(),
        runtimeSeq: 0,
        closed: false,
    };
}
function clearApprovalRouteSelection(state, approvalId) {
    const selection = state.selections.get(approvalId);
    if (!selection) {
        return;
    }
    state.selections.delete(approvalId);
    clearTimeout(selection.cleanupTimeout);
}
function routeGroupKey(runtime) {
    return normalizeChannel(runtime.channel) || runtime.runtimeId;
}
function createApprovalRouteSelection(state, params) {
    const runtimes = Array.from(state.activeRuntimes.values()).filter((runtime) => runtime.handledKinds.has(params.approvalKind));
    const verdicts = new Map();
    const groups = new Map();
    for (const runtime of runtimes) {
        const key = routeGroupKey(runtime);
        groups.set(key, [...(groups.get(key) ?? []), runtime]);
    }
    const selectedRuntimeIds = new Set();
    for (const group of groups.values()) {
        const candidates = [];
        for (const runtime of group) {
            try {
                if (runtime.shouldHandle(params.request)) {
                    candidates.push(runtime);
                }
            }
            catch (error) {
                verdicts.set(runtime.runtimeId, { kind: "selector-error", error });
            }
        }
        let routeClass;
        try {
            routeClass = group[0]?.classifyRoute(params.request) ?? "unbound";
        }
        catch (error) {
            for (const runtime of group) {
                verdicts.set(runtime.runtimeId, { kind: "selector-error", error });
            }
            continue;
        }
        if (routeClass === "bound-or-explicit") {
            if (candidates.length === 0) {
                for (const runtime of group) {
                    if (!verdicts.has(runtime.runtimeId)) {
                        verdicts.set(runtime.runtimeId, { kind: "owner-unavailable" });
                    }
                }
                continue;
            }
            for (const runtime of candidates) {
                selectedRuntimeIds.add(runtime.runtimeId);
            }
        }
        else if (routeClass === "unbound" && candidates.length === 1) {
            const [candidate] = candidates;
            if (candidate) {
                selectedRuntimeIds.add(candidate.runtimeId);
            }
        }
        else if (routeClass === "unbound" && candidates.length > 1) {
            for (const runtime of candidates) {
                verdicts.set(runtime.runtimeId, { kind: "ambiguous-owner" });
            }
        }
    }
    for (const runtime of runtimes) {
        if (selectedRuntimeIds.has(runtime.runtimeId)) {
            verdicts.set(runtime.runtimeId, { kind: "selected" });
        }
        else if (!verdicts.has(runtime.runtimeId)) {
            verdicts.set(runtime.runtimeId, { kind: "ineligible" });
        }
    }
    const timeoutMs = Math.min(Math.max(0, params.request.expiresAtMs - Date.now()), 0x7fffffff);
    const cleanupTimeout = setTimeout(() => {
        clearApprovalRouteSelection(state, params.request.id);
    }, timeoutMs);
    cleanupTimeout.unref?.();
    const selection = {
        verdicts,
        cleanupTimeout,
    };
    state.selections.set(params.request.id, selection);
    return selection;
}
function resolveApprovalRouteSelection(state, params) {
    return state.selections.get(params.request.id) ?? createApprovalRouteSelection(state, params);
}
const defaultCoordinatorState = createApprovalNativeRouteCoordinatorState();
const MAX_APPROVAL_ROUTE_NOTICE_TTL_MS = 5 * 60000;
function normalizeChannel(value) {
    return normalizeLowercaseStringOrEmpty(value);
}
function clearPendingApprovalRouteNotice(state, approvalId) {
    const entry = state.pendingNotices.get(approvalId);
    if (!entry) {
        return;
    }
    state.pendingNotices.delete(approvalId);
    clearTimeout(entry.cleanupTimeout);
}
function createPendingApprovalRouteNotice(state, params) {
    const timeoutMs = Math.min(Math.max(0, params.request.expiresAtMs - Date.now()), MAX_APPROVAL_ROUTE_NOTICE_TTL_MS);
    const cleanupTimeout = setTimeout(() => {
        void maybeFinalizeApprovalRouteNotice(state, params.request.id, { force: true });
    }, timeoutMs);
    cleanupTimeout.unref?.();
    return {
        request: params.request,
        approvalKind: params.approvalKind,
        reports: new Map(),
        cleanupTimeout,
    };
}
function resolveRouteNoticeTargetFromRequest(request) {
    const channel = request.request.turnSourceChannel?.trim();
    const to = request.request.turnSourceTo?.trim();
    if (!channel || !to) {
        return null;
    }
    return {
        channel,
        to,
        accountId: request.request.turnSourceAccountId ?? undefined,
        threadId: request.request.turnSourceThreadId ?? undefined,
    };
}
function resolveFallbackRouteNoticeTarget(report) {
    const channel = report.channel?.trim();
    const to = report.deliveryPlan.originTarget?.to?.trim();
    if (!channel || !to) {
        return null;
    }
    return {
        channel,
        to,
        accountId: report.accountId ?? undefined,
        threadId: report.deliveryPlan.originTarget?.threadId ?? undefined,
    };
}
function didReportDeliverToOrigin(report, originAccountId) {
    const originTarget = report.deliveryPlan.originTarget;
    if (!originTarget) {
        return false;
    }
    const reportAccountId = normalizeOptionalString(report.accountId);
    if (originAccountId !== undefined &&
        reportAccountId !== undefined &&
        reportAccountId !== originAccountId) {
        return false;
    }
    const originKey = buildChannelApprovalNativeTargetKey(originTarget);
    return report.deliveredTargets.some((plannedTarget) => buildChannelApprovalNativeTargetKey(plannedTarget.target) === originKey);
}
function hasPlannedNativeTargets(report) {
    return report.deliveryPlan.targets.length > 0;
}
function readAllowedDecisionStrings(request) {
    const allowedDecisions = "allowedDecisions" in request.request ? request.request.allowedDecisions : undefined;
    if (!Array.isArray(allowedDecisions)) {
        return undefined;
    }
    return allowedDecisions.filter((value) => typeof value === "string");
}
function resolveApprovalRouteNotice(params) {
    const explicitTarget = resolveRouteNoticeTargetFromRequest(params.request);
    const originChannel = normalizeChannel(explicitTarget?.channel ?? params.request.request.turnSourceChannel);
    const fallbackTarget = params.reports
        .filter((report) => normalizeChannel(report.channel) === originChannel || !originChannel)
        .map(resolveFallbackRouteNoticeTarget)
        .find((target) => target !== null) ?? null;
    const target = explicitTarget
        ? {
            ...fallbackTarget,
            ...explicitTarget,
            accountId: explicitTarget.accountId ?? fallbackTarget?.accountId,
            threadId: explicitTarget.threadId ?? fallbackTarget?.threadId,
        }
        : fallbackTarget;
    if (!target) {
        return null;
    }
    const originAccountId = normalizeOptionalString(target.accountId);
    const deliveredAnyTarget = params.reports.some((report) => report.deliveredTargets.length > 0);
    const ambiguousOwner = params.reports.some((report) => report.skipReason === "ambiguous-owner");
    const requiresManualFallback = ambiguousOwner || params.reports.some((report) => report.skipReason === "owner-unavailable");
    if (!deliveredAnyTarget &&
        (params.reports.some(hasPlannedNativeTargets) ||
            requiresManualFallback ||
            params.missingSelectedRuntime)) {
        const requestGateway = params.reports.find((report) => params.state.activeRuntimes.has(report.runtimeId))
            ?.requestGateway ??
            params.reports[0]?.requestGateway ??
            Array.from(params.state.activeRuntimes.values())[0]?.requestGateway;
        if (!requestGateway) {
            return null;
        }
        return {
            requestGateway,
            target,
            text: ambiguousOwner
                ? resolveAmbiguousApprovalRouteNoticeText()
                : resolveApprovalDeliveryFailedNoticeText({
                    approvalId: params.request.id,
                    approvalKind: params.approvalKind,
                    allowedDecisions: readAllowedDecisionStrings(params.request),
                }),
        };
    }
    // If any same-channel runtime already delivered into the origin chat, every
    // other fallback delivery becomes supplemental and should not trigger a notice.
    const originDelivered = params.reports.some((report) => {
        if (originChannel && normalizeChannel(report.channel) !== originChannel) {
            return false;
        }
        return didReportDeliverToOrigin(report, originAccountId);
    });
    if (originDelivered) {
        return null;
    }
    const destinations = params.reports.flatMap((report) => {
        if (!report.channelLabel || report.deliveredTargets.length === 0) {
            return [];
        }
        const reportChannel = normalizeChannel(report.channel);
        if (originChannel &&
            reportChannel === originChannel &&
            !report.deliveryPlan.notifyOriginWhenDmOnly) {
            return [];
        }
        const reportAccountId = normalizeOptionalString(report.accountId);
        if (originChannel &&
            reportChannel === originChannel &&
            originAccountId !== undefined &&
            reportAccountId !== undefined &&
            reportAccountId !== originAccountId) {
            return [];
        }
        return [
            describeApprovalDeliveryDestination({
                channelLabel: report.channelLabel,
                deliveredTargets: report.deliveredTargets,
            }),
        ];
    });
    const text = resolveApprovalRoutedElsewhereNoticeText(destinations);
    if (!text) {
        return null;
    }
    const requestGateway = params.reports.find((report) => params.state.activeRuntimes.has(report.runtimeId))
        ?.requestGateway ?? params.reports[0]?.requestGateway;
    if (!requestGateway) {
        return null;
    }
    return {
        requestGateway,
        target,
        text,
    };
}
/** Returns whether a native approval runtime is active for the requested channel/account scope. */
export function hasActiveApprovalNativeRouteRuntime(params) {
    return hasActiveApprovalNativeRouteRuntimeForState(defaultCoordinatorState, params);
}
function hasActiveApprovalNativeRouteRuntimeForState(state, params) {
    const channel = normalizeChannel(params.channel);
    const accountId = normalizeOptionalString(params.accountId);
    const matchingRuntimes = Array.from(state.activeRuntimes.values()).filter((runtime) => {
        if (!runtime.handledKinds.has(params.approvalKind)) {
            return false;
        }
        if (channel && normalizeChannel(runtime.channel) !== channel) {
            return false;
        }
        const runtimeAccountId = normalizeOptionalString(runtime.accountId);
        return (accountId === undefined || runtimeAccountId === undefined || runtimeAccountId === accountId);
    });
    return accountId === undefined ? matchingRuntimes.length === 1 : matchingRuntimes.length > 0;
}
async function maybeFinalizeApprovalRouteNotice(state, approvalId, options) {
    const entry = state.pendingNotices.get(approvalId);
    if (!entry) {
        return;
    }
    const selection = state.selections.get(approvalId);
    if (!selection) {
        return;
    }
    if (!options?.force) {
        for (const runtimeId of selection.verdicts.keys()) {
            if (!entry.reports.has(runtimeId)) {
                return;
            }
        }
    }
    const missingSelectedRuntime = Array.from(selection.verdicts).some(([runtimeId, verdict]) => verdict.kind === "selected" && !entry.reports.has(runtimeId));
    if (!options?.force && missingSelectedRuntime) {
        return;
    }
    const reports = Array.from(entry.reports.values());
    const notice = resolveApprovalRouteNotice({
        state,
        approvalKind: entry.approvalKind,
        request: entry.request,
        reports,
        missingSelectedRuntime,
    });
    clearPendingApprovalRouteNotice(state, approvalId);
    if (!notice) {
        return;
    }
    try {
        await notice.requestGateway("send", {
            channel: notice.target.channel,
            to: notice.target.to,
            accountId: notice.target.accountId ?? undefined,
            threadId: notice.target.threadId ?? undefined,
            message: notice.text,
            idempotencyKey: `approval-route-notice:${approvalId}`,
        });
    }
    catch {
        // The approval delivery already succeeded; the follow-up notice is best-effort.
    }
}
/** Tracks native approval deliveries and sends origin-chat notices after all observed runtimes report. */
export function createApprovalNativeRouteReporter(params) {
    return createApprovalNativeRouteReporterForState(defaultCoordinatorState, params);
}
function createApprovalNativeRouteReporterForState(state, params) {
    const runtimeId = `native-approval-route:${++state.runtimeSeq}`;
    let registered = false;
    const report = async (payload) => {
        if (state.closed || !registered || !params.handledKinds.has(payload.approvalKind)) {
            return;
        }
        const selection = resolveApprovalRouteSelection(state, payload);
        if (!selection.verdicts.has(runtimeId)) {
            return;
        }
        const entry = state.pendingNotices.get(payload.request.id) ??
            createPendingApprovalRouteNotice(state, {
                request: payload.request,
                approvalKind: payload.approvalKind,
            });
        entry.reports.set(runtimeId, {
            runtimeId,
            request: payload.request,
            channel: params.channel,
            channelLabel: params.channelLabel,
            accountId: params.accountId,
            deliveryPlan: payload.deliveryPlan,
            deliveredTargets: payload.deliveredTargets,
            requestGateway: params.requestGateway,
            skipReason: payload.skipReason,
        });
        state.pendingNotices.set(payload.request.id, entry);
        await maybeFinalizeApprovalRouteNotice(state, payload.request.id);
    };
    return {
        selectRequest(payload) {
            if (state.closed || !params.handledKinds.has(payload.approvalKind)) {
                return { kind: "ineligible" };
            }
            if (!registered) {
                try {
                    return params.shouldHandle(payload.request)
                        ? { kind: "selected" }
                        : { kind: "ineligible" };
                }
                catch (error) {
                    return { kind: "selector-error", error };
                }
            }
            const selection = resolveApprovalRouteSelection(state, payload);
            const entry = state.pendingNotices.get(payload.request.id) ??
                createPendingApprovalRouteNotice(state, {
                    request: payload.request,
                    approvalKind: payload.approvalKind,
                });
            state.pendingNotices.set(payload.request.id, entry);
            return selection.verdicts.get(runtimeId) ?? { kind: "ineligible" };
        },
        start() {
            if (state.closed || registered) {
                return;
            }
            state.activeRuntimes.set(runtimeId, {
                runtimeId,
                handledKinds: params.handledKinds,
                channel: params.channel,
                channelLabel: params.channelLabel,
                accountId: params.accountId,
                requestGateway: params.requestGateway,
                shouldHandle: params.shouldHandle,
                classifyRoute: params.classifyRoute,
            });
            registered = true;
        },
        async reportSkipped(paramsValue) {
            await report({
                approvalKind: paramsValue.approvalKind,
                request: paramsValue.request,
                deliveryPlan: {
                    targets: [],
                    originTarget: null,
                    notifyOriginWhenDmOnly: false,
                },
                deliveredTargets: [],
                skipReason: paramsValue.reason,
            });
        },
        async reportDelivery(paramsLocal) {
            await report(paramsLocal);
        },
        completeRequest(approvalId) {
            clearApprovalRouteSelection(state, approvalId);
            clearPendingApprovalRouteNotice(state, approvalId);
        },
        async stop() {
            if (!registered) {
                return;
            }
            for (const entry of Array.from(state.pendingNotices.values())) {
                const selection = state.selections.get(entry.request.id);
                if (selection?.verdicts.has(runtimeId) && !entry.reports.has(runtimeId)) {
                    await report({
                        request: entry.request,
                        approvalKind: entry.approvalKind,
                        deliveryPlan: { targets: [], originTarget: null, notifyOriginWhenDmOnly: false },
                        deliveredTargets: [],
                        skipReason: selection.verdicts.get(runtimeId)?.kind === "selected"
                            ? "owner-unavailable"
                            : "ineligible",
                    });
                }
            }
            registered = false;
            state.activeRuntimes.delete(runtimeId);
        },
    };
}
/** Creates an instance-local route coordinator so Gateway runtimes cannot share account state. */
export function createApprovalNativeRouteCoordinator() {
    const state = createApprovalNativeRouteCoordinatorState();
    return {
        createReporter: (params) => createApprovalNativeRouteReporterForState(state, params),
        hasActiveRuntime: (params) => hasActiveApprovalNativeRouteRuntimeForState(state, params),
        close: () => {
            // Closing retires this Gateway-owned coordinator permanently. Delayed channel
            // startup must not repopulate routes belonging to the retired instance.
            state.closed = true;
            for (const approvalId of Array.from(state.pendingNotices.keys())) {
                clearPendingApprovalRouteNotice(state, approvalId);
            }
            for (const approvalId of Array.from(state.selections.keys())) {
                clearApprovalRouteSelection(state, approvalId);
            }
            state.activeRuntimes.clear();
        },
    };
}
