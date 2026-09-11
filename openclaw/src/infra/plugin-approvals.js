// Defines plugin approval request/resolution payloads and actions.
import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
import { summarizeApprovalScope } from "./approval-scope.js";
export const DEFAULT_PLUGIN_APPROVAL_TIMEOUT_MS = 120000;
export const MAX_PLUGIN_APPROVAL_TIMEOUT_MS = 600000;
export const PLUGIN_APPROVAL_TITLE_MAX_LENGTH = 80;
export const PLUGIN_APPROVAL_DESCRIPTION_MAX_LENGTH = 512;
export const PLUGIN_APPROVAL_DETAIL_MAX_LENGTH = 16384;
const PLUGIN_APPROVAL_DETAIL_TRUNCATION_SUFFIX = "…[truncated]";
export const DEFAULT_PLUGIN_APPROVAL_DECISIONS = [
    "allow-once",
    "allow-always",
    "deny",
];
/** Caps reviewer-only plugin detail by Unicode code point without splitting surrogate pairs. */
export function truncatePluginApprovalDetail(value) {
    const contentLimit = PLUGIN_APPROVAL_DETAIL_MAX_LENGTH - Array.from(PLUGIN_APPROVAL_DETAIL_TRUNCATION_SUFFIX).length;
    let codePointCount = 0;
    let contentCodeUnitLength = 0;
    for (const char of value) {
        codePointCount += 1;
        if (codePointCount <= contentLimit) {
            contentCodeUnitLength += char.length;
        }
        if (codePointCount > PLUGIN_APPROVAL_DETAIL_MAX_LENGTH) {
            return `${truncateUtf16Safe(value, contentCodeUnitLength)}${PLUGIN_APPROVAL_DETAIL_TRUNCATION_SUFFIX}`;
        }
    }
    return value;
}
/** Clamp a plugin approval timeout to the supported runtime bounds. */
export function resolvePluginApprovalTimeoutMs(value) {
    const candidate = typeof value === "number" && Number.isFinite(value)
        ? value
        : DEFAULT_PLUGIN_APPROVAL_TIMEOUT_MS;
    return Math.min(MAX_PLUGIN_APPROVAL_TIMEOUT_MS, Math.max(1, Math.floor(candidate)));
}
/** Format an approval decision for user-facing messages. */
export function approvalDecisionLabel(decision) {
    if (decision === "allow-once") {
        return "allowed once";
    }
    if (decision === "allow-always") {
        return "allowed always";
    }
    return "denied";
}
/** Resolve explicit plugin approval decisions or fall back to defaults. */
export function resolvePluginApprovalRequestAllowedDecisions(params) {
    const explicit = [];
    if (Array.isArray(params?.allowedDecisions)) {
        for (const decision of params.allowedDecisions) {
            if ((decision === "allow-once" || decision === "allow-always" || decision === "deny") &&
                !explicit.includes(decision)) {
                explicit.push(decision);
            }
        }
    }
    return explicit.length > 0 ? explicit : DEFAULT_PLUGIN_APPROVAL_DECISIONS;
}
/** Build the pending plugin approval message. */
export function buildPluginApprovalRequestMessage(request, nowMsValue) {
    const lines = [];
    const severity = request.request.severity ?? "warning";
    const icon = severity === "critical" ? "🚨" : severity === "info" ? "ℹ️" : "🛡️";
    lines.push(`${icon} Plugin approval required`);
    lines.push(`Title: ${request.request.title}`);
    // Reviewer-only detail stays off channel messages; channels receive the bounded description.
    lines.push(`Description: ${request.request.description}`);
    if (request.request.scope) {
        lines.push(`Scope: ${summarizeApprovalScope(request.request.scope)}`);
    }
    if (request.request.toolName) {
        lines.push(`Tool: ${request.request.toolName}`);
    }
    if (request.request.pluginId) {
        lines.push(`Plugin: ${request.request.pluginId}`);
    }
    if (request.request.agentId) {
        lines.push(`Agent: ${request.request.agentId}`);
    }
    lines.push(`ID: ${request.id}`);
    const expiresIn = Math.max(0, Math.round((request.expiresAtMs - nowMsValue) / 1000));
    lines.push(`Expires in: ${expiresIn}s`);
    lines.push(`Reply with: /approve ${request.id} ${resolvePluginApprovalRequestAllowedDecisions(request.request).join("|")}`);
    return lines.join("\n");
}
/** Build the plugin approval resolution message. */
export function buildPluginApprovalResolvedMessage(resolved) {
    const base = `✅ Plugin approval ${approvalDecisionLabel(resolved.decision)}.`;
    const by = resolved.resolvedBy ? ` Resolved by ${resolved.resolvedBy}.` : "";
    return `${base}${by} ID: ${resolved.id}`;
}
/** Build the plugin approval expiration message. */
export function buildPluginApprovalExpiredMessage(request) {
    return `⏱️ Plugin approval expired. ID: ${request.id}`;
}
