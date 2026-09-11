import { expectDefined } from "@openclaw/normalization-core";
import { normalizeOptionalLowercaseString, normalizeOptionalString, } from "@openclaw/normalization-core/string-coerce";
import { isWellFormedApprovalId } from "../../packages/gateway-protocol/src/schema/approval-id.js";
import { formatHumanList } from "../shared/human-list.js";
// Builds reply payloads for exec approval prompts and outcomes.
import { formatFencedCodeBlock } from "../shared/markdown-code.js";
import { formatApprovalDisplayPath } from "./approval-display-paths.js";
import { summarizeApprovalScope } from "./approval-scope.js";
import { describeNativeExecApprovalClientSetup, listNativeExecApprovalClientLabels, supportsNativeExecApprovalClient, } from "./exec-approval-surface.js";
import { resolveExecApprovalAllowedDecisions, } from "./exec-approvals.js";
function resolveNativeExecApprovalClientList(params) {
    return formatHumanList(listNativeExecApprovalClientLabels({
        excludeChannel: params?.excludeChannel,
    }));
}
function buildGenericNativeExecApprovalFallbackText(params) {
    const clients = resolveNativeExecApprovalClientList({
        excludeChannel: params?.excludeChannel,
    });
    let manualRecovery = "Print the Control UI URL with `openclaw dashboard --no-open`, open it in a browser, then use the approval inbox.";
    if (params?.host === "node") {
        const nodeId = normalizeOptionalString(params.nodeId) ?? "<id|name|ip>";
        manualRecovery += ` Inspect the node's effective exec policy with \`openclaw approvals get --node ${nodeId}\`.`;
    }
    return clients
        ? `Approve it from the Web UI or terminal UI, or enable a native chat approval client such as ${clients}. ${manualRecovery} If those accounts already know your owner ID via allowFrom or owner config, OpenClaw can often infer approvers automatically.`
        : `Approve it from the Web UI or terminal UI. ${manualRecovery}`;
}
function resolveAllowedDecisions(params) {
    return params.allowedDecisions ?? resolveExecApprovalAllowedDecisions({ ask: params.ask });
}
function buildApprovalCommandFence(descriptors) {
    if (descriptors.length === 0) {
        return null;
    }
    return formatFencedCodeBlock(descriptors.map((descriptor) => descriptor.command).join("\n"), "txt");
}
export function buildExecApprovalCommandText(params) {
    return `/approve ${params.approvalCommandId} ${params.decision}`;
}
function buildApprovalActionDescriptors(approvalCommandId, allowedDecisions) {
    const descriptors = [];
    const buildDescriptor = (descriptor) => {
        return {
            ...descriptor,
            command: buildExecApprovalCommandText({
                approvalCommandId,
                decision: descriptor.decision,
            }),
        };
    };
    if (allowedDecisions.includes("allow-once")) {
        descriptors.push(buildDescriptor({
            decision: "allow-once",
            label: "Allow Once",
            style: "success",
        }));
    }
    if (allowedDecisions.includes("allow-always")) {
        descriptors.push(buildDescriptor({
            decision: "allow-always",
            label: "Allow Always",
            style: "primary",
        }));
    }
    if (allowedDecisions.includes("deny")) {
        descriptors.push(buildDescriptor({
            decision: "deny",
            label: "Deny",
            style: "danger",
        }));
    }
    return descriptors;
}
export function buildExecApprovalActionDescriptors(params) {
    const approvalCommandId = params.approvalCommandId.trim();
    return approvalCommandId
        ? buildApprovalActionDescriptors(approvalCommandId, resolveAllowedDecisions(params))
        : [];
}
/** Build approval descriptors with explicit owner-aware typed actions. */
export function buildTypedApprovalActionDescriptors(params) {
    const approvalId = params.approvalCommandId;
    if (!isWellFormedApprovalId(approvalId)) {
        return [];
    }
    return buildApprovalActionDescriptors(approvalId, resolveAllowedDecisions(params)).map((descriptor) => {
        return {
            decision: descriptor.decision,
            label: descriptor.label,
            style: descriptor.style,
            command: descriptor.command,
            action: {
                type: "approval",
                approvalId,
                approvalKind: params.approvalKind,
                decision: descriptor.decision,
            },
        };
    });
}
function buildApprovalPresentationButtons(descriptors) {
    return descriptors.map((descriptor) => {
        const action = descriptor.action ??
            { type: "command", command: descriptor.command };
        return {
            label: descriptor.label,
            action,
            ...(descriptor.action ? {} : { value: descriptor.command }),
            style: descriptor.style,
        };
    });
}
/** Build portable approval controls from decision descriptors. */
export function buildApprovalPresentationFromActionDescriptors(actions) {
    const buttons = buildApprovalPresentationButtons(actions);
    return buttons.length > 0 ? { blocks: [{ type: "buttons", buttons }] } : undefined;
}
/** Build the shipped command-backed portable approval controls. */
export function buildApprovalButtonPresentation(params) {
    return buildApprovalPresentationFromActionDescriptors(buildExecApprovalActionDescriptors({
        approvalCommandId: params.approvalId,
        ask: params.ask,
        allowedDecisions: params.allowedDecisions,
    }));
}
/** Build portable approval controls with explicit owner-aware typed actions. */
export function buildTypedApprovalPresentation(params) {
    return buildApprovalPresentationFromActionDescriptors(buildTypedApprovalActionDescriptors({
        approvalCommandId: params.approvalId,
        approvalKind: params.approvalKind,
        ask: params.ask,
        allowedDecisions: params.allowedDecisions,
    }));
}
/** Build the shipped command-backed exec-approval presentation. */
export function buildExecApprovalPresentation(params) {
    return buildApprovalButtonPresentation({
        approvalId: params.approvalCommandId,
        ask: params.ask,
        allowedDecisions: params.allowedDecisions,
    });
}
/** Build an exec-approval presentation with canonical typed decision actions. */
export function buildTypedExecApprovalPresentation(params) {
    return buildTypedApprovalPresentation({
        approvalId: params.approvalCommandId,
        approvalKind: "exec",
        ask: params.ask,
        allowedDecisions: params.allowedDecisions,
    });
}
export function getExecApprovalApproverDmNoticeText() {
    return "Approval required. I sent approval DMs to the approvers for this account.";
}
export function parseExecApprovalCommandText(raw) {
    const trimmed = raw.trim();
    const match = trimmed.match(/^\/?approve(?:@[^\s]+)?\s+([A-Za-z0-9][A-Za-z0-9._:-]*)\s+(allow-once|allow-always|always|deny)\b/i);
    if (!match) {
        return null;
    }
    const rawDecision = normalizeOptionalLowercaseString(match[2]) ?? "";
    return {
        approvalId: expectDefined(match[1], "exec approval reply regex capture 1"),
        decision: rawDecision === "always" ? "allow-always" : rawDecision,
    };
}
export function formatExecApprovalExpiresIn(expiresAtMs, nowMs) {
    const totalSeconds = Math.max(0, Math.round((expiresAtMs - nowMs) / 1000));
    if (totalSeconds < 60) {
        return `${totalSeconds}s`;
    }
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    const parts = [];
    if (hours > 0) {
        parts.push(`${hours}h`);
    }
    if (minutes > 0) {
        parts.push(`${minutes}m`);
    }
    if (hours === 0 && minutes < 5 && seconds > 0) {
        parts.push(`${seconds}s`);
    }
    return parts.join(" ");
}
export function getExecApprovalReplyMetadata(payload) {
    const channelData = payload.channelData;
    if (!channelData || typeof channelData !== "object" || Array.isArray(channelData)) {
        return null;
    }
    const execApproval = channelData.execApproval;
    if (!execApproval || typeof execApproval !== "object" || Array.isArray(execApproval)) {
        return null;
    }
    const record = execApproval;
    const approvalId = normalizeOptionalString(record.approvalId) ?? "";
    const approvalSlug = normalizeOptionalString(record.approvalSlug) ?? "";
    if (!approvalId || !approvalSlug) {
        return null;
    }
    const approvalKind = record.approvalKind === "plugin" ? "plugin" : "exec";
    const allowedDecisions = Array.isArray(record.allowedDecisions)
        ? record.allowedDecisions.filter((value) => value === "allow-once" || value === "allow-always" || value === "deny")
        : undefined;
    const agentId = normalizeOptionalString(record.agentId);
    const sessionKey = normalizeOptionalString(record.sessionKey);
    return {
        approvalId,
        approvalSlug,
        approvalKind,
        agentId,
        allowedDecisions,
        sessionKey,
    };
}
export function buildExecApprovalPendingReplyPayload(params) {
    const approvalCommandId = params.approvalCommandId?.trim() || params.approvalSlug;
    const allowedDecisions = resolveAllowedDecisions(params);
    const descriptors = buildExecApprovalActionDescriptors({
        approvalCommandId,
        allowedDecisions,
    });
    const primaryAction = descriptors[0] ?? null;
    const secondaryActions = descriptors.slice(1);
    const lines = [];
    const warningText = params.warningText?.trim();
    if (warningText) {
        lines.push(warningText);
    }
    lines.push("Approval required.");
    if (primaryAction) {
        lines.push("Run:");
        lines.push(formatFencedCodeBlock(primaryAction.command, "txt"));
    }
    lines.push("Pending command:");
    lines.push(formatFencedCodeBlock(params.command, "sh"));
    const secondaryFence = buildApprovalCommandFence(secondaryActions);
    if (secondaryFence) {
        lines.push("Other options:");
        lines.push(secondaryFence);
    }
    if (!allowedDecisions.includes("allow-always")) {
        lines.push("Allow Always is unavailable for this command.");
    }
    const info = [];
    info.push(`Host: ${params.host}`);
    if (params.nodeId) {
        info.push(`Node: ${params.nodeId}`);
    }
    if (params.cwd) {
        info.push(`CWD: ${formatApprovalDisplayPath(params.cwd)}`);
    }
    if (params.scope) {
        info.push(`Scope: ${summarizeApprovalScope(params.scope)}`);
    }
    if (typeof params.expiresAtMs === "number" && Number.isFinite(params.expiresAtMs)) {
        info.push(`Expires in: ${formatExecApprovalExpiresIn(params.expiresAtMs, params.nowMs ?? Date.now())}`);
    }
    info.push(`Full id: \`${params.approvalId}\``);
    lines.push(info.join("\n"));
    return {
        text: lines.join("\n\n"),
        presentation: buildApprovalButtonPresentation({
            approvalId: params.approvalId,
            allowedDecisions,
        }),
        channelData: {
            execApproval: {
                approvalId: params.approvalId,
                approvalSlug: params.approvalSlug,
                approvalKind: "exec",
                agentId: normalizeOptionalString(params.agentId),
                allowedDecisions,
                sessionKey: normalizeOptionalString(params.sessionKey),
            },
        },
    };
}
/** Build an exec approval prompt with canonical typed decision actions. */
export function buildTypedExecApprovalPendingReplyPayload(params) {
    const payload = buildExecApprovalPendingReplyPayload(params);
    return {
        ...payload,
        presentation: buildTypedExecApprovalPresentation({
            approvalCommandId: params.approvalId,
            allowedDecisions: resolveAllowedDecisions(params),
        }),
    };
}
export function buildExecApprovalUnavailableReplyPayload(params) {
    const lines = [];
    const channelData = {
        execApprovalUnavailable: {
            reason: params.reason,
        },
    };
    const warningText = params.warningText?.trim();
    if (warningText) {
        lines.push(warningText);
    }
    if (params.sentApproverDms) {
        lines.push(getExecApprovalApproverDmNoticeText());
        return {
            text: lines.join("\n\n"),
            channelData,
        };
    }
    if (params.reason === "initiating-platform-disabled") {
        lines.push(`Exec approval is required, but native chat exec approvals are not configured on ${params.channelLabel ?? "this platform"}.`);
        const channel = normalizeOptionalLowercaseString(params.channel);
        const setupText = channel && params.channelLabel && supportsNativeExecApprovalClient(channel)
            ? describeNativeExecApprovalClientSetup({
                channel,
                channelLabel: params.channelLabel,
                accountId: params.accountId,
            })
            : null;
        if (setupText) {
            lines.push(setupText);
        }
        else {
            lines.push(buildGenericNativeExecApprovalFallbackText({
                host: params.host,
                nodeId: params.nodeId,
            }));
        }
    }
    else if (params.reason === "initiating-platform-unsupported") {
        lines.push(`Exec approval is required, but ${params.channelLabel ?? "this platform"} does not support chat exec approvals.`);
        lines.push(buildGenericNativeExecApprovalFallbackText({
            excludeChannel: params.channel,
            host: params.host,
            nodeId: params.nodeId,
        }));
    }
    else {
        lines.push("Exec approval is required, but no interactive approval client is currently available.");
        lines.push(`${buildGenericNativeExecApprovalFallbackText({
            host: params.host,
            nodeId: params.nodeId,
        })} Then retry the command. You can usually leave execApprovals.approvers unset when owner config already identifies the approvers.`);
    }
    return {
        text: lines.join("\n\n"),
        channelData,
    };
}
