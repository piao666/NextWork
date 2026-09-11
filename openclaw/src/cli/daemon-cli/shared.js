// Shared Gateway service CLI helpers: status styles, env filtering, port parsing, and hints.
import { colorize, isRich, theme } from "../../../packages/terminal-core/src/theme.js";
import { resolveIsNixMode } from "../../config/paths.js";
import { resolveGatewayLaunchAgentLabel, resolveGatewaySystemdServiceName, resolveGatewayWindowsTaskName, } from "../../daemon/constants.js";
import { resolveDaemonContainerContext } from "../../daemon/container-context.js";
import { formatRuntimeStatus } from "../../daemon/runtime-format.js";
import { buildPlatformRuntimeLogHints, buildPlatformServiceStartHints, } from "../../daemon/runtime-hints.js";
import { formatCliCommand } from "../command-format.js";
import { parsePort } from "../shared/parse-port.js";
import { createDaemonActionContext } from "./response.js";
export { formatRuntimeStatus };
export { parsePort };
/** Create install action context with JSON flag normalization. */
export function createDaemonInstallActionContext(jsonFlag) {
    const json = Boolean(jsonFlag);
    return {
        json,
        ...createDaemonActionContext({ action: "install", json }),
    };
}
/** Block service installation in Nix mode, where managed service install is unsupported. */
export function failIfNixDaemonInstallMode(fail, env = process.env) {
    if (!resolveIsNixMode(env)) {
        return false;
    }
    fail("Nix mode detected; service install is disabled.");
    return true;
}
/** Build terminal style helpers for status output with no-color fallback. */
export function createCliStatusTextStyles() {
    const rich = isRich();
    return {
        rich,
        label: (value) => colorize(rich, theme.muted, value),
        accent: (value) => colorize(rich, theme.accent, value),
        infoText: (value) => colorize(rich, theme.info, value),
        okText: (value) => colorize(rich, theme.success, value),
        warnText: (value) => colorize(rich, theme.warn, value),
        errorText: (value) => colorize(rich, theme.error, value),
    };
}
/** Pick the color function for a runtime status label. */
export function resolveRuntimeStatusColor(status) {
    const runtimeStatus = status ?? "unknown";
    return runtimeStatus === "running"
        ? theme.success
        : runtimeStatus === "stopped"
            ? theme.error
            : runtimeStatus === "unknown"
                ? theme.muted
                : theme.warn;
}
/** Pick the best local probe host for a configured Gateway bind mode. */
export function pickProbeHostForBind(bindMode, tailnetIPv4, customBindHost) {
    if (bindMode === "custom" && customBindHost?.trim()) {
        return customBindHost.trim();
    }
    if (bindMode === "tailnet") {
        return tailnetIPv4 ?? "127.0.0.1";
    }
    // Same as call.ts: self-connections should always target loopback.
    // bind=lan controls which interfaces the server listens on (0.0.0.0),
    // but co-located CLI probes should connect via 127.0.0.1.
    return "127.0.0.1";
}
const SAFE_DAEMON_ENV_KEYS = [
    "OPENCLAW_PROFILE",
    "OPENCLAW_STATE_DIR",
    "OPENCLAW_CONFIG_PATH",
    "OPENCLAW_GATEWAY_PORT",
    "OPENCLAW_NIX_MODE",
];
/** Keep only daemon env keys safe to print in diagnostics. */
export function filterDaemonEnv(env) {
    if (!env) {
        return {};
    }
    const filtered = {};
    for (const key of SAFE_DAEMON_ENV_KEYS) {
        const value = env[key];
        if (!value?.trim()) {
            continue;
        }
        filtered[key] = value.trim();
    }
    return filtered;
}
/** Format safe daemon env entries for status output. */
export function safeDaemonEnv(env) {
    const filtered = filterDaemonEnv(env);
    return Object.entries(filtered).map(([key, value]) => `${key}=${value}`);
}
/** Normalize listener address strings from platform socket tools. */
export function normalizeListenerAddress(raw) {
    let value = raw.trim();
    if (!value) {
        return value;
    }
    value = value.replace(/^TCP\s+/i, "");
    value = value.replace(/\s+\(LISTEN\)\s*$/i, "");
    return value.trim();
}
/** Render platform-specific hints for missing/stopped Gateway runtimes. */
export function renderRuntimeHints(runtime, env = process.env, logFile) {
    if (!runtime) {
        return [];
    }
    const hints = [];
    const fileLog = logFile ?? null;
    if (runtime.missingUnit) {
        hints.push(`Service not installed. Run: ${formatCliCommand("openclaw gateway install", env)}`);
        if (fileLog) {
            hints.push(`File logs: ${fileLog}`);
        }
        return hints;
    }
    if (runtime.missingGuiSession) {
        hints.push("LaunchAgent requires a logged-in macOS GUI session; SSH/headless/sudo shells cannot bootstrap gui/$UID.");
        hints.push(`Sign in to the macOS desktop as this user, then run: ${formatCliCommand("openclaw gateway restart", env)}`);
        hints.push("For headless VM setups, enable auto-login for the target user or use a custom LaunchDaemon (not shipped).");
        if (fileLog) {
            hints.push(`File logs: ${fileLog}`);
        }
        return hints;
    }
    if (runtime.missingSupervision) {
        hints.push(`LaunchAgent installed but not loaded. Run: ${formatCliCommand("openclaw gateway restart", env)}`);
        if (fileLog) {
            hints.push(`File logs: ${fileLog}`);
        }
        return hints;
    }
    if (runtime.status === "stopped") {
        if (fileLog) {
            hints.push(`File logs: ${fileLog}`);
        }
        hints.push(...buildPlatformRuntimeLogHints({
            env,
            systemdServiceName: resolveGatewaySystemdServiceName(env.OPENCLAW_PROFILE),
            windowsTaskName: resolveGatewayWindowsTaskName(env.OPENCLAW_PROFILE),
        }));
    }
    return hints;
}
/** Render install/start hints for the current service platform/container context. */
export function renderGatewayServiceStartHints(env = process.env) {
    const profile = env.OPENCLAW_PROFILE;
    const container = resolveDaemonContainerContext(env);
    const hints = buildPlatformServiceStartHints({
        installCommand: formatCliCommand("openclaw gateway install", env),
        startCommand: formatCliCommand("openclaw gateway start", env),
        launchAgentPlistPath: `~/Library/LaunchAgents/${resolveGatewayLaunchAgentLabel(profile)}.plist`,
        systemdServiceName: resolveGatewaySystemdServiceName(profile),
        windowsTaskName: resolveGatewayWindowsTaskName(profile),
    });
    if (!container) {
        return hints;
    }
    return [`Restart the container or the service that manages it for ${container}.`];
}
/** Drop generic systemd hints when a container-specific hint is clearer. */
export function filterContainerGenericHints(hints, env = process.env) {
    if (!resolveDaemonContainerContext(env)) {
        return hints;
    }
    return hints.filter((hint) => !hint.includes("If you're in a container, run the gateway in the foreground instead of") &&
        !hint.includes("systemd user services are unavailable; install/enable systemd"));
}
