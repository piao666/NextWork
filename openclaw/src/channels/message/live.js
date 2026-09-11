/**
 * Live channel message state and preview finalization helpers.
 *
 * Tracks draft previews and converts them into finalized message receipts when possible.
 */
import { runBestEffortCleanup } from "../../infra/non-fatal-cleanup.js";
/** Defines a finalizable live-preview adapter while preserving its generic payload/id/edit types. */
export function defineFinalizableLivePreviewAdapter(adapter) {
    return adapter;
}
/** Creates the initial live-message state, optionally seeded with an existing preview receipt. */
export function createLiveMessageState(params) {
    return {
        phase: params?.receipt ? "previewing" : "idle",
        canFinalizeInPlace: params?.canFinalizeInPlace ?? Boolean(params?.receipt),
        ...(params?.receipt ? { receipt: params.receipt } : {}),
        ...(params?.lastRendered ? { lastRendered: params.lastRendered } : {}),
    };
}
/** Marks a live message as finalized and disables further in-place preview edits. */
function markLiveMessageFinalized(state, receipt) {
    return {
        ...state,
        phase: "finalized",
        receipt,
        canFinalizeInPlace: false,
    };
}
/** Creates a receipt for a draft/preview platform message. */
export function createPreviewMessageReceipt(params) {
    const platformMessageId = String(params.id);
    return {
        primaryPlatformMessageId: platformMessageId,
        platformMessageIds: [platformMessageId],
        parts: [
            {
                platformMessageId,
                kind: "preview",
                index: 0,
                ...(params.threadId ? { threadId: params.threadId } : {}),
                ...(params.replyToId ? { replyToId: params.replyToId } : {}),
            },
        ],
        ...(params.threadId ? { threadId: params.threadId } : {}),
        ...(params.replyToId ? { replyToId: params.replyToId } : {}),
        sentAt: params.sentAt ?? Date.now(),
        ...(params.raw === undefined ? {} : { raw: [{ meta: { raw: params.raw } }] }),
    };
}
/** Finalizes a live preview in place when possible, otherwise falls back to normal delivery. */
export async function deliverFinalizableLivePreview(params) {
    let liveState = params.liveState ??
        createLiveMessageState({ canFinalizeInPlace: Boolean(params.draft) });
    if (params.kind !== "final" || !params.draft) {
        const delivered = await params.deliverNormally(params.payload);
        if (delivered === false) {
            return { kind: "normal-skipped", liveState };
        }
        await params.onNormalDelivered?.();
        return { kind: "normal-delivered", liveState };
    }
    const edit = liveState.canFinalizeInPlace ? params.buildFinalEdit(params.payload) : undefined;
    if (edit !== undefined) {
        await params.draft.flush();
        const previewId = params.draft.id();
        if (previewId !== undefined) {
            await params.draft.seal?.();
            let editSucceeded = false;
            try {
                await params.editFinal(previewId, edit);
                editSucceeded = true;
            }
            catch (err) {
                params.logPreviewEditFailure?.(err);
                // Ambiguous preview edit failures can keep the preview as the visible final state.
                const decision = (await params.handlePreviewEditError?.({
                    error: err,
                    id: previewId,
                    edit,
                    payload: params.payload,
                    liveState,
                })) ?? "fallback";
                if (decision === "retain") {
                    const receipt = liveState.receipt ??
                        params.createPreviewReceipt?.(previewId, edit) ??
                        createPreviewMessageReceipt({ id: previewId });
                    liveState = {
                        ...liveState,
                        phase: "previewing",
                        canFinalizeInPlace: true,
                        receipt,
                    };
                    return { kind: "preview-retained", liveState };
                }
            }
            if (editSucceeded) {
                const finalizedId = params.resolveFinalizedId?.(previewId, edit) ?? previewId;
                const receipt = params.createPreviewReceipt?.(finalizedId, edit) ??
                    createPreviewMessageReceipt({ id: finalizedId });
                liveState = markLiveMessageFinalized(liveState, receipt);
                await params.onPreviewFinalized?.(finalizedId, receipt, liveState);
                const supplementalPayload = params.buildSupplementalPayload?.(params.payload);
                if (supplementalPayload !== undefined) {
                    const supplementalDelivered = await params.deliverSupplemental?.(supplementalPayload);
                    if (!params.deliverSupplemental || supplementalDelivered === false) {
                        // A finalized text preview must not silently acknowledge media that never became visible.
                        const fallbackDelivered = await params.deliverNormally(supplementalPayload);
                        if (fallbackDelivered === false) {
                            throw new Error("Live preview supplemental payload was not delivered");
                        }
                    }
                }
                return { kind: "preview-finalized", liveState };
            }
        }
    }
    if (params.draft.discardPending) {
        await params.draft.discardPending();
    }
    else {
        await params.draft.clear();
    }
    liveState = markLiveMessageCancelled(liveState);
    let delivered;
    try {
        const result = await params.deliverNormally(params.payload);
        delivered = result !== false;
        if (delivered) {
            await params.onNormalDelivered?.();
        }
    }
    finally {
        if (delivered) {
            const draft = params.draft;
            await runBestEffortCleanup({
                cleanup: () => draft.clear(),
                onError: () => console.warn("Live preview cleanup failed after delivery; a stale preview may remain"),
            });
        }
    }
    return { kind: delivered ? "normal-delivered" : "normal-skipped", liveState };
}
/** Runs live-preview finalization through an optional adapter, falling back to normal delivery. */
export async function deliverWithFinalizableLivePreviewAdapter(params) {
    if (!params.adapter) {
        const liveState = params.liveState ?? createLiveMessageState();
        const delivered = await params.deliverNormally(params.payload);
        if (delivered === false) {
            return { kind: "normal-skipped", liveState };
        }
        await params.onNormalDelivered?.();
        return { kind: "normal-delivered", liveState };
    }
    return await deliverFinalizableLivePreview({
        kind: params.kind,
        payload: params.payload,
        ...(params.liveState ? { liveState: params.liveState } : {}),
        draft: params.adapter.draft,
        buildFinalEdit: params.adapter.buildFinalEdit,
        editFinal: params.adapter.editFinal,
        ...(params.adapter.resolveFinalizedId
            ? { resolveFinalizedId: params.adapter.resolveFinalizedId }
            : {}),
        deliverNormally: params.deliverNormally,
        ...(params.adapter.createPreviewReceipt
            ? { createPreviewReceipt: params.adapter.createPreviewReceipt }
            : {}),
        ...(params.adapter.onPreviewFinalized
            ? { onPreviewFinalized: params.adapter.onPreviewFinalized }
            : {}),
        ...(params.adapter.buildSupplementalPayload
            ? { buildSupplementalPayload: params.adapter.buildSupplementalPayload }
            : {}),
        ...(params.adapter.deliverSupplemental
            ? { deliverSupplemental: params.adapter.deliverSupplemental }
            : {}),
        ...(params.adapter.handlePreviewEditError
            ? { handlePreviewEditError: params.adapter.handlePreviewEditError }
            : {}),
        ...(params.onNormalDelivered ? { onNormalDelivered: params.onNormalDelivered } : {}),
        ...(params.adapter.logPreviewEditFailure
            ? { logPreviewEditFailure: params.adapter.logPreviewEditFailure }
            : {}),
    });
}
/** Records the latest rendered preview batch and moves the live message into previewing state. */
export function markLiveMessagePreviewUpdated(state, rendered) {
    return {
        ...state,
        phase: "previewing",
        lastRendered: rendered,
    };
}
/** Marks a live message cancelled and prevents later in-place finalization. */
function markLiveMessageCancelled(state) {
    return {
        ...state,
        phase: "cancelled",
        canFinalizeInPlace: false,
    };
}
