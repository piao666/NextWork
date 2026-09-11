import { expectDefined } from "@openclaw/normalization-core";
import { normalizeOutboundPayloadsForJson } from "./payloads.js";
const isOutboundPayloadJson = (payload) => "mediaUrl" in payload;
/** Builds the outbound result envelope, flattening plain delivery-only results by default. */
export function buildOutboundResultEnvelope(params) {
    const hasPayloads = params.payloads !== undefined;
    const payloads = params.payloads === undefined
        ? undefined
        : params.payloads.length === 0
            ? []
            : isOutboundPayloadJson(expectDefined(params.payloads[0], "payloads entry at 0"))
                ? [...params.payloads]
                : normalizeOutboundPayloadsForJson(params.payloads);
    if (params.flattenDelivery !== false && params.delivery && !params.meta && !hasPayloads) {
        return params.delivery;
    }
    return {
        ...(hasPayloads ? { payloads } : {}),
        ...(params.meta ? { meta: params.meta } : {}),
        ...(params.delivery ? { delivery: params.delivery } : {}),
    };
}
