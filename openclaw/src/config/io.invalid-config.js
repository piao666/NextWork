import { extractErrorCode } from "../infra/errors.js";
import { formatConfigIssueLines } from "./issue-format.js";
/** Formats validation issues as terminal-safe bullet lines for config load failures. */
export function formatInvalidConfigDetails(issues) {
    return formatConfigIssueLines(issues, "-", { normalizeRoot: true }).join("\n");
}
/** Builds the one-line invalid-config prefix plus preformatted validation details. */
function formatInvalidConfigLogMessage(configPath, details) {
    return `Invalid config at ${configPath}:\n${details}`;
}
/** Logs an invalid config message once per path during a load sequence. */
function logInvalidConfigOnce(params) {
    if (params.loggedConfigPaths.check(params.configPath)) {
        // Avoid repeating the same invalid config block when multiple callers observe the same path.
        return;
    }
    params.logger.error(formatInvalidConfigLogMessage(params.configPath, params.details));
}
/** Creates the tagged error shape used by callers that need details after catch. */
export function createInvalidConfigError(configPath, details, options = {}) {
    const error = new Error(`Invalid config at ${configPath}:\n${details}`);
    // Keep metadata non-class-based so cross-module callers can inspect plain Error instances.
    error.name = "InvalidConfigError";
    const tagged = error;
    tagged.code = "INVALID_CONFIG";
    tagged.details = details;
    tagged.recovery = options.recovery ?? "doctor";
    return error;
}
export function isInvalidConfigError(err) {
    return extractErrorCode(err) === "INVALID_CONFIG";
}
export function isDoctorRecoverableInvalidConfigError(err) {
    return isInvalidConfigError(err) && err.recovery !== "manual";
}
/** Logs and throws the standard invalid-config error for a validation result. */
export function throwInvalidConfig(params) {
    const details = formatInvalidConfigDetails(params.issues);
    logInvalidConfigOnce({
        configPath: params.configPath,
        details,
        logger: params.logger,
        loggedConfigPaths: params.loggedConfigPaths,
    });
    throw createInvalidConfigError(params.configPath, details);
}
