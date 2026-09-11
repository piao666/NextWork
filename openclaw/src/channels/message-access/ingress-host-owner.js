import { resolveGlobalSingleton } from "../../shared/global-singleton.js";
const owners = resolveGlobalSingleton(Symbol.for("openclaw.channelIngressHostOwners"), () => new Map());
/** Register one exact native channel record as the current in-process producer. */
export function registerChannelIngressHostOwner(owner) {
    owners.set(owner.channelId, owner);
    return () => {
        if (owners.get(owner.channelId) === owner) {
            owners.delete(owner.channelId);
        }
    };
}
/** Host lifecycle ownership is independent of diagnostic collection and contains no identity facts. */
export function readChannelIngressHostOwner(channelId) {
    return owners.get(channelId);
}
