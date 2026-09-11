let gatewayWsLogStyle = "auto";
/** Overrides gateway WebSocket log formatting for tests or explicit runtime config. */
export function setGatewayWsLogStyle(style) {
    gatewayWsLogStyle = style;
}
/** Returns the active gateway WebSocket log style. */
export function getGatewayWsLogStyle() {
    return gatewayWsLogStyle;
}
export const DEFAULT_WS_SLOW_MS = 50;
