import { normalizeFastMode } from "../auto-reply/thinking.shared.js";
import { resolveFastModeModelAutoOnSeconds, resolveFastModeModelParams, } from "../shared/fast-mode.js";
import { resolveAgentConfig } from "./agent-scope.js";
export { DEFAULT_FAST_MODE_AUTO_ON_SECONDS, formatFastModeAutoProgressText, formatFastModeCommandOptions, formatFastModeCurrentStatus, formatFastModeSourceSuffix, formatFastModeStatusValue, formatFastModeValue, resolveFastModeForElapsed, } from "../shared/fast-mode.js";
function resolveConfiguredFastModeRaw(params) {
    const modelParams = resolveFastModeModelParams(params);
    return modelParams?.fastMode ?? modelParams?.fast_mode;
}
/** Resolve the effective fast-mode setting and its source. */
export function resolveFastModeState(params) {
    const fastAutoOnSeconds = resolveFastModeModelAutoOnSeconds(params);
    const sessionOverride = normalizeFastMode(params.sessionEntry?.fastMode);
    if (sessionOverride !== undefined) {
        return {
            mode: sessionOverride,
            enabled: sessionOverride === "auto" ? true : sessionOverride,
            source: "session",
            fastAutoOnSeconds,
        };
    }
    const agentDefault = params.agentId && params.cfg
        ? resolveAgentConfig(params.cfg, params.agentId)?.fastModeDefault
        : undefined;
    const normalizedAgentDefault = normalizeFastMode(agentDefault);
    if (normalizedAgentDefault !== undefined) {
        return {
            mode: normalizedAgentDefault,
            enabled: normalizedAgentDefault === "auto" ? true : normalizedAgentDefault,
            source: "agent",
            fastAutoOnSeconds,
        };
    }
    const configuredRaw = resolveConfiguredFastModeRaw(params);
    const configured = normalizeFastMode(configuredRaw);
    if (configured !== undefined) {
        return {
            mode: configured,
            enabled: configured === "auto" ? true : configured,
            source: "config",
            fastAutoOnSeconds,
        };
    }
    return {
        mode: false,
        enabled: false,
        source: "default",
        fastAutoOnSeconds,
    };
}
