// Shared helpers for subagent command actions and target resolution.
import { normalizeLowercaseStringOrEmpty, normalizeOptionalString, } from "@openclaw/normalization-core/string-coerce";
import { buildSubagentRunReadIndex } from "../../../agents/subagents/registry/subagent-registry-read.js";
import { resolveStoredSubagentCapabilities } from "../../../agents/subagents/spawn/subagent-capabilities.js";
import { resolveInternalSessionKey, resolveMainSessionAlias, } from "../../../agents/tools/sessions-helpers.js";
import { callGateway } from "../../../gateway/call.js";
import { parseAgentSessionKey, isSubagentSessionKey } from "../../../routing/session-key.js";
import { looksLikeSessionId } from "../../../sessions/session-id.js";
import { isNativeCommandTurn, resolveCommandTurnContext } from "../../command-turn-context.js";
import { commandReply } from "../command-gates.js";
import { extractSubagentMessageText } from "../commands-subagents-text.js";
import { formatRunLabel, resolveSubagentTargetFromRuns, } from "../subagents-utils.js";
const COMMAND = "/subagents";
const COMMAND_FOCUS = "/focus";
const COMMAND_UNFOCUS = "/unfocus";
const COMMAND_AGENTS = "/agents";
const ACTIONS = new Set(["list", "log", "info", "help"]);
export const RECENT_WINDOW_MINUTES = 30;
function stopWithUnknownTargetError(error) {
    return commandReply(`⚠️ ${error ?? "Unknown subagent."}`);
}
function resolveSubagentTarget(runs, token) {
    const readIndex = buildSubagentRunReadIndex();
    return resolveSubagentTargetFromRuns({
        runs,
        token,
        recentWindowMinutes: RECENT_WINDOW_MINUTES,
        label: (entry) => formatRunLabel(entry),
        aliases: (entry) => (entry.taskName ? [entry.taskName] : []),
        isActive: (entry) => !entry.execution.endedAt ||
            Math.max(0, readIndex.countPendingDescendantRuns(entry.childSessionKey)) > 0,
        errors: {
            missingTarget: "Missing subagent id.",
            invalidIndex: (value) => `Invalid subagent index: ${value}`,
            unknownSession: (value) => `Unknown subagent session: ${value}`,
            ambiguousLabel: (value) => `Ambiguous subagent label: ${value}`,
            ambiguousLabelPrefix: (value) => `Ambiguous subagent label prefix: ${value}`,
            ambiguousRunIdPrefix: (value) => `Ambiguous run id prefix: ${value}`,
            unknownTarget: (value) => `Unknown subagent id: ${value}`,
        },
    });
}
export function resolveSubagentEntryForToken(runs, token) {
    const resolved = resolveSubagentTarget(runs, token);
    if (!resolved.entry) {
        return { reply: stopWithUnknownTargetError(resolved.error) };
    }
    return { entry: resolved.entry };
}
export function resolveRequesterSessionKey(params, opts) {
    const commandTarget = normalizeOptionalString(params.ctx.CommandTargetSessionKey);
    const commandSession = normalizeOptionalString(params.sessionKey);
    const shouldPreferCommandTarget = opts?.preferCommandTarget ?? isNativeCommandTurn(resolveCommandTurnContext(params.ctx));
    const raw = shouldPreferCommandTarget
        ? commandTarget || commandSession
        : commandSession || commandTarget;
    if (!raw) {
        return undefined;
    }
    const { mainKey, alias } = resolveMainSessionAlias(params.cfg);
    return resolveInternalSessionKey({ key: raw, alias, mainKey });
}
export function resolveCommandSubagentController(params, requesterKey) {
    if (!isSubagentSessionKey(requesterKey)) {
        return {
            controllerSessionKey: requesterKey,
            callerSessionKey: requesterKey,
            callerIsSubagent: false,
            controlScope: "children",
        };
    }
    const capabilities = resolveStoredSubagentCapabilities(requesterKey, {
        cfg: params.cfg,
    });
    return {
        controllerSessionKey: requesterKey,
        callerSessionKey: requesterKey,
        callerIsSubagent: true,
        controlScope: capabilities.controlScope,
    };
}
export function resolveHandledPrefix(normalized) {
    return normalized.startsWith(COMMAND)
        ? COMMAND
        : normalized.startsWith(COMMAND_FOCUS)
            ? COMMAND_FOCUS
            : normalized.startsWith(COMMAND_UNFOCUS)
                ? COMMAND_UNFOCUS
                : normalized.startsWith(COMMAND_AGENTS)
                    ? COMMAND_AGENTS
                    : null;
}
export function resolveSubagentsAction(params) {
    if (params.handledPrefix === COMMAND) {
        const [actionRaw] = params.restTokens;
        const action = (normalizeLowercaseStringOrEmpty(actionRaw) || "list");
        if (!ACTIONS.has(action)) {
            return null;
        }
        params.restTokens.splice(0, 1);
        return action;
    }
    if (params.handledPrefix === COMMAND_FOCUS) {
        return "focus";
    }
    if (params.handledPrefix === COMMAND_UNFOCUS) {
        return "unfocus";
    }
    if (params.handledPrefix === COMMAND_AGENTS) {
        return "agents";
    }
    return null;
}
export async function resolveFocusTargetSession(params) {
    const subagentMatch = resolveSubagentTarget(params.runs, params.token);
    if (subagentMatch.entry) {
        const key = subagentMatch.entry.childSessionKey;
        const parsed = parseAgentSessionKey(key);
        return {
            targetKind: "subagent",
            targetSessionKey: key,
            agentId: parsed?.agentId ?? "main",
            label: formatRunLabel(subagentMatch.entry),
        };
    }
    const token = params.token.trim();
    if (!token) {
        return null;
    }
    const attempts = [];
    const requesterKey = normalizeOptionalString(params.requesterKey);
    const spawnedBy = requesterKey && isSubagentSessionKey(requesterKey) ? requesterKey : undefined;
    attempts.push({ key: token });
    if (looksLikeSessionId(token)) {
        attempts.push({ sessionId: token });
    }
    attempts.push({ label: token });
    for (const attempt of attempts) {
        try {
            const resolved = await callGateway({
                method: "sessions.resolve",
                params: spawnedBy ? { ...attempt, spawnedBy } : attempt,
            });
            const key = normalizeOptionalString(resolved?.key) ?? "";
            if (!key) {
                continue;
            }
            const parsed = parseAgentSessionKey(key);
            return {
                targetKind: key.includes(":subagent:") ? "subagent" : "acp",
                targetSessionKey: key,
                agentId: parsed?.agentId ?? "main",
                label: token,
            };
        }
        catch {
            // Try the next resolution strategy.
        }
    }
    return null;
}
export function buildSubagentsHelp() {
    return [
        "Subagents",
        "Usage:",
        "- /subagents list",
        "- /subagents log <id|#> [limit] [tools]",
        "- /subagents info <id|#>",
        "- /focus <subagent-label|session-key|session-id|session-label>",
        "- /unfocus",
        "- /agents",
        "- /session idle <duration|off>",
        "- /session max-age <duration|off>",
        "",
        "Ids: use the list index (#), runId/session prefix, label, or full session key.",
    ].join("\n");
}
export function formatLogLines(messages) {
    const lines = [];
    for (const msg of messages) {
        const extracted = extractSubagentMessageText(msg);
        if (!extracted) {
            continue;
        }
        const label = extracted.role === "assistant" ? "Assistant" : "User";
        lines.push(`${label}: ${extracted.text}`);
    }
    return lines;
}
