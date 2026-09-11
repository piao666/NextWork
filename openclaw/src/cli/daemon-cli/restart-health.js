// Restart health probes for gateway service restarts and port listener recovery.
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { resolveGatewayServiceProbeHosts } from "../../daemon/gateway-service-probe-hosts.js";
import { classifyPortListener } from "../../infra/ports-format.js";
import { inspectPortUsage } from "../../infra/ports-inspect.js";
import { hasActiveStartupMigrationLease, STARTUP_MIGRATION_LEASE_TTL_MS, } from "../../infra/startup-migration-checkpoint.js";
import { sleep } from "../../utils.js";
import { confirmGatewayReachable, resolveGatewayRestartProbeAuth, } from "./restart-health-probe.js";
import { DEFAULT_RESTART_HEALTH_ATTEMPTS, DEFAULT_RESTART_HEALTH_DELAY_MS, } from "./restart-health.constants.js";
import { hasListenerAttributionGap, listenerOwnedByRuntimePid } from "./restart-port-ownership.js";
export { DEFAULT_RESTART_HEALTH_ATTEMPTS, DEFAULT_RESTART_HEALTH_DELAY_MS, } from "./restart-health.constants.js";
export { renderGatewayPortHealthDiagnostics, renderRestartDiagnostics, } from "./restart-health-diagnostics.js";
export { waitForGatewayHealthyListener } from "./restart-health-external.js";
export { terminateStaleGatewayPids } from "../../infra/restart-stale-pids.js";
const STARTUP_MIGRATION_ACTIVITY_POLL_MS = 5000;
const STOPPED_FREE_EARLY_EXIT_GRACE_MS = 10000;
const WINDOWS_STOPPED_FREE_EARLY_EXIT_GRACE_MS = 90000;
function applyExpectedVersion(snapshot, expectedVersion) {
    if (!expectedVersion) {
        return snapshot;
    }
    if (snapshot.gatewayVersion === expectedVersion) {
        return { ...snapshot, expectedVersion };
    }
    if (snapshot.gatewayVersion == null) {
        return { ...snapshot, healthy: false, expectedVersion };
    }
    return {
        ...snapshot,
        healthy: false,
        expectedVersion,
        versionMismatch: {
            expected: expectedVersion,
            actual: snapshot.gatewayVersion ?? null,
        },
    };
}
function applyExpectedBuildId(snapshot, expectedBuildId) {
    // Git restart verification owns Gateway runtime identity. UI artifact source
    // must not exempt a stale process from this check.
    if (!expectedBuildId) {
        return snapshot;
    }
    if (snapshot.gatewayBuildId === expectedBuildId) {
        return { ...snapshot, expectedBuildId };
    }
    if (snapshot.gatewayBuildId === undefined) {
        return { ...snapshot, healthy: false, expectedBuildId };
    }
    return {
        ...snapshot,
        healthy: false,
        expectedBuildId,
        buildIdMismatch: {
            expected: expectedBuildId,
            actual: snapshot.gatewayBuildId ?? null,
        },
    };
}
function applyExpectedGatewayIdentity(snapshot, expectedVersion, expectedBuildId) {
    return applyExpectedBuildId(applyExpectedVersion(snapshot, expectedVersion), expectedBuildId);
}
function applyActivatedPluginErrors(snapshot) {
    if (!snapshot.activatedPluginErrors?.length) {
        return snapshot;
    }
    return { ...snapshot, healthy: false };
}
function applyChannelProbeErrors(snapshot) {
    if (!snapshot.channelProbeErrors?.length) {
        return snapshot;
    }
    return { ...snapshot, healthy: false };
}
export async function inspectGatewayRestart(params) {
    const env = params.env ?? process.env;
    const probeHosts = params.probeHosts ??
        (await resolveGatewayServiceProbeHosts({
            env,
            command: (await params.service.readCommand?.(env).catch(() => null)) ?? null,
        }));
    const expectedVersion = normalizeOptionalString(params.expectedVersion);
    const expectedBuildId = normalizeOptionalString(params.expectedBuildId);
    const requiresGatewayProbe = Boolean(expectedVersion || expectedBuildId);
    let reachability = null;
    let probeError;
    let activatedPluginErrors = [];
    let channelProbeErrors = [];
    const loadReachability = async () => {
        if (!reachability) {
            reachability = await confirmGatewayReachable({
                port: params.port,
                includeHealthDetails: requiresGatewayProbe,
                auth: params.probeAuth,
                env,
            });
            probeError = reachability.probeError;
            activatedPluginErrors = reachability.activatedPluginErrors;
            channelProbeErrors = reachability.channelProbeErrors;
        }
        return reachability;
    };
    let runtime = { status: "unknown" };
    try {
        runtime = await params.service.readRuntime(env);
    }
    catch (err) {
        runtime = { status: "unknown", detail: String(err) };
    }
    let portUsage;
    try {
        portUsage = await inspectPortUsage(params.port, {
            probeHosts,
        });
    }
    catch (err) {
        portUsage = {
            port: params.port,
            status: "unknown",
            listeners: [],
            hints: [],
            errors: [String(err)],
        };
    }
    if (portUsage.status === "busy" && runtime.status !== "running") {
        const reachable = await loadReachability();
        if (reachable.reachable) {
            return applyChannelProbeErrors(applyActivatedPluginErrors(applyExpectedGatewayIdentity({
                runtime,
                portUsage,
                healthy: true,
                staleGatewayPids: [],
                gatewayVersion: reachable.gatewayVersion,
                gatewayBuildId: reachable.gatewayBuildId,
                ...(reachable.activatedPluginErrors.length > 0
                    ? { activatedPluginErrors: reachable.activatedPluginErrors }
                    : {}),
                ...(reachable.channelProbeErrors.length > 0
                    ? { channelProbeErrors: reachable.channelProbeErrors }
                    : {}),
            }, expectedVersion, expectedBuildId)));
        }
    }
    const gatewayListeners = portUsage.status === "busy"
        ? portUsage.listeners.filter((listener) => classifyPortListener(listener, params.port) === "gateway")
        : [];
    const fallbackListenerPids = params.includeUnknownListenersAsStale &&
        process.platform === "win32" &&
        runtime.status !== "running" &&
        portUsage.status === "busy"
        ? portUsage.listeners
            .filter((listener) => classifyPortListener(listener, params.port) === "unknown")
            .map((listener) => listener.pid)
            .filter((pid) => Number.isFinite(pid))
        : [];
    const running = runtime.status === "running";
    const runtimePid = runtime.pid;
    const listenerAttributionGap = hasListenerAttributionGap(portUsage);
    const ownsPort = runtimePid != null
        ? portUsage.listeners.some((listener) => listenerOwnedByRuntimePid({ listener, runtimePid })) || listenerAttributionGap
        : gatewayListeners.length > 0 || listenerAttributionGap;
    let healthy = running && ownsPort;
    let gatewayVersion;
    let gatewayBuildId;
    if (requiresGatewayProbe && healthy && portUsage.status === "busy") {
        const reachable = await loadReachability();
        healthy = reachable.reachable;
        gatewayVersion = reachable.gatewayVersion;
        gatewayBuildId = reachable.gatewayBuildId;
        if (reachable.activatedPluginErrors.length > 0) {
            healthy = false;
        }
        if (reachable.channelProbeErrors.length > 0) {
            healthy = false;
        }
    }
    if (!healthy && running && portUsage.status === "busy" && !requiresGatewayProbe) {
        const reachable = await loadReachability();
        healthy = reachable.reachable;
        gatewayVersion = reachable.gatewayVersion;
        gatewayBuildId = reachable.gatewayBuildId;
    }
    const staleGatewayPids = Array.from(new Set([
        ...gatewayListeners
            .filter((listener) => Number.isFinite(listener.pid))
            .filter((listener) => {
            if (!running) {
                return true;
            }
            if (runtimePid == null) {
                return false;
            }
            return !listenerOwnedByRuntimePid({ listener, runtimePid });
        })
            .map((listener) => listener.pid),
        ...fallbackListenerPids.filter((pid) => runtime.pid == null || pid !== runtime.pid || !running),
    ]));
    return applyChannelProbeErrors(applyActivatedPluginErrors(applyExpectedGatewayIdentity({
        runtime,
        portUsage,
        healthy,
        staleGatewayPids,
        ...(gatewayVersion !== undefined ? { gatewayVersion } : {}),
        ...(gatewayBuildId !== undefined ? { gatewayBuildId } : {}),
        ...(probeError ? { probeError } : {}),
        ...(activatedPluginErrors.length ? { activatedPluginErrors } : {}),
        ...(channelProbeErrors.length ? { channelProbeErrors } : {}),
    }, expectedVersion, expectedBuildId)));
}
function shouldEarlyExitStoppedFree(snapshot, attempt, minAttempt) {
    return (attempt >= minAttempt &&
        snapshot.runtime.status === "stopped" &&
        snapshot.portUsage.status === "free");
}
function stoppedFreeEarlyExitGraceMs() {
    return process.platform === "win32"
        ? WINDOWS_STOPPED_FREE_EARLY_EXIT_GRACE_MS
        : STOPPED_FREE_EARLY_EXIT_GRACE_MS;
}
function withWaitContext(snapshot, waitOutcome, elapsedMs) {
    return { ...snapshot, waitOutcome, elapsedMs };
}
export async function waitForGatewayHealthyRestart(params) {
    const startedAtMs = performance.now();
    const attempts = params.attempts ?? DEFAULT_RESTART_HEALTH_ATTEMPTS;
    const delayMs = params.delayMs ?? DEFAULT_RESTART_HEALTH_DELAY_MS;
    const standardDeadlineMs = attempts * delayMs;
    const probeAuth = await resolveGatewayRestartProbeAuth(params.env).catch(() => undefined);
    const probeHosts = params.probeHosts ??
        (await resolveGatewayServiceProbeHosts({
            env: params.env,
            command: await params.service.readCommand(params.env ?? process.env).catch(() => null),
        }));
    let snapshot = await inspectGatewayRestart({
        service: params.service,
        port: params.port,
        env: params.env,
        expectedVersion: params.expectedVersion,
        expectedBuildId: params.expectedBuildId,
        includeUnknownListenersAsStale: params.includeUnknownListenersAsStale,
        probeAuth,
        probeHosts,
    });
    let consecutiveStoppedFreeCount = 0;
    const STOPPED_FREE_THRESHOLD = 6;
    const minAttemptForEarlyExit = Math.min(Math.ceil(stoppedFreeEarlyExitGraceMs() / delayMs), Math.floor(attempts / 2));
    let migrationDeadlineMs;
    let postMigrationDeadlineMs;
    let migrationActive = false;
    let nextMigrationActivityPollMs = 0;
    for (let attempt = 0;; attempt += 1) {
        // Health probes and state-DB reads are part of the operator-visible wait. A monotonic clock
        // keeps both the normal deadline and migration watchdog bounded when those operations stall.
        const elapsedMs = Math.max(0, performance.now() - startedAtMs);
        const healthy = snapshot.healthy && (!params.requireRunningService || snapshot.runtime.status === "running");
        if (healthy) {
            return withWaitContext(snapshot, "healthy", elapsedMs);
        }
        if (snapshot.activatedPluginErrors?.length) {
            return withWaitContext(snapshot, "plugin-errors", elapsedMs);
        }
        if (snapshot.channelProbeErrors?.length) {
            return withWaitContext(snapshot, "channel-errors", elapsedMs);
        }
        if (snapshot.versionMismatch) {
            return withWaitContext(snapshot, "version-mismatch", elapsedMs);
        }
        if (snapshot.buildIdMismatch) {
            return withWaitContext(snapshot, "build-id-mismatch", elapsedMs);
        }
        if (snapshot.staleGatewayPids.length > 0 && snapshot.runtime.status !== "running") {
            return withWaitContext(snapshot, "stale-pids", elapsedMs);
        }
        // launchd KeepAlive can report a transient stopped state while its throttle window runs.
        // Let the bounded standard deadline decide failure when the caller knows supervision persists.
        if (!params.supervisorKeepsAlive &&
            shouldEarlyExitStoppedFree(snapshot, attempt, minAttemptForEarlyExit)) {
            consecutiveStoppedFreeCount += 1;
            if (consecutiveStoppedFreeCount >= STOPPED_FREE_THRESHOLD) {
                return withWaitContext(snapshot, "stopped-free", elapsedMs);
            }
        }
        else if (snapshot.runtime.status !== "stopped" || snapshot.portUsage.status !== "free") {
            consecutiveStoppedFreeCount = 0;
        }
        if (snapshot.runtime.status !== "running") {
            migrationActive = false;
        }
        else if (elapsedMs >= nextMigrationActivityPollMs) {
            migrationActive = (() => {
                try {
                    return (params.isStartupMigrationActive ?? hasActiveStartupMigrationLease)({
                        env: params.env,
                    });
                }
                catch {
                    return false;
                }
            })();
            nextMigrationActivityPollMs = elapsedMs + STARTUP_MIGRATION_ACTIVITY_POLL_MS;
            if (migrationActive && migrationDeadlineMs === undefined) {
                // Startup owns migration truth through its renewable shared-state lease. Extend only
                // while the supervisor still reports the process running, and cap the extension at one
                // lease TTL so a wedged migration cannot hold restart/update callers indefinitely.
                migrationDeadlineMs = elapsedMs + STARTUP_MIGRATION_LEASE_TTL_MS;
            }
            else if (!migrationActive && migrationDeadlineMs !== undefined) {
                postMigrationDeadlineMs ??= elapsedMs + standardDeadlineMs;
            }
        }
        if (elapsedMs >= standardDeadlineMs || migrationDeadlineMs !== undefined) {
            const deadlineMs = migrationActive
                ? migrationDeadlineMs
                : (postMigrationDeadlineMs ?? standardDeadlineMs);
            if (deadlineMs === undefined || elapsedMs >= deadlineMs) {
                return withWaitContext(snapshot, "timeout", elapsedMs);
            }
        }
        await sleep(delayMs);
        snapshot = await inspectGatewayRestart({
            service: params.service,
            port: params.port,
            env: params.env,
            expectedVersion: params.expectedVersion,
            expectedBuildId: params.expectedBuildId,
            includeUnknownListenersAsStale: params.includeUnknownListenersAsStale,
            probeAuth,
            probeHosts,
        });
    }
}
