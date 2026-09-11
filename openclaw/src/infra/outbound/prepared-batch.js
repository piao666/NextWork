import { summarizeOutboundPayloadForTransport } from "./payloads.js";
export const PREPARED_OUTBOUND_BATCH_SCHEMA_VERSION = 1;
/** Captures already-owned content without invoking modifying policy. */
export function createUnmodifiedPreparedOutboundBatch(payloads) {
    return {
        schemaVersion: PREPARED_OUTBOUND_BATCH_SCHEMA_VERSION,
        sourcePayloadCount: payloads.length,
        entries: payloads.map((payload, sourceIndex) => ({
            sourceIndex,
            status: "accepted",
            payload,
            replyHookChanged: false,
            messageHookChanged: false,
            preparedMediaCount: summarizeOutboundPayloadForTransport(payload).mediaUrls.length,
        })),
    };
}
/** Retains terminal legacy cardinality without copying unavailable pre-policy content. */
export function createUnavailablePreparedOutboundBatch(sourcePayloadCount) {
    return {
        schemaVersion: PREPARED_OUTBOUND_BATCH_SCHEMA_VERSION,
        sourcePayloadCount,
        entries: [],
    };
}
export function acceptedPreparedOutboundEntries(batch) {
    return batch.entries.filter((entry) => entry.status === "accepted");
}
export function preparedOutboundSuppressionOutcomes(batch) {
    return batch.entries.flatMap((entry) => entry.status === "suppressed"
        ? [
            {
                index: entry.sourceIndex,
                status: "suppressed",
                reason: entry.reason,
                ...(entry.hookEffect ? { hookEffect: entry.hookEffect } : {}),
            },
        ]
        : []);
}
/** Removes process-local hook details before a prepared batch enters durable custody. */
export function projectPreparedOutboundBatchForStorage(batch) {
    return {
        ...batch,
        entries: batch.entries.map((entry) => {
            if (entry.status !== "suppressed" || !entry.hookEffect) {
                return entry;
            }
            const { hookEffect: _hookEffect, ...stored } = entry;
            return stored;
        }),
    };
}
export function mapPreparedOutboundAcceptedPayloads(batch, payloads) {
    let acceptedIndex = 0;
    const mapped = {
        ...batch,
        entries: batch.entries.map((entry) => {
            if (entry.status !== "accepted") {
                return entry;
            }
            const payload = payloads[acceptedIndex++];
            if (!payload) {
                throw new Error("Prepared outbound payload map lost an accepted entry");
            }
            return { ...entry, payload };
        }),
    };
    if (acceptedIndex !== payloads.length) {
        throw new Error("Prepared outbound payload map received an extra payload");
    }
    return mapped;
}
