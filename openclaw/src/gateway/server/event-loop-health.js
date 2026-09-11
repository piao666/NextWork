// Event-loop health monitor samples delay, utilization, and CPU pressure for gateway readiness snapshots.
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
const EVENT_LOOP_MONITOR_RESOLUTION_MS = 20;
const EVENT_LOOP_DELAY_WARN_MS = 1000;
const EVENT_LOOP_UTILIZATION_WARN = 0.95;
const CPU_CORE_RATIO_WARN = 0.9;
const PERSISTENT_DEGRADATION_WARN_AFTER_MS = 60000;
// Load counters can spike during frequent short async wakeups; delay is the blocking signal.
const LOAD_DEGRADATION_DELAY_COEVIDENCE_MS = 25;
const SUSTAINED_LOAD_SAMPLE_MIN_INTERVAL_MS = 1000;
function roundMetric(value, digits = 3) {
    if (!Number.isFinite(value)) {
        return 0;
    }
    const factor = 10 ** digits;
    return Math.round(value * factor) / factor;
}
function nanosecondsToMilliseconds(value) {
    return roundMetric(value / 1000000, 1);
}
function classifyGatewayEventLoopHealthReasons(metrics) {
    const reasons = [];
    if (metrics.delayP99Ms >= EVENT_LOOP_DELAY_WARN_MS ||
        metrics.delayMaxMs >= EVENT_LOOP_DELAY_WARN_MS) {
        reasons.push("event_loop_delay");
    }
    if (metrics.intervalMs < SUSTAINED_LOAD_SAMPLE_MIN_INTERVAL_MS) {
        return reasons;
    }
    const hasDelayCoEvidence = metrics.delayP99Ms >= LOAD_DEGRADATION_DELAY_COEVIDENCE_MS ||
        metrics.delayMaxMs >= LOAD_DEGRADATION_DELAY_COEVIDENCE_MS;
    if (!hasDelayCoEvidence) {
        return reasons;
    }
    if (metrics.utilization >= EVENT_LOOP_UTILIZATION_WARN) {
        reasons.push("event_loop_utilization");
    }
    if (metrics.cpuCoreRatio >= CPU_CORE_RATIO_WARN) {
        reasons.push("cpu");
    }
    return reasons;
}
export function createGatewayEventLoopHealthMonitor(deps = {}) {
    const nowMs = deps.now ?? performance.now.bind(performance);
    const readCpuUsage = deps.cpuUsage ?? process.cpuUsage.bind(process);
    const readEventLoopUtilization = deps.eventLoopUtilization ?? performance.eventLoopUtilization.bind(performance);
    const createDelayMonitor = deps.createDelayMonitor ??
        ((resolutionMs) => monitorEventLoopDelay({ resolution: resolutionMs }));
    let monitor = null;
    let lastWallAt = nowMs();
    let lastCpuUsage = readCpuUsage();
    let lastEventLoopUtilization = readEventLoopUtilization();
    let lastSnapshot;
    let firstDegradedAtMs = null;
    try {
        monitor = createDelayMonitor(EVENT_LOOP_MONITOR_RESOLUTION_MS);
        monitor.enable();
        monitor.reset();
    }
    catch {
        monitor = null;
    }
    const snapshot = () => {
        if (!monitor || !lastCpuUsage || !lastEventLoopUtilization || lastWallAt === null) {
            return undefined;
        }
        const now = nowMs();
        const intervalMs = Math.max(1, now - lastWallAt);
        const delayP99Ms = nanosecondsToMilliseconds(monitor.percentile(99));
        const delayMaxMs = nanosecondsToMilliseconds(monitor.max);
        const hasDelayWarning = delayP99Ms >= EVENT_LOOP_DELAY_WARN_MS || delayMaxMs >= EVENT_LOOP_DELAY_WARN_MS;
        if (!hasDelayWarning && intervalMs < SUSTAINED_LOAD_SAMPLE_MIN_INTERVAL_MS) {
            return lastSnapshot;
        }
        const cpuUsage = readCpuUsage(lastCpuUsage);
        const currentEventLoopUtilization = readEventLoopUtilization();
        const utilization = roundMetric(readEventLoopUtilization(currentEventLoopUtilization, lastEventLoopUtilization).utilization);
        const cpuTotalMs = roundMetric((cpuUsage.user + cpuUsage.system) / 1000, 1);
        const cpuCoreRatio = roundMetric(cpuTotalMs / intervalMs);
        const reasons = classifyGatewayEventLoopHealthReasons({
            intervalMs,
            delayP99Ms,
            delayMaxMs,
            utilization,
            cpuCoreRatio,
        });
        const degraded = reasons.length > 0;
        if (degraded) {
            firstDegradedAtMs ??= now;
        }
        else {
            firstDegradedAtMs = null;
        }
        const health = {
            degraded,
            degradedSinceMs: firstDegradedAtMs === null ? null : Math.max(0, Math.round(now - firstDegradedAtMs)),
            reasons,
            intervalMs,
            delayP99Ms,
            delayMaxMs,
            utilization,
            cpuCoreRatio,
        };
        monitor.reset();
        lastWallAt = now;
        lastCpuUsage = readCpuUsage();
        lastEventLoopUtilization = currentEventLoopUtilization;
        lastSnapshot = health;
        return health;
    };
    const reset = () => {
        monitor?.reset();
        lastWallAt = nowMs();
        lastCpuUsage = readCpuUsage();
        lastEventLoopUtilization = readEventLoopUtilization();
        lastSnapshot = undefined;
        firstDegradedAtMs = null;
    };
    return {
        snapshot,
        // The diagnostic heartbeat is the timer owner. This filtered pull keeps
        // persistence policy with the monitor without adding another gateway loop.
        persistentDegradationSnapshot: () => {
            const current = snapshot();
            return current?.degradedSinceMs != null &&
                current.degradedSinceMs >= PERSISTENT_DEGRADATION_WARN_AFTER_MS
                ? current
                : undefined;
        },
        reset,
        stop: () => {
            monitor?.disable();
            monitor = null;
            lastWallAt = null;
            lastCpuUsage = null;
            lastEventLoopUtilization = null;
            lastSnapshot = undefined;
            firstDegradedAtMs = null;
        },
    };
}
