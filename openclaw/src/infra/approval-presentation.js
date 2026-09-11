// Builds the canonical reviewer-safe projection for durable approvals.
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
import { sanitizeApprovalScope } from "./approval-scope.js";
import { resolveExecApprovalCommandDisplay } from "./exec-approval-command-display.js";
import { sanitizeExecApprovalDisplayText, sanitizeExecApprovalWarningText, } from "./exec-approval-text-sanitize.js";
import { PLUGIN_APPROVAL_DESCRIPTION_MAX_LENGTH, PLUGIN_APPROVAL_TITLE_MAX_LENGTH, truncatePluginApprovalDetail, } from "./plugin-approvals.js";
function normalizeDecisionList(decisions) {
    const result = [];
    for (const decision of decisions) {
        if (!result.includes(decision)) {
            result.push(decision);
        }
    }
    if (!result.includes("deny")) {
        result.push("deny");
    }
    return result;
}
function isWithinCodePointLimit(value, maxLength) {
    return Array.from(value).length <= maxLength;
}
function sanitizeOptionalSingleLine(value) {
    const normalized = normalizeOptionalString(value);
    return normalized ? sanitizeExecApprovalDisplayText(normalized) : null;
}
function buildExecApprovalPresentation(params) {
    if (!isRecord(params.request)) {
        return null;
    }
    const request = params.request;
    const { commandText, commandPreview } = resolveExecApprovalCommandDisplay(request);
    if (!commandText.trim()) {
        return null;
    }
    const warningText = typeof request.warningText === "string" && request.warningText.trim()
        ? sanitizeExecApprovalWarningText(request.warningText)
        : null;
    const scope = request.scope ? sanitizeApprovalScope(request.scope) : null;
    return {
        kind: "exec",
        commandText,
        commandPreview,
        warningText,
        host: sanitizeOptionalSingleLine(request.host),
        nodeId: sanitizeOptionalSingleLine(request.nodeId),
        agentId: sanitizeOptionalSingleLine(request.agentId),
        ...(scope ? { scope } : {}),
        allowedDecisions: normalizeDecisionList(params.allowedDecisions),
    };
}
function buildPluginApprovalPresentation(params) {
    if (!isRecord(params.request)) {
        return null;
    }
    const request = params.request;
    const rawTitle = normalizeOptionalString(request.title);
    const rawDescription = normalizeOptionalString(request.description);
    if (!rawTitle || !rawDescription) {
        return null;
    }
    // Plugin text crosses every reviewer surface. Apply the same redaction and
    // spoof-resistant escaping as exec prompts before enforcing wire-size limits.
    const title = sanitizeExecApprovalDisplayText(rawTitle);
    const description = sanitizeExecApprovalWarningText(rawDescription);
    if (!isWithinCodePointLimit(title, PLUGIN_APPROVAL_TITLE_MAX_LENGTH) ||
        !isWithinCodePointLimit(description, PLUGIN_APPROVAL_DESCRIPTION_MAX_LENGTH)) {
        return null;
    }
    const severity = request.severity === "info" || request.severity === "warning" || request.severity === "critical"
        ? request.severity
        : "warning";
    const rawDetail = normalizeOptionalString(request.detail);
    const detail = rawDetail
        ? truncatePluginApprovalDetail(sanitizeExecApprovalWarningText(rawDetail))
        : null;
    const scope = request.scope ? sanitizeApprovalScope(request.scope) : null;
    return {
        kind: "plugin",
        title,
        description,
        ...(detail ? { detail } : {}),
        severity,
        pluginId: sanitizeOptionalSingleLine(request.pluginId),
        toolName: sanitizeOptionalSingleLine(request.toolName),
        agentId: sanitizeOptionalSingleLine(request.agentId),
        ...(scope ? { scope } : {}),
        allowedDecisions: normalizeDecisionList(params.allowedDecisions),
    };
}
function buildSystemAgentApprovalPresentation(params) {
    if (!isRecord(params.request)) {
        return null;
    }
    const request = params.request;
    const title = normalizeOptionalString(request.title);
    const description = normalizeOptionalString(request.description);
    if (!title || !description || !/^[a-f0-9]{64}$/.test(request.proposalHash)) {
        return null;
    }
    return {
        kind: "system-agent",
        title: truncateUtf16Safe(sanitizeExecApprovalDisplayText(title), 80),
        description: truncateUtf16Safe(sanitizeExecApprovalWarningText(description), 512),
        proposalHash: request.proposalHash,
        agentId: sanitizeOptionalSingleLine(request.agentId),
        allowedDecisions: ["allow-once", "deny"],
    };
}
/** Returns the safe cross-surface presentation, or null when no prompt can be rendered. */
export function buildApprovalPresentation(params) {
    if (params.kind === "exec") {
        return buildExecApprovalPresentation(params);
    }
    return params.kind === "plugin"
        ? buildPluginApprovalPresentation(params)
        : buildSystemAgentApprovalPresentation(params);
}
