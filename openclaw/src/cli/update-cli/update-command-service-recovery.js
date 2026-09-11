import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { replaceCliName, resolveCliName } from "../cli-name.js";
import { formatCliCommand } from "../command-format.js";
import { waitForGatewayHealthyRestart, } from "../daemon-cli/restart-health.js";
import { recoverInstalledLaunchAgentAfterUpdate, } from "./update-command-launch-agent-recovery.js";
const CLI_NAME = resolveCliName();
export function isPackageManagerUpdateMode(mode) {
    return mode === "npm" || mode === "pnpm" || mode === "bun";
}
export function shouldUseLegacyProcessRestartAfterUpdate(params) {
    return !isPackageManagerUpdateMode(params.updateMode);
}
export async function recoverLaunchAgentAndRecheckGatewayHealth(params) {
    if (params.health.healthy || params.preserveDefinition) {
        return { health: params.health, launchAgentRecovery: null };
    }
    const recoverLaunchAgent = params.deps?.recoverLaunchAgent ?? recoverInstalledLaunchAgentAfterUpdate;
    const launchAgentRecovery = await recoverLaunchAgent({
        service: params.service,
        env: params.env,
    });
    if (!launchAgentRecovery.recovered) {
        return { health: params.health, launchAgentRecovery };
    }
    const waitForHealthy = params.deps?.waitForHealthy ?? waitForGatewayHealthyRestart;
    const health = await waitForHealthy({
        service: params.service,
        port: params.port,
        expectedVersion: params.expectedVersion,
        ...(params.expectedBuildId ? { expectedBuildId: params.expectedBuildId } : {}),
        env: params.env,
        supervisorKeepsAlive: true,
    });
    return { health, launchAgentRecovery };
}
export async function hasLoadedLaunchdKeepAliveSupervisor(params) {
    if (process.platform !== "darwin") {
        return false;
    }
    // OpenClaw's loaded LaunchAgent has canonical KeepAlive policy. Read this once before
    // polling so an unloaded agent can still reach the existing recovery path promptly.
    return await params.service.isLoaded({ env: params.env }).catch(() => false);
}
function formatPostUpdateGatewayRecoveryLine(platform) {
    const restartCommand = replaceCliName(formatCliCommand("openclaw gateway restart"), CLI_NAME);
    const installCommand = replaceCliName(formatCliCommand("openclaw gateway install --force"), CLI_NAME);
    const statusCommand = replaceCliName(formatCliCommand("openclaw gateway status --deep"), CLI_NAME);
    if (platform === "darwin") {
        return `Recovery: run \`${restartCommand}\`; if the LaunchAgent is installed but not loaded, run \`${installCommand}\` from the logged-in macOS user session, then rerun \`${statusCommand}\`.`;
    }
    if (platform === "linux") {
        return `Recovery: run \`${restartCommand}\`; if the systemd user service is missing, stale, or not active, run \`${installCommand}\` from the same user account, then rerun \`${statusCommand}\`.`;
    }
    if (platform === "win32") {
        return `Recovery: run \`${restartCommand}\`; if the gateway Scheduled Task or Windows login item is missing, stale, or not running, run \`${installCommand}\` from the same user account, then rerun \`${statusCommand}\`.`;
    }
    return `Recovery: run \`${restartCommand}\`; if the local service manager reports the gateway service is missing, stale, or not running, run \`${installCommand}\` from the same user account, then rerun \`${statusCommand}\`.`;
}
export function formatPostUpdateGatewayRecoveryInstructions(result, platform = process.platform) {
    const lines = [formatPostUpdateGatewayRecoveryLine(platform)];
    const beforeVersion = normalizeOptionalString(result.before?.version);
    if (isPackageManagerUpdateMode(result.mode) && beforeVersion) {
        lines.push(`Rollback: reinstall OpenClaw ${beforeVersion} with the same package manager, then rerun \`${replaceCliName(formatCliCommand("openclaw gateway install --force"), CLI_NAME)}\`.`);
    }
    return lines;
}
