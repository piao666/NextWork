// Gateway readiness checker for channel health and startup sidecar state.
import { isFutureDateTimestampMs } from "@openclaw/normalization-core/number-coercion";
import { DEFAULT_CHANNEL_CONNECT_GRACE_MS, DEFAULT_CHANNEL_STALE_EVENT_THRESHOLD_MS, evaluateChannelHealth, } from "../channel-health-policy.js";
const DEFAULT_READINESS_CACHE_TTL_MS = 1000;
/** Create a startup checker that excludes downstream channel health. */
export function createStartupChecker(deps) {
    return () => {
        const uptimeMs = Date.now() - deps.startedAt;
        if (deps.getGatewayDraining?.()) {
            return { ok: false, status: "draining", uptimeMs };
        }
        if (deps.getStartupPending?.()) {
            return {
                ok: false,
                status: "starting",
                uptimeMs,
                pendingReason: deps.getStartupPendingReason?.() ?? "startup-sidecars",
            };
        }
        return { ok: true, status: "started", uptimeMs };
    };
}
function shouldIgnoreReadinessFailure(accountSnapshot, health, autostartSuppressed) {
    if (health.reason === "unmanaged" || health.reason === "stale-socket") {
        return true;
    }
    if (autostartSuppressed && health.reason === "not-running") {
        return true;
    }
    // Channel restarts spend time in backoff with running=false before the next
    // lifecycle re-enters startup grace. Keep readiness green during that handoff
    // window, but still surface hard failures once restart attempts are exhausted.
    // A failed ingress start lands in the same backoff window, so it gets the same
    // grace: the next start re-proves ingress, and once the ladder stops setting
    // restartPending the account stays red instead of hiding dead inbound.
    const restartableReason = health.reason === "not-running" || health.reason === "ingress-unavailable";
    const inRestartHandoff = accountSnapshot.restartPending === true && accountSnapshot.running !== true;
    return restartableReason && inRestartHandoff;
}
/** Create a cached readiness checker over channel runtime health. */
export function createReadinessChecker(deps) {
    const { channelManager, startedAt } = deps;
    const getStartup = createStartupChecker(deps);
    const cacheTtlMs = Math.max(0, deps.cacheTtlMs ?? DEFAULT_READINESS_CACHE_TTL_MS);
    let cachedAt = 0;
    let cachedState = null;
    return () => {
        const startup = getStartup();
        const uptimeMs = startup.uptimeMs;
        const now = startedAt + uptimeMs;
        if (startup.status === "starting") {
            return withEventLoopHealth({ ready: false, failing: [startup.pendingReason], uptimeMs }, deps.getEventLoopHealth);
        }
        if (startup.status === "draining") {
            return withEventLoopHealth({ ready: false, failing: ["gateway-draining"], uptimeMs }, deps.getEventLoopHealth);
        }
        if (cachedState &&
            !isFutureDateTimestampMs(cachedAt, { nowMs: now }) &&
            now - cachedAt < cacheTtlMs) {
            return withEventLoopHealth({ ...cachedState, uptimeMs }, deps.getEventLoopHealth);
        }
        if (deps.getStateDatabaseFailure?.()) {
            return withEventLoopHealth({ ready: false, failing: ["state-database"], uptimeMs }, deps.getEventLoopHealth);
        }
        if (deps.shouldSkipChannelReadiness?.()) {
            return withEventLoopHealth({ ready: true, failing: [], uptimeMs }, deps.getEventLoopHealth);
        }
        const snapshot = channelManager.getRuntimeSnapshot();
        const globallyAutostartSuppressed = channelManager.getAutostartSuppression() !== null;
        const failing = [];
        const suppressed = [];
        for (const [channelId, accounts] of Object.entries(snapshot.channelAccounts)) {
            if (!accounts) {
                continue;
            }
            const autostartSuppressed = globallyAutostartSuppressed || channelManager.isAmbientAutostartSuppressed(channelId);
            for (const accountSnapshot of Object.values(accounts)) {
                if (!accountSnapshot) {
                    continue;
                }
                const policy = {
                    now,
                    staleEventThresholdMs: DEFAULT_CHANNEL_STALE_EVENT_THRESHOLD_MS,
                    channelConnectGraceMs: DEFAULT_CHANNEL_CONNECT_GRACE_MS,
                    channelId,
                };
                const health = evaluateChannelHealth(accountSnapshot, policy);
                if (!health.healthy && autostartSuppressed && health.reason === "not-running") {
                    if (!suppressed.includes(channelId)) {
                        suppressed.push(channelId);
                    }
                    continue;
                }
                if (!health.healthy &&
                    !shouldIgnoreReadinessFailure(accountSnapshot, health, autostartSuppressed)) {
                    failing.push(channelId);
                    break;
                }
            }
        }
        cachedAt = now;
        cachedState = {
            ready: failing.length === 0,
            failing,
            ...(suppressed.length > 0 ? { suppressed } : {}),
        };
        return withEventLoopHealth({ ...cachedState, uptimeMs }, deps.getEventLoopHealth);
    };
}
function withEventLoopHealth(result, getEventLoopHealth) {
    const eventLoop = getEventLoopHealth?.();
    return eventLoop ? { ...result, eventLoop } : result;
}
