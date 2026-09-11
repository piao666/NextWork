import { isTruthyEnvValue } from "../../infra/env.js";
/** Resolves whether install telemetry is enabled from env override or settings. */
export function isInstallTelemetryEnabled(settingsManager, telemetryEnv = process.env.OPENCLAW_TELEMETRY) {
    return telemetryEnv !== undefined
        ? isTruthyEnvValue(telemetryEnv)
        : settingsManager.getEnableInstallTelemetry();
}
