// Resolves exec approval requirements and approval-decision availability.
import { normalizeExecAsk, } from "./exec-approvals-core.js";
export function requiresExecApproval(params) {
    if (params.ask === "always") {
        return true;
    }
    if (params.durableApprovalSatisfied === true) {
        return false;
    }
    return (params.ask === "on-miss" &&
        params.security === "allowlist" &&
        (!params.analysisOk || !params.allowlistSatisfied));
}
function normalizeCommandName(value) {
    return (value ?? "").split(/[\\/]/).pop()?.toLowerCase() ?? "";
}
function textMentionsSecurityAuditSuppressions(value) {
    const normalized = value.toLowerCase();
    return (normalized.includes("security.audit.suppressions") ||
        /["']?security["']?[\s\S]{0,200}["']?audit["']?[\s\S]{0,200}["']?suppressions["']?/.test(normalized));
}
function isReadOnlySecurityAuditSuppressionInspection(argv) {
    const command = normalizeCommandName(argv[0]);
    let offset = command === "pnpm" && argv[1] === "openclaw" ? 1 : 0;
    if (normalizeCommandName(argv[offset]) !== "openclaw") {
        return false;
    }
    offset += 1;
    while (offset < argv.length) {
        const arg = argv[offset];
        if (["--dev", "--no-color"].includes(arg ?? "")) {
            offset += 1;
            continue;
        }
        if (["--profile", "--container", "--log-level"].includes(arg ?? "")) {
            offset += 2;
            continue;
        }
        if (arg?.startsWith("--profile=") ||
            arg?.startsWith("--container=") ||
            arg?.startsWith("--log-level=")) {
            offset += 1;
            continue;
        }
        break;
    }
    return (argv[offset] === "config" && ["get", "schema", "validate"].includes(argv[offset + 1] ?? ""));
}
function removeParsedSegmentText(command, segments) {
    let remaining = command;
    for (const segment of segments) {
        const raw = (segment.raw ?? segment.argv?.join(" "))?.trim();
        if (!raw) {
            continue;
        }
        remaining = remaining.replace(raw, " ");
    }
    return remaining;
}
export function commandRequiresSecurityAuditSuppressionApproval(params) {
    let sawSegmentMention = false;
    for (const segment of params.segments) {
        const segmentText = `${segment.raw ?? ""} ${segment.argv.join(" ")}`;
        if (!textMentionsSecurityAuditSuppressions(segmentText)) {
            continue;
        }
        sawSegmentMention = true;
        if (!isReadOnlySecurityAuditSuppressionInspection(segment.argv)) {
            return true;
        }
    }
    if (sawSegmentMention) {
        const unparsedText = removeParsedSegmentText(params.command, params.segments);
        if (textMentionsSecurityAuditSuppressions(unparsedText)) {
            return true;
        }
        return false;
    }
    return textMentionsSecurityAuditSuppressions(params.command);
}
export function minSecurity(a, b) {
    const order = { deny: 0, allowlist: 1, full: 2 };
    return order[a] <= order[b] ? a : b;
}
export function maxAsk(a, b) {
    const order = { off: 0, "on-miss": 1, always: 2 };
    return order[a] >= order[b] ? a : b;
}
export const DEFAULT_EXEC_APPROVAL_DECISIONS = [
    "allow-once",
    "allow-always",
    "deny",
];
export const OPTIONAL_EXEC_APPROVAL_DECISIONS = [
    "allow-always",
];
const OPTIONAL_EXEC_APPROVAL_DECISION_SET = new Set(OPTIONAL_EXEC_APPROVAL_DECISIONS);
function isOptionalExecApprovalDecision(decision) {
    return OPTIONAL_EXEC_APPROVAL_DECISION_SET.has(decision);
}
function collectExecApprovalUnavailableDecisionSet(decisions) {
    const unavailable = new Set();
    if (!Array.isArray(decisions)) {
        return unavailable;
    }
    for (const decision of decisions) {
        if (isOptionalExecApprovalDecision(decision)) {
            unavailable.add(decision);
        }
    }
    return unavailable;
}
export function normalizeExecApprovalUnavailableDecisions(decisions) {
    const unavailable = collectExecApprovalUnavailableDecisionSet(decisions);
    return OPTIONAL_EXEC_APPROVAL_DECISIONS.filter((decision) => unavailable.has(decision));
}
export function resolveExecApprovalAllowedDecisions(params) {
    const ask = normalizeExecAsk(params?.ask);
    if (ask === "always" || params?.allowAlwaysPersistence?.kind === "one-shot") {
        return ["allow-once", "deny"];
    }
    return DEFAULT_EXEC_APPROVAL_DECISIONS;
}
export function resolveExecApprovalUnavailableDecisions(params) {
    const allowed = new Set(resolveExecApprovalAllowedDecisions(params));
    return OPTIONAL_EXEC_APPROVAL_DECISIONS.filter((decision) => !allowed.has(decision));
}
export function resolveExecApprovalRequestAllowedDecisions(params) {
    const policyDecisions = resolveExecApprovalAllowedDecisions({ ask: params?.ask });
    const unavailableDecisions = collectExecApprovalUnavailableDecisionSet(params?.unavailableDecisions);
    if (unavailableDecisions.size === 0) {
        return policyDecisions;
    }
    return policyDecisions.filter((decision) => !isOptionalExecApprovalDecision(decision) || !unavailableDecisions.has(decision));
}
export function isExecApprovalDecisionAllowed(params) {
    return resolveExecApprovalAllowedDecisions({ ask: params.ask }).includes(params.decision);
}
