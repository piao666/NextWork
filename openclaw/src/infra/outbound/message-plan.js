// Message planning expands normalized payloads into ordered text/media send
// units while preserving reply-to consumption rules.
import { chunkByParagraph, chunkMarkdownTextWithMode, } from "../../auto-reply/chunk.js";
export function assertStableMediaFanout(params, payloadIndex, originalMediaCount, effective) {
    if (!params.requiredUnknownSendReconciliation) {
        return;
    }
    const plannedMediaCount = params.renderedBatchPlan?.items[payloadIndex]?.mediaUrls.length ?? originalMediaCount;
    if (plannedMediaCount !== effective.mediaUrls.length) {
        throw new Error(`Required durable message send changed platform fan-out after outbound transforms for ${params.channel}`);
    }
}
function withPlannedReplyTo(overrides, consumeReplyTo) {
    // Reply-to policies can be single-use; clone overrides before consuming the implicit slot.
    return consumeReplyTo ? consumeReplyTo({ ...overrides }) : { ...overrides };
}
function chunkTextForPlan(params) {
    const chunks = params.formatting
        ? params.chunker(params.text, params.limit, { formatting: params.formatting })
        : params.chunker(params.text, params.limit);
    return chunks.length === 0 && params.text ? [params.text] : chunks;
}
/**
 * Plans text sends, preserving reply-to policy across chunked delivery units.
 */
export function planOutboundTextMessageUnits(params) {
    const planTextUnit = (text, deliveryPartIndex, chunkedTextFormatting) => {
        const overrides = {
            ...withPlannedReplyTo(params.overrides, params.consumeReplyTo),
            deliveryPartIndex,
        };
        return {
            kind: "text",
            text,
            overrides: chunkedTextFormatting
                ? { ...overrides, formatting: { ...overrides.formatting, ...chunkedTextFormatting } }
                : overrides,
        };
    };
    const withDeliveryTopology = (units) => {
        const deliveryPartCount = units.length;
        // These units are planner-owned until return; finalize them in place rather
        // than cloning every chunk solely to attach the shared fan-out count.
        for (const unit of units) {
            unit.overrides.deliveryPartCount = deliveryPartCount;
        }
        return units;
    };
    if (!params.chunker || params.textLimit === undefined) {
        return withDeliveryTopology([planTextUnit(params.text, 0)]);
    }
    if (params.chunkMode === "newline") {
        const blockChunks = (params.chunkerMode ?? "text") === "markdown"
            ? chunkMarkdownTextWithMode(params.text, params.textLimit, "newline")
            : chunkByParagraph(params.text, params.textLimit);
        if (!blockChunks.length && params.text) {
            blockChunks.push(params.text);
        }
        const units = [];
        for (const blockChunk of blockChunks) {
            const chunks = chunkTextForPlan({
                text: blockChunk,
                limit: params.textLimit,
                chunker: params.chunker,
                formatting: params.formatting,
            });
            for (const chunk of chunks) {
                units.push(planTextUnit(chunk, units.length, params.chunkedTextFormatting));
            }
        }
        return withDeliveryTopology(units);
    }
    return withDeliveryTopology(chunkTextForPlan({
        text: params.text,
        limit: params.textLimit,
        chunker: params.chunker,
        formatting: params.formatting,
    }).map((chunk, index) => planTextUnit(chunk, index, params.chunkedTextFormatting)));
}
/**
 * Plans media sends with a caption only on the leading media unit.
 */
export function planOutboundMediaMessageUnits(params) {
    const deliveryPartCount = params.mediaUrls.length;
    return params.mediaUrls.map((mediaUrl, index) => ({
        kind: "media",
        mediaUrl,
        ...(index === 0 ? { caption: params.caption } : {}),
        overrides: {
            ...withPlannedReplyTo(params.overrides, params.consumeReplyTo),
            deliveryPartIndex: index,
            deliveryPartCount,
        },
    }));
}
