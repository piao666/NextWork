// Builds portable APNs payloads for alerts, wakes, and approval lifecycle events.
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
const EXEC_APPROVAL_GENERIC_ALERT_BODY = "Open OpenClaw to review this request.";
const PLUGIN_APPROVAL_ALERT_BODY_MAX_LENGTH = 256;
function toPushMetadata(params) {
    return {
        kind: params.kind,
        nodeId: params.nodeId,
        ts: Date.now(),
        ...(params.reason ? { reason: params.reason } : {}),
    };
}
export function createApnsAlertPayload(params) {
    return {
        aps: {
            alert: {
                title: params.title,
                body: params.body,
            },
            sound: "default",
        },
        openclaw: toPushMetadata({
            kind: "push.test",
            nodeId: params.nodeId,
        }),
    };
}
export function createApnsBackgroundPayload(params) {
    return {
        aps: {
            "content-available": 1,
        },
        openclaw: toPushMetadata({
            kind: "node.wake",
            reason: params.wakeReason ?? "node.invoke",
            nodeId: params.nodeId,
        }),
    };
}
export function resolveExecApprovalAlertBody() {
    return EXEC_APPROVAL_GENERIC_ALERT_BODY;
}
export function createApnsApprovalAlertPayload(params) {
    return {
        aps: {
            alert: {
                title: params.title,
                body: params.body,
            },
            sound: "default",
            category: params.category,
            "content-available": 1,
        },
        openclaw: {
            kind: `${params.kind}.approval.requested`,
            approvalId: params.approvalId,
            gatewayDeviceId: params.gatewayDeviceId,
            ts: Date.now(),
        },
    };
}
export function resolvePluginApprovalAlertBody(description) {
    const body = normalizeOptionalString(description) ?? "";
    if (body.length <= PLUGIN_APPROVAL_ALERT_BODY_MAX_LENGTH) {
        return body;
    }
    return `${truncateUtf16Safe(body, PLUGIN_APPROVAL_ALERT_BODY_MAX_LENGTH - 1).trimEnd()}…`;
}
export function createApnsApprovalResolvedPayload(params) {
    return {
        aps: {
            "content-available": 1,
        },
        openclaw: {
            kind: `${params.kind}.approval.resolved`,
            approvalId: params.approvalId,
            gatewayDeviceId: params.gatewayDeviceId,
            ts: Date.now(),
        },
    };
}
