// Shared record helpers for legacy config migration modules.
import { isRecord } from "../../../utils.js";
export { isRecord };
/** Clone a record-like config section, treating undefined as an empty object. */
export function cloneRecord(value) {
    return { ...value };
}
/** Own-property guard used by migrations that must preserve falsy values. */
export function hasOwnKey(target, key) {
    return Object.hasOwn(target, key);
}
/** Delete a nested retired config path, with `*` matching record entries. */
export function deleteRetiredPath(owner, path, index = 0) {
    if (!isRecord(owner)) {
        return false;
    }
    const key = path[index];
    if (!key) {
        return false;
    }
    if (key === "*") {
        let changed = false;
        for (const value of Object.values(owner)) {
            changed = deleteRetiredPath(value, path, index + 1) || changed;
        }
        return changed;
    }
    if (index === path.length - 1) {
        if (!Object.hasOwn(owner, key)) {
            return false;
        }
        delete owner[key];
        return true;
    }
    const child = owner[key];
    if (!isRecord(child) || !deleteRetiredPath(child, path, index + 1)) {
        return false;
    }
    if (Object.keys(child).length === 0) {
        delete owner[key];
    }
    return true;
}
/** Visit a channel root followed by its object-shaped accounts in config order. */
export function visitChannelEntries(raw, channelId, visitor) {
    const channels = raw.channels;
    if (!isRecord(channels)) {
        return;
    }
    const channel = channels[channelId];
    if (!isRecord(channel)) {
        return;
    }
    visitor(channel, `channels.${channelId}`);
    if (!isRecord(channel.accounts)) {
        return;
    }
    for (const [accountId, account] of Object.entries(channel.accounts)) {
        if (isRecord(account)) {
            visitor(account, `channels.${channelId}.accounts.${accountId}`);
        }
    }
}
