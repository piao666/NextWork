// Invokes a public channel reply transform without detaching its messaging receiver.
import { copyReplyPayloadMetadata, setReplyPayloadMetadata, } from "../../auto-reply/reply-payload.js";
import { bindNormalizeReplyTransformOwner } from "../../auto-reply/reply/normalize-reply.js";
const channelReplyTransformOwners = new WeakMap();
function resolveChannelReplyTransformOwner(messaging, accountId) {
    let owners = channelReplyTransformOwners.get(messaging);
    if (!owners) {
        owners = new Map();
        channelReplyTransformOwners.set(messaging, owners);
    }
    const key = accountId?.trim() ?? "";
    let owner = owners.get(key);
    if (!owner) {
        owner = {};
        owners.set(key, owner);
    }
    return owner;
}
export function bindChannelReplyTransformOwner(transform, messaging, accountId) {
    return bindNormalizeReplyTransformOwner(transform, resolveChannelReplyTransformOwner(messaging, accountId));
}
export function createChannelReplyTransform(params) {
    if (!params.messaging?.transformReplyPayload) {
        return undefined;
    }
    const transform = (payload) => applyChannelReplyTransform({ ...params, payload });
    return bindChannelReplyTransformOwner(transform, params.messaging, params.accountId);
}
export function applyChannelReplyTransform(params) {
    const transform = params.messaging?.transformReplyPayload;
    if (!transform || !params.messaging) {
        return params.payload;
    }
    const transformed = transform.call(params.messaging, {
        payload: params.payload,
        cfg: params.cfg,
        accountId: params.accountId,
    });
    return transformed === null
        ? null
        : setReplyPayloadMetadata(copyReplyPayloadMetadata(params.payload, transformed), {
            channelReplyTransformOwner: resolveChannelReplyTransformOwner(params.messaging, params.accountId),
        });
}
