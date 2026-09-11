// Normalized status overview surface shared by text and JSON status outputs.
// It collects gateway/update/service fields into one shape before row or payload builders run.
import { buildGatewayStatusJsonPayload, buildStatusOverviewSurfaceRows, } from "./status-all/format.js";
/** Converts the full status scan result into the shared overview surface. */
export function buildStatusOverviewSurfaceFromScan(params) {
    return {
        cfg: params.scan.cfg,
        update: params.scan.update,
        tailscaleMode: params.scan.tailscaleMode,
        tailscaleDns: params.scan.tailscaleDns,
        tailscaleHttpsUrl: params.scan.tailscaleHttpsUrl,
        ...(params.scan.advertisedControlUiLinks
            ? { advertisedControlUiLinks: params.scan.advertisedControlUiLinks }
            : {}),
        gatewayMode: params.scan.gatewayMode,
        remoteUrlMissing: params.scan.remoteUrlMissing,
        gatewayConnection: params.scan.gatewayConnection,
        gatewayReachable: params.scan.gatewayReachable,
        gatewayProbe: params.scan.gatewayProbe,
        gatewayProbeAuth: params.scan.gatewayProbeAuth,
        gatewayProbeAuthWarning: params.scan.gatewayProbeAuthWarning,
        gatewaySelf: params.scan.gatewaySelf,
        gatewayService: params.gatewayService,
        nodeService: params.nodeService,
        nodeOnlyGateway: params.nodeOnlyGateway,
    };
}
/** Converts the lighter status-all overview scan into the shared overview surface. */
export function buildStatusOverviewSurfaceFromOverview(params) {
    return buildStatusOverviewSurfaceFromScan({
        scan: { ...params.overview, ...params.overview.gatewaySnapshot },
        gatewayService: params.gatewayService,
        nodeService: params.nodeService,
        nodeOnlyGateway: params.nodeOnlyGateway,
    });
}
/** Builds overview rows from an already-normalized surface. */
export function buildStatusOverviewRowsFromSurface(params) {
    const { surface, ...options } = params;
    return buildStatusOverviewSurfaceRows({ ...surface, ...options });
}
/** Builds the gateway JSON payload from the gateway portion of an overview surface. */
export function buildStatusGatewayJsonPayloadFromSurface(params) {
    return buildGatewayStatusJsonPayload(params.surface);
}
