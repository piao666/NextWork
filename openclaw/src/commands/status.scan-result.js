// Normalized full status scan result shape.
// Builders flatten the gateway snapshot so downstream text/JSON code reads one stable object.
/** Flattens overview, gateway, channel, summary, memory, and compatibility inputs into a scan result. */
export function buildStatusScanResult(params) {
    const { gatewaySnapshot, advertisedControlUiLinks, ...result } = params;
    return {
        ...result,
        ...(advertisedControlUiLinks ? { advertisedControlUiLinks } : {}),
        gatewayConnection: gatewaySnapshot.gatewayConnection,
        remoteUrlMissing: gatewaySnapshot.remoteUrlMissing,
        gatewayMode: gatewaySnapshot.gatewayMode,
        gatewayProbeAuth: gatewaySnapshot.gatewayProbeAuth,
        gatewayProbeAuthWarning: gatewaySnapshot.gatewayProbeAuthWarning,
        gatewayProbe: gatewaySnapshot.gatewayProbe,
        gatewayReachable: gatewaySnapshot.gatewayReachable,
        gatewaySelf: gatewaySnapshot.gatewaySelf,
    };
}
