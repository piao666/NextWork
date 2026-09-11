import { normalizeOptionalLowercaseString, normalizeOptionalString as normalizeText, } from "@openclaw/normalization-core/string-coerce";
import { sha256HexPrefixCore } from "../infra/crypto-digest.js";
import { normalizeAccountId, resolveAgentIdFromSessionKey, sanitizeAgentId, } from "../routing/session-key.js";
export { normalizeOptionalString as normalizeText } from "@openclaw/normalization-core/string-coerce";
/** Normalizes binding mode, defaulting to persistent sessions. */
export function normalizeMode(value) {
    const raw = normalizeOptionalLowercaseString(value);
    return raw === "oneshot" ? "oneshot" : "persistent";
}
/** Extracts supported ACP binding config keys from unknown plugin config. */
export function normalizeBindingConfig(raw) {
    if (!raw || typeof raw !== "object") {
        return {};
    }
    const shape = raw;
    const mode = normalizeText(shape.mode);
    return {
        mode: mode ? normalizeMode(mode) : undefined,
        cwd: normalizeText(shape.cwd),
        backend: normalizeText(shape.backend),
        label: normalizeText(shape.label),
    };
}
function buildBindingHash(params) {
    return sha256HexPrefixCore(`${params.channel}:${params.accountId}:${params.conversationId}`, 16);
}
/** Builds the stable generated ACP session key for a configured binding. */
export function buildConfiguredAcpSessionKey(spec) {
    const hash = buildBindingHash({
        channel: spec.channel,
        accountId: spec.accountId,
        conversationId: spec.conversationId,
    });
    return `agent:${sanitizeAgentId(spec.agentId)}:acp:binding:${spec.channel}:${spec.accountId}:${hash}`;
}
/** Converts a configured ACP binding spec into an outbound session binding record. */
export function toConfiguredAcpBindingRecord(spec) {
    return {
        bindingId: `config:acp:${spec.channel}:${spec.accountId}:${spec.conversationId}`,
        targetSessionKey: buildConfiguredAcpSessionKey(spec),
        targetKind: "session",
        conversation: {
            channel: spec.channel,
            accountId: spec.accountId,
            conversationId: spec.conversationId,
            parentConversationId: spec.parentConversationId,
        },
        status: "active",
        boundAt: 0,
        metadata: {
            source: "config",
            mode: spec.mode,
            agentId: spec.agentId,
            ...(spec.acpAgentId ? { acpAgentId: spec.acpAgentId } : {}),
            label: spec.label,
            ...(spec.model ? { model: spec.model } : {}),
            ...(spec.thinking ? { thinking: spec.thinking } : {}),
            ...(spec.backend ? { backend: spec.backend } : {}),
            ...(spec.cwd ? { cwd: spec.cwd } : {}),
        },
    };
}
/** Parses generated configured-binding session keys back to channel/account identity. */
export function parseConfiguredAcpSessionKey(sessionKey) {
    const trimmed = sessionKey.trim();
    if (!trimmed.startsWith("agent:")) {
        return null;
    }
    const rest = trimmed.slice(trimmed.indexOf(":") + 1);
    const nextSeparator = rest.indexOf(":");
    if (nextSeparator === -1) {
        return null;
    }
    const tokens = rest.slice(nextSeparator + 1).split(":");
    if (tokens.length !== 5 || tokens[0] !== "acp" || tokens[1] !== "binding") {
        return null;
    }
    const channel = normalizeOptionalLowercaseString(tokens[2]);
    if (!channel) {
        return null;
    }
    return {
        channel: channel,
        accountId: normalizeAccountId(tokens[3] ?? "default"),
    };
}
export function resolveConfiguredAcpBindingSpecFromRecord(record) {
    if (record.targetKind !== "session") {
        return null;
    }
    const conversationId = record.conversation.conversationId.trim();
    if (!conversationId) {
        return null;
    }
    const agentId = normalizeText(record.metadata?.agentId) ??
        resolveAgentIdFromSessionKey(record.targetSessionKey);
    if (!agentId) {
        return null;
    }
    return {
        channel: record.conversation.channel,
        accountId: normalizeAccountId(record.conversation.accountId),
        conversationId,
        parentConversationId: normalizeText(record.conversation.parentConversationId),
        agentId,
        acpAgentId: normalizeText(record.metadata?.acpAgentId),
        mode: normalizeMode(record.metadata?.mode),
        model: normalizeText(record.metadata?.model),
        thinking: normalizeText(record.metadata?.thinking),
        cwd: normalizeText(record.metadata?.cwd),
        backend: normalizeText(record.metadata?.backend),
        label: normalizeText(record.metadata?.label),
    };
}
export function toResolvedConfiguredAcpBinding(record) {
    const spec = resolveConfiguredAcpBindingSpecFromRecord(record);
    if (!spec) {
        return null;
    }
    return {
        spec,
        record,
    };
}
