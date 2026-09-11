import { resolveSessionGroupMutationTargetsByName } from "./session-groups.js";
import { authorizeSessionSharing, isGatewayAdmin } from "./session-sharing.js";
/** Keep shared group settings visible only where every member session is mutable. */
export function filterMutableSessionGroupRecords(params) {
    const allowed = new Set(params.records.map((record) => record.name));
    if (isGatewayAdmin(params.client)) {
        return [...params.records];
    }
    const storeCache = new Map();
    const targetDiscoveryCache = new Map();
    for (const [name, targetRefs] of resolveSessionGroupMutationTargetsByName(params.cfg)) {
        if (!allowed.has(name)) {
            continue;
        }
        for (const targetRef of targetRefs) {
            if (authorizeSessionSharing({
                cfg: params.cfg,
                client: params.client,
                ...targetRef,
                storeCache,
                targetDiscoveryCache,
            })) {
                allowed.delete(name);
                break;
            }
        }
    }
    return params.records.filter((record) => allowed.has(record.name));
}
