// Delivery queue storage persists replayable outbound send intents and tracks
// platform-send recovery state in the shared SQLite queue.
import { promoteDeliveryQueueEntryPlatformSend, transitionOwnedDeliveryQueueEntry, } from "../delivery-queue-sqlite-claim.js";
import { commitStagedDeliveryQueueEntryOnceAcrossNamespaces, movePendingDeliveryQueueEntryNamespace, upsertDeliveryQueueEntryOnceAcrossNamespaces, } from "../delivery-queue-sqlite-namespace.js";
import { completeDeliveryQueueEntry, deleteDeliveryQueueEntry, getDeliveryQueueEntryOwners, loadDeliveryQueueEntries, loadDeliveryQueueEntry, reserveDeliveryQueueEntryAttempt, terminalizePendingDeliveryQueueEntry, updateDeliveryQueueEntry, upsertDeliveryQueueEntry, } from "../delivery-queue-sqlite.js";
import { generateSecureUuid } from "../secure-random.js";
import { collectEntrySpoolPaths, releaseSpoolArtifacts } from "./delivery-queue-media-spool.js";
import { DELIVERY_QUEUE_MEDIA_STAGING_QUEUE_NAME, LEGACY_OUTBOUND_DELIVERY_QUEUE_NAME, OUTBOUND_DELIVERY_MIGRATION_QUEUE_NAME, OUTBOUND_DELIVERY_PREPARATION_QUEUE_NAME, OUTBOUND_DELIVERY_QUEUE_NAME, OUTBOUND_LEGACY_PREPARATION_QUEUE_NAME, } from "./delivery-queue-media-staging.js";
import { claimDeliveryPlatformSendAttempt, markOwnedDeliveryPlatformSendDispatched, } from "./delivery-queue-platform-lease.js";
import { StableDeliveryPreparationLostError, } from "./delivery-queue-preparation.js";
import { acceptedPreparedOutboundEntries, createUnmodifiedPreparedOutboundBatch, projectPreparedOutboundBatchForStorage, } from "./prepared-batch.js";
const queuedDeliveryPayloads = (entry) => acceptedPreparedOutboundEntries(entry.preparedBatch).map((prepared) => prepared.payload);
const OUTBOUND_DELIVERY_NAMESPACE_DESCRIPTORS = [
    { queueName: OUTBOUND_DELIVERY_QUEUE_NAME, namespace: "prepared", retired: false },
    { queueName: OUTBOUND_DELIVERY_PREPARATION_QUEUE_NAME, namespace: "preparing", retired: true },
    { queueName: OUTBOUND_DELIVERY_MIGRATION_QUEUE_NAME, namespace: "migration", retired: true },
    {
        queueName: OUTBOUND_LEGACY_PREPARATION_QUEUE_NAME,
        namespace: "legacy-preparing",
        retired: true,
    },
    { queueName: LEGACY_OUTBOUND_DELIVERY_QUEUE_NAME, namespace: "legacy", retired: true },
];
export function findDeliveryIntentOwner(id, stateDir) {
    const owners = getDeliveryQueueEntryOwners(OUTBOUND_DELIVERY_NAMESPACE_DESCRIPTORS.map(({ queueName }) => queueName), id, stateDir);
    for (const descriptor of OUTBOUND_DELIVERY_NAMESPACE_DESCRIPTORS) {
        const owner = owners.get(descriptor.queueName);
        if (owner) {
            return { ...descriptor, ...owner };
        }
    }
    return null;
}
function preparedBatchFromLowLevelInput(params) {
    if (params.preparedBatch) {
        return params.preparedBatch;
    }
    if (!params.payloads) {
        throw new Error("Delivery queue entry requires a prepared payload batch");
    }
    return createUnmodifiedPreparedOutboundBatch(params.payloads);
}
function createQueuedDelivery(params, id, retainOnFailure) {
    return {
        id,
        enqueuedAt: Date.now(),
        channel: params.channel,
        to: params.to,
        accountId: params.accountId,
        queuePolicy: params.queuePolicy,
        requireUnknownSendReconciliation: params.requireUnknownSendReconciliation,
        ...(params.initialProducerClaim ??
            (params.requiresProducerClaim === true ? { requiresProducerClaim: true } : {})),
        preparedBatch: projectPreparedOutboundBatchForStorage(preparedBatchFromLowLevelInput(params)),
        renderedBatchPlan: params.renderedBatchPlan,
        threadId: params.threadId,
        reply: params.reply,
        formatting: params.formatting,
        identity: params.identity,
        bestEffort: params.bestEffort,
        gifPlayback: params.gifPlayback,
        forceDocument: params.forceDocument,
        silent: params.silent,
        mirror: params.mirror,
        session: params.session,
        gatewayClientScopes: params.gatewayClientScopes,
        preparedMessageId: params.preparedMessageId,
        deliveryCompletion: params.deliveryCompletion,
        completionRetention: params.completionRetention,
        ...(retainOnFailure ? { retainOnFailure: true } : {}),
        legacyUnknownSendReconciliation: params.legacyUnknownSendReconciliation,
        legacyPreparedContentUnavailable: params.legacyPreparedContentUnavailable,
        maxRetries: params.maxRetries,
        retryCount: 0,
        attemptCount: 0,
    };
}
/** Persist a delivery entry before attempting send. Returns the entry ID. */
export async function enqueueDelivery(params, stateDir, mediaStageId) {
    const id = generateSecureUuid();
    const entry = createQueuedDelivery(params, id, params.deliveryCompletion !== undefined || params.completionRetention !== undefined);
    if (mediaStageId) {
        const result = commitStagedDeliveryQueueEntryOnceAcrossNamespaces({
            queueName: OUTBOUND_DELIVERY_QUEUE_NAME,
            entry,
            stagingId: mediaStageId,
            stagingQueueName: DELIVERY_QUEUE_MEDIA_STAGING_QUEUE_NAME,
            conflictQueueNames: [],
            stateDir,
        });
        if (result === "missing") {
            throw new Error(`Delivery queue media stage expired before enqueue: ${mediaStageId}`);
        }
        if (result === "existing") {
            throw new Error(`Delivery queue entry already exists: ${OUTBOUND_DELIVERY_QUEUE_NAME}/${id}`);
        }
    }
    else {
        upsertDeliveryQueueEntry({
            queueName: OUTBOUND_DELIVERY_QUEUE_NAME,
            entry,
            stateDir,
        });
    }
    return id;
}
/** Inserts one stable queue id without replacing prior pending or completed ownership. */
export async function enqueueDeliveryOnce(params, id, stateDir, mediaStageId) {
    const normalizedId = id.trim();
    if (!normalizedId) {
        throw new Error("Stable delivery queue id is required");
    }
    const entry = createQueuedDelivery(params, normalizedId, true);
    const created = mediaStageId
        ? (() => {
            const result = commitStagedDeliveryQueueEntryOnceAcrossNamespaces({
                queueName: OUTBOUND_DELIVERY_QUEUE_NAME,
                entry,
                stagingId: mediaStageId,
                stagingQueueName: DELIVERY_QUEUE_MEDIA_STAGING_QUEUE_NAME,
                conflictQueueNames: [
                    OUTBOUND_DELIVERY_MIGRATION_QUEUE_NAME,
                    OUTBOUND_DELIVERY_PREPARATION_QUEUE_NAME,
                    OUTBOUND_LEGACY_PREPARATION_QUEUE_NAME,
                    LEGACY_OUTBOUND_DELIVERY_QUEUE_NAME,
                ],
                stateDir,
            });
            if (result === "missing") {
                throw new Error(`Delivery queue media stage expired before enqueue: ${mediaStageId}`);
            }
            return result === "created";
        })()
        : upsertDeliveryQueueEntryOnceAcrossNamespaces({
            queueName: OUTBOUND_DELIVERY_QUEUE_NAME,
            conflictQueueNames: [
                OUTBOUND_DELIVERY_MIGRATION_QUEUE_NAME,
                OUTBOUND_DELIVERY_PREPARATION_QUEUE_NAME,
                OUTBOUND_LEGACY_PREPARATION_QUEUE_NAME,
                LEGACY_OUTBOUND_DELIVERY_QUEUE_NAME,
            ],
            entry,
            stateDir,
        });
    return { id: normalizedId, created };
}
/** Atomically replaces a payload-free stable preparation owner with prepared custody. */
export async function enqueuePreparedDeliveryOnce(params, id, preparation, stateDir, mediaStageId) {
    const normalizedId = id.trim();
    if (!normalizedId || normalizedId !== preparation.id) {
        throw new Error("Stable delivery preparation id is invalid");
    }
    const entry = createQueuedDelivery(params, normalizedId, true);
    const result = movePendingDeliveryQueueEntryNamespace({
        sourceQueueName: OUTBOUND_DELIVERY_PREPARATION_QUEUE_NAME,
        destinationQueueName: OUTBOUND_DELIVERY_QUEUE_NAME,
        conflictQueueNames: [
            OUTBOUND_DELIVERY_MIGRATION_QUEUE_NAME,
            OUTBOUND_LEGACY_PREPARATION_QUEUE_NAME,
            LEGACY_OUTBOUND_DELIVERY_QUEUE_NAME,
        ],
        expectedSourceEntry: preparation,
        destinationEntry: entry,
        ...(mediaStageId
            ? {
                stagingQueueName: DELIVERY_QUEUE_MEDIA_STAGING_QUEUE_NAME,
                stagingId: mediaStageId,
            }
            : {}),
        stateDir,
    });
    if (result === "staging-missing") {
        throw new Error(`Delivery queue media stage expired before enqueue: ${mediaStageId}`);
    }
    if (result !== "moved") {
        throw new StableDeliveryPreparationLostError(normalizedId);
    }
    return { id: normalizedId, created: true };
}
const lostPlatformClaim = (id) => new Error(`Delivery platform claim was lost: ${id}`);
/** Remove a successfully delivered entry, or retain its producer-owned receipt. */
export async function ackDelivery(id, stateDir, options) {
    // Read the media references before the row goes, then unlink only after the
    // delete commits. A crash in between leaves an orphan for the retention sweep;
    // unlinking first could strip media from a row that still has to replay.
    let spoolPaths = [];
    const settle = (current) => {
        spoolPaths = current ? collectEntrySpoolPaths(queuedDeliveryPayloads(current), stateDir) : [];
        if (current?.completionRetention && options?.suppressCompletionReceipt !== true) {
            completeDeliveryQueueEntry(OUTBOUND_DELIVERY_QUEUE_NAME, id, stateDir);
        }
        else {
            deleteDeliveryQueueEntry(OUTBOUND_DELIVERY_QUEUE_NAME, id, stateDir);
        }
    };
    if (options && "expectedPlatformSendAttemptId" in options) {
        const settled = transitionOwnedDeliveryQueueEntry({
            queueName: OUTBOUND_DELIVERY_QUEUE_NAME,
            id,
            stateDir,
            platformSendAttemptId: options.expectedPlatformSendAttemptId ?? null,
        }, (entry) => settle(entry));
        if (!settled) {
            throw lostPlatformClaim(id);
        }
    }
    else {
        settle(loadDeliveryQueueEntry(OUTBOUND_DELIVERY_QUEUE_NAME, id, stateDir));
    }
    if (!options?.retainSpoolArtifacts) {
        await releaseSpoolArtifacts(spoolPaths, stateDir);
    }
}
/** Update a queue entry after a failed delivery attempt. */
export async function failDelivery(id, error, stateDir, expectedPlatformSendAttemptId) {
    updateQueuedDelivery(id, stateDir, (entry) => ({
        ...entry,
        retryCount: entry.retryCount + 1,
        lastAttemptAt: Date.now(),
        lastError: error,
        // The failed attempt has settled. Keep platform evidence for recovery,
        // but release the live owner so another process can reconcile or retry.
        availableAt: undefined,
        producerClaimId: undefined,
        recoveryState: entry.recoveryState === "producer_claimed" ? undefined : entry.recoveryState,
    }), expectedPlatformSendAttemptId);
}
/** Record a failed attempt whose retry provably cannot duplicate a recipient-visible send. */
export async function failDeliveryBeforePlatformSend(id, error, stateDir, expectedPlatformSendAttemptId) {
    updateQueuedDelivery(id, stateDir, (entry) => ({
        ...entry,
        retryCount: entry.retryCount + 1,
        lastAttemptAt: Date.now(),
        lastError: error,
        // Clear both fields together; retaining either would preserve false send evidence.
        availableAt: undefined,
        producerClaimId: undefined,
        platformSendAttemptId: undefined,
        platformSendStartedAt: undefined,
        recoveryState: undefined,
    }), expectedPlatformSendAttemptId);
}
/** Record a failed attempt without losing evidence that platform delivery may have completed. */
export async function failDeliveryAfterPlatformSend(id, error, stateDir, expectedPlatformSendAttemptId) {
    updateQueuedDelivery(id, stateDir, (entry) => ({
        ...entry,
        retryCount: entry.retryCount + 1,
        lastAttemptAt: Date.now(),
        lastError: error,
        availableAt: undefined,
        producerClaimId: undefined,
        platformSendStartedAt: entry.platformSendStartedAt ?? Date.now(),
        recoveryState: "unknown_after_send",
    }), expectedPlatformSendAttemptId);
}
export { claimDeliveryPlatformSendAttempt } from "./delivery-queue-platform-lease.js";
/** Reserve one durable delivery call before invoking the provider path. */
export async function reserveDeliveryAttempt(id, maxAttempts, stateDir, expectedPlatformSendAttemptId) {
    return reserveDeliveryQueueEntryAttempt({
        queueName: OUTBOUND_DELIVERY_QUEUE_NAME,
        id,
        maxAttempts,
        stateDir,
        ...(expectedPlatformSendAttemptId ? { expectedPlatformSendAttemptId } : {}),
    });
}
function updateQueuedDelivery(id, stateDir, update, expectedPlatformSendAttemptId) {
    if (expectedPlatformSendAttemptId !== undefined) {
        const updated = transitionOwnedDeliveryQueueEntry({
            queueName: OUTBOUND_DELIVERY_QUEUE_NAME,
            id,
            stateDir,
            platformSendAttemptId: expectedPlatformSendAttemptId,
        }, () => {
            updateDeliveryQueueEntry(OUTBOUND_DELIVERY_QUEUE_NAME, id, stateDir, (entry) => update(entry));
        });
        if (!updated) {
            throw lostPlatformClaim(id);
        }
        return;
    }
    updateDeliveryQueueEntry(OUTBOUND_DELIVERY_QUEUE_NAME, id, stateDir, (entry) => update(entry));
}
export async function markDeliveryPlatformSendAttemptStarted(id, stateDir, route, producerClaimId) {
    if (producerClaimId) {
        const promoted = promoteDeliveryQueueEntryPlatformSend({
            queueName: OUTBOUND_DELIVERY_QUEUE_NAME,
            id,
            claimId: producerClaimId,
            stateDir,
            route,
        });
        if (!promoted) {
            throw new Error(`Delivery platform claim was lost: ${id}`);
        }
        return;
    }
    updateQueuedDelivery(id, stateDir, (entry) => ({
        ...entry,
        availableAt: undefined,
        producerClaimId: undefined,
        platformSendStartedAt: entry.platformSendStartedAt ?? Date.now(),
        ...(route && "replyToId" in route ? { effectiveReplyToId: route.replyToId ?? null } : {}),
        recoveryState: "send_attempt_started",
    }));
}
/** Refresh the attempt timestamp before recipient-visible or finalizing platform I/O. */
export async function markDeliveryPlatformSendDispatched(id, stateDir, route, expectedPlatformSendAttemptId) {
    if (typeof expectedPlatformSendAttemptId === "string") {
        markOwnedDeliveryPlatformSendDispatched(id, stateDir, route, expectedPlatformSendAttemptId);
        return;
    }
    updateQueuedDelivery(id, stateDir, (entry) => ({
        ...entry,
        availableAt: undefined,
        producerClaimId: undefined,
        platformSendStartedAt: Date.now(),
        ...(route && "replyToId" in route ? { effectiveReplyToId: route.replyToId ?? null } : {}),
        // A later batch send must not erase concrete evidence from an earlier result;
        // recovery could otherwise replay the whole batch and duplicate that delivery.
        recoveryState: entry.recoveryState === "unknown_after_send" ? entry.recoveryState : "send_attempt_started",
    }), expectedPlatformSendAttemptId);
}
export async function markDeliveryPlatformOutcomeUnknown(id, stateDir, expectedPlatformSendAttemptId) {
    updateQueuedDelivery(id, stateDir, (entry) => ({
        ...entry,
        // An explicit live producer keeps its exact lease through the ambiguous
        // outcome so recovery cannot race its remaining cleanup.
        availableAt: expectedPlatformSendAttemptId &&
            entry.requiresProducerClaim === true &&
            entry.platformSendAttemptId === expectedPlatformSendAttemptId
            ? entry.availableAt
            : undefined,
        producerClaimId: undefined,
        platformSendStartedAt: entry.platformSendStartedAt ?? Date.now(),
        recoveryState: "unknown_after_send",
    }), expectedPlatformSendAttemptId);
}
/** Load a single pending delivery entry by ID from the queue directory. */
export const loadPendingDelivery = async (id, stateDir) => loadDeliveryQueueEntry(OUTBOUND_DELIVERY_QUEUE_NAME, id, stateDir);
/** Failed settlement retains owner metadata, but is never eligible for sending. */
export async function loadUnfinishedDeliveries(stateDir) {
    return loadDeliveryQueueEntries(OUTBOUND_DELIVERY_QUEUE_NAME, stateDir, "unfinished"); // SAFETY: Pending and unfinished rows in this namespace retain the prepared payload.
}
export async function loadUnfinishedDelivery(id, stateDir) {
    return loadDeliveryQueueEntry(OUTBOUND_DELIVERY_QUEUE_NAME, id, stateDir, "unfinished"); // SAFETY: Pending and unfinished rows in this namespace retain the prepared payload.
}
export function hasActiveDeliveryOwner(entry, now) {
    return ((typeof entry.completionRetention === "object" ||
        entry.completionRetention === "permanent" ||
        entry.requiresProducerClaim === true) &&
        (entry.recoveryState === "producer_claimed" ||
            ((entry.recoveryState === "send_attempt_started" ||
                entry.recoveryState === "unknown_after_send") &&
                entry.requiresProducerClaim === true)) &&
        typeof entry.availableAt === "number" &&
        entry.availableAt > now);
}
/** Close send custody before awaiting an owner projection; retain its restart work. */
export async function stageDeliveryFailureSettlement(entry, settlement, stateDir, claimedAttemptId) {
    if (entry.settlement) {
        const current = loadDeliveryQueueEntry(OUTBOUND_DELIVERY_QUEUE_NAME, entry.id, stateDir, "unfinished");
        return current && JSON.stringify(current) === JSON.stringify(entry)
            ? current // SAFETY: Exact serialized equality with the typed entry preserves its shape.
            : undefined;
    }
    const reclaim = entry.recoveryState === "producer_claimed" && claimedAttemptId === undefined;
    const attemptId = reclaim
        ? await claimDeliveryPlatformSendAttempt(entry.id, stateDir)
        : (claimedAttemptId ?? entry.platformSendAttemptId ?? null);
    if (reclaim && !attemptId) {
        return undefined;
    }
    let staged;
    transitionOwnedDeliveryQueueEntry({
        queueName: OUTBOUND_DELIVERY_QUEUE_NAME,
        id: entry.id,
        stateDir,
        platformSendAttemptId: attemptId ?? null,
    }, (current) => {
        // A platform owner may renew after the scan snapshot. Only an explicitly
        // held/reclaimed claim may settle an active lease; reread under the CAS lock.
        if (!reclaim &&
            claimedAttemptId === undefined &&
            hasActiveDeliveryOwner(current, Date.now())) {
            return;
        }
        // SAFETY: The owned pending row is in the prepared outbound namespace, before terminal compaction.
        staged = { ...current, recoveryState: "settlement_pending", settlement };
        upsertDeliveryQueueEntry({
            queueName: OUTBOUND_DELIVERY_QUEUE_NAME,
            entry: staged,
            stateDir,
            status: "failed",
            updatePendingOnly: true,
        });
    });
    return staged;
}
/** Only the exact unfinished settlement may compact and publish its terminal facts. */
export function finalizeDeliveryFailureSettlement(entry, stateDir) {
    return (terminalizePendingDeliveryQueueEntry({
        queueName: OUTBOUND_DELIVERY_QUEUE_NAME,
        id: entry.id,
        entry,
        stateDir,
        expectedStatus: "failed",
    }).status === "terminalized");
}
/** One-time migration inventory; normal recovery never reads the legacy namespace. */
export function loadLegacyPendingDeliveries(stateDir) {
    return loadDeliveryQueueEntries(LEGACY_OUTBOUND_DELIVERY_QUEUE_NAME, stateDir);
}
/** Prepared legacy rows awaiting media staging and canonical publication. */
export function loadPendingDeliveryMigrations(stateDir) {
    return loadDeliveryQueueEntries(OUTBOUND_DELIVERY_MIGRATION_QUEUE_NAME, stateDir);
}
/** Claimed pre-D4 rows whose modifying policy has not safely published yet. */
export function loadPendingLegacyDeliveryPreparations(stateDir) {
    return loadDeliveryQueueEntries(OUTBOUND_LEGACY_PREPARATION_QUEUE_NAME, stateDir);
}
/** Move a queue entry out of the pending retry set. */
export async function moveToFailed(id, stateDir, expectedPlatformSendAttemptId) {
    const entry = await loadPendingDelivery(id, stateDir);
    if (!entry) {
        throw new Error(`No pending outbound delivery queue entry ${id}`);
    }
    const result = await failPendingDelivery({
        id,
        entry,
        retainSpoolArtifacts: true,
        ...(expectedPlatformSendAttemptId !== undefined ? { expectedPlatformSendAttemptId } : {}),
    }, stateDir);
    if (result.status !== "failed") {
        throw lostPlatformClaim(id);
    }
    return collectEntrySpoolPaths(queuedDeliveryPayloads(entry), stateDir);
}
/** Conditionally dead-letter a freshly re-read pending entry without a claimed state. */
export async function failPendingDelivery(params, stateDir) {
    let terminalized = false;
    const terminalize = () => {
        terminalized =
            terminalizePendingDeliveryQueueEntry({
                queueName: OUTBOUND_DELIVERY_QUEUE_NAME,
                id: params.id,
                entry: params.entry,
                stateDir,
            }).status === "terminalized";
    };
    if (params.expectedPlatformSendAttemptId !== undefined) {
        transitionOwnedDeliveryQueueEntry({
            queueName: OUTBOUND_DELIVERY_QUEUE_NAME,
            id: params.id,
            stateDir,
            platformSendAttemptId: params.expectedPlatformSendAttemptId,
        }, terminalize);
    }
    else {
        terminalize();
    }
    if (terminalized) {
        if (params.retainSpoolArtifacts !== true) {
            await releaseSpoolArtifacts(collectEntrySpoolPaths(queuedDeliveryPayloads(params.entry), stateDir), stateDir);
        }
        return { status: "failed" };
    }
    return { status: "not_pending" };
}
