import { createGatewayServerMutableState, } from "./server-runtime-handles.js";
/** Creates gateway live state with fresh mutable runtime handles. */
export function createGatewayServerLiveState(params) {
    return {
        ...createGatewayServerMutableState(),
        hooksConfig: params.hooksConfig,
        hookClientIpConfig: params.hookClientIpConfig,
        cronState: params.cronState,
        controlUiSessionPullRequests: undefined,
        sessionViewerPresence: undefined,
        pluginServices: null,
        gatewayMethods: params.gatewayMethods,
    };
}
