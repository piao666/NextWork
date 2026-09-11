import { readGatewayServiceState, resolveGatewayService, } from "../../daemon/service.js";
import { recoverInstalledLaunchAgent } from "../daemon-cli/launchd-recovery.js";
export async function recoverInstalledLaunchAgentAfterUpdate(params) {
    const platform = params.deps?.platform ?? process.platform;
    if (platform !== "darwin") {
        return { attempted: false, recovered: false };
    }
    const service = params.service ?? resolveGatewayService();
    const readState = params.deps?.readState ?? readGatewayServiceState;
    const recover = params.deps?.recover ?? recoverInstalledLaunchAgent;
    const state = await readState(service, { env: params.env }).catch(() => null);
    if (!state || state.loadState.status !== "not-loaded") {
        return { attempted: false, recovered: false };
    }
    if (state && !state.installed && !state.runtime?.missingSupervision) {
        return { attempted: false, recovered: false };
    }
    let recovered;
    try {
        recovered = await recover({ result: "restarted", env: state?.env ?? params.env });
    }
    catch (error) {
        return {
            attempted: true,
            recovered: false,
            detail: error instanceof Error ? error.message : String(error),
        };
    }
    if (!recovered) {
        return {
            attempted: true,
            recovered: false,
            detail: "LaunchAgent was installed but not loaded; automatic bootstrap/kickstart recovery failed.",
        };
    }
    return {
        attempted: true,
        recovered: true,
        message: recovered.message,
    };
}
