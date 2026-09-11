import { resolveApprovalSourceStreamKey } from "./approval-session-audience.js";
import { normalizeControlUiBasePath } from "./control-ui-shared.js";
import { canAccessOperatorApproval } from "./operator-approval-authorization.js";
import { projectOperatorApprovalSnapshot } from "./operator-approval-snapshot.js";
import { expireDueOperatorApprovals, listPendingOperatorApprovals, } from "./operator-approval-store.js";
const MAX_SESSION_APPROVAL_REPLAY = 1000;
function resolveApprovalSourceStreamKeyForRecord(record) {
    return (record.audienceSessionKeys[0] ??
        (record.source.sessionKey
            ? resolveApprovalSourceStreamKey(record.source.sessionKey, record.source.agentId)
            : null));
}
/** Project durable approval truth to exact, explicitly opted-in session audiences. */
export function createOperatorApprovalSessionEventRuntime(params) {
    const controlUiBasePath = normalizeControlUiBasePath(params.controlUiBasePath);
    const now = params.now ?? Date.now;
    const canAccessRecord = (client, record) => canAccessOperatorApproval({
        client,
        binding: { reviewerDeviceIds: record.reviewerDeviceIds },
    });
    const authorizedRecipients = (sessionKey, record) => {
        const subscribed = params.sessionMessageSubscribers.getApprovals(sessionKey);
        if (subscribed.size === 0) {
            return subscribed;
        }
        const recipients = new Set();
        for (const client of params.clients) {
            const connId = client.connId;
            if (!client.invalidated &&
                connId &&
                subscribed.has(connId) &&
                canAccessRecord(client, record)) {
                recipients.add(connId);
            }
        }
        return recipients;
    };
    const publish = (event) => {
        const approval = projectOperatorApprovalSnapshot(event.record, controlUiBasePath);
        if (!approval || event.record.audienceSessionKeys.length === 0) {
            return;
        }
        // The audience walk seeds the fully canonicalized source stream key as its
        // first entry; publish that exact form so parents can correlate the event
        // with a stream key they subscribed to. Raw source aliases (bare "global",
        // "main", unscoped child keys) never reach subscribers.
        const sourceStreamKey = resolveApprovalSourceStreamKeyForRecord(event.record);
        for (const sessionKey of event.record.audienceSessionKeys) {
            const recipients = authorizedRecipients(sessionKey, event.record);
            if (recipients.size === 0) {
                continue;
            }
            const common = {
                sessionKey,
                ...(sourceStreamKey ? { sourceSessionKey: sourceStreamKey } : {}),
                updatedAtMs: event.record.updatedAtMs,
            };
            let payload;
            if (event.phase === "pending") {
                if (approval.status !== "pending") {
                    continue;
                }
                payload = { ...common, phase: "pending", approval };
            }
            else {
                if (approval.status === "pending") {
                    continue;
                }
                payload = { ...common, phase: "terminal", approval };
            }
            params.broadcastToConnIds("session.approval", payload, recipients);
        }
    };
    return {
        publish,
        replay: (sessionKey, client) => {
            const snapshotAtMs = now();
            const expired = expireDueOperatorApprovals({
                nowMs: snapshotAtMs,
                databaseOptions: params.databaseOptions,
            });
            // A replay read can be the first observer after a suspended timer. Emit
            // the durable timeout tombstone before returning the authoritative set.
            for (const record of expired.records) {
                if (params.reconcileTerminal?.(record) !== true) {
                    publish({ phase: "terminal", record });
                }
            }
            const approvals = [];
            const records = listPendingOperatorApprovals({
                audienceSessionKey: sessionKey,
                recordFilter: (record) => canAccessRecord(client, record),
                limit: MAX_SESSION_APPROVAL_REPLAY + 1,
                nowMs: snapshotAtMs,
                databaseOptions: params.databaseOptions,
            });
            const truncated = records.length > MAX_SESSION_APPROVAL_REPLAY;
            for (const record of records) {
                if (approvals.length === MAX_SESSION_APPROVAL_REPLAY) {
                    return { sessionKey, updatedAtMs: snapshotAtMs, approvals, truncated: true };
                }
                const approval = projectOperatorApprovalSnapshot(record, controlUiBasePath);
                if (approval?.status === "pending") {
                    const sourceSessionKey = resolveApprovalSourceStreamKeyForRecord(record);
                    approvals.push({
                        ...approval,
                        ...(sourceSessionKey ? { sourceSessionKey } : {}),
                    });
                }
            }
            return { sessionKey, updatedAtMs: snapshotAtMs, approvals, truncated };
        },
    };
}
