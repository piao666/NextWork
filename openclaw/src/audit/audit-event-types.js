export const AUDIT_EVENT_SCHEMA_VERSION = 1;
export const AUDIT_INBOUND_MESSAGE_COMPLETED_REASONS = [
    "fast_abort",
    "plugin_bound_handled",
    "plugin_bound_unavailable",
    "plugin_bound_declined",
    "before_dispatch_handled",
    "acp_dispatch_completed",
    "acp_dispatch_empty",
    "active_run_injected",
];
export const AUDIT_INBOUND_MESSAGE_SKIPPED_REASONS = [
    "duplicate",
    "reply_operation_active",
    "reply_operation_aborted",
    "acp_dispatch_aborted",
];
export const AUDIT_OUTBOUND_MESSAGE_SUPPRESSED_REASONS = [
    "cancelled_by_message_sending_hook",
    "cancelled_by_reply_payload_sending_hook",
    "empty_after_message_sending_hook",
    "empty_after_reply_payload_sending_hook",
    "no_visible_payload",
];
export function isOutboundMessageProgressInput(input) {
    return (input.kind === "message" &&
        input.direction === "outbound" &&
        (input.action === "message.outbound.queued" ||
            input.action === "message.outbound.platform-started"));
}
