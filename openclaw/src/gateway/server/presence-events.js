// Presence event helpers broadcast system presence snapshots with synchronized gateway state versions.
import { listSystemPresence } from "../../infra/system-presence.js";
/**
 * Presence snapshot broadcaster for gateway clients.
 */
export function broadcastPresenceSnapshot(params) {
    const presenceVersion = params.incrementPresenceVersion();
    params.broadcast("presence", { presence: listSystemPresence() }, {
        dropIfSlow: true,
        stateVersion: {
            presence: presenceVersion,
            health: params.getHealthVersion(),
        },
    });
    return presenceVersion;
}
