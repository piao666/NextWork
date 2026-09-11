import { roleScopesAllow } from "../shared/operator-scope-compat.js";
import { READ_SCOPE } from "./operator-scopes.js";
/** Event name emitted when the paired-device projection changes. */
export const GATEWAY_EVENT_DEVICE_PAIR_CHANGED = "device.pair.changed";
/** Event name emitted when a node's private runner declaration changes. */
export const GATEWAY_EVENT_NODE_RUNNER_INVENTORY_CHANGED = "node.runnerInventory.changed";
/** Event name emitted when a newer OpenClaw version is available. */
export const GATEWAY_EVENT_UPDATE_AVAILABLE = "update.available";
/** Returns whether this authenticated client may receive detailed update metadata. */
export function canReadDetailedUpdateMetadata(role, scopes) {
    return roleScopesAllow({
        role,
        requestedScopes: [READ_SCOPE],
        allowedScopes: scopes,
    });
}
/** Projects update availability to the pre-detail wire shape for clients without read access. */
export function projectUpdateAvailable(updateAvailable, includeDetails) {
    if (!updateAvailable || includeDetails) {
        return updateAvailable;
    }
    return {
        currentVersion: updateAvailable.currentVersion,
        latestVersion: updateAvailable.latestVersion,
        channel: updateAvailable.channel,
    };
}
