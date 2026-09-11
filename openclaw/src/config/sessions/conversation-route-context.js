import { randomUUID } from "node:crypto";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { normalizeOptionalLowercaseString, normalizeOptionalString, } from "@openclaw/normalization-core/string-coerce";
const MAX_ROUTE_CONTEXT_ID_LENGTH = 512;
// Discord currently caps server roles below this; keep persisted authorization input bounded.
const MAX_ROUTE_CONTEXT_ROLE_IDS = 256;
const MAX_STORED_ROUTE_CONTEXT_LENGTH = 140000;
function normalizeBoundedId(value) {
    const normalized = normalizeOptionalString(value);
    return normalized && normalized.length <= MAX_ROUTE_CONTEXT_ID_LENGTH ? normalized : undefined;
}
function normalizeRoleIds(value) {
    if (value === undefined) {
        return { valid: true };
    }
    if (!Array.isArray(value) || value.length > MAX_ROUTE_CONTEXT_ROLE_IDS) {
        return { valid: false };
    }
    const roleIds = [];
    for (const item of value) {
        const roleId = normalizeBoundedId(item);
        if (!roleId) {
            return { valid: false };
        }
        roleIds.push(roleId);
    }
    const unique = [...new Set(roleIds)].toSorted();
    return unique.length > 0 ? { valid: true, value: unique } : { valid: true };
}
/** Parses the closed, bounded route facts used to replay configured routing precedence. */
export function parseConversationRouteContext(value) {
    if (!isRecord(value)) {
        return undefined;
    }
    const guildId = normalizeBoundedId(value.guildId);
    const peerId = normalizeBoundedId(value.peerId);
    const teamId = normalizeBoundedId(value.teamId);
    const parentPeerId = normalizeBoundedId(value.parentPeerId);
    const memberRoleIds = normalizeRoleIds(value.memberRoleIds);
    if ((value.peerId !== undefined && !peerId) ||
        (value.guildId !== undefined && !guildId) ||
        (value.teamId !== undefined && !teamId) ||
        (value.parentPeerId !== undefined && !parentPeerId) ||
        !memberRoleIds.valid) {
        return undefined;
    }
    if (!peerId && !guildId && !teamId && !parentPeerId && !memberRoleIds.value) {
        return undefined;
    }
    return {
        ...(peerId ? { peerId } : {}),
        ...(guildId ? { guildId } : {}),
        ...(teamId ? { teamId } : {}),
        ...(parentPeerId ? { parentPeerId } : {}),
        ...(memberRoleIds.value ? { memberRoleIds: memberRoleIds.value } : {}),
    };
}
/** Captures only authoritative inbound facts needed to replay configured route precedence. */
export function conversationRouteContextFromMsgContext(ctx) {
    const channel = normalizeOptionalLowercaseString(ctx.OriginatingChannel ?? ctx.Provider);
    const spaceId = normalizeBoundedId(ctx.GroupSpace);
    const parentPeerId = normalizeBoundedId(ctx.ThreadParentId);
    return parseConversationRouteContext({
        ...(ctx.ConversationRoutePeerId !== undefined ? { peerId: ctx.ConversationRoutePeerId } : {}),
        ...(channel === "discord" && spaceId ? { guildId: spaceId } : {}),
        ...((channel === "slack" || channel === "mattermost" || channel === "msteams") && spaceId
            ? { teamId: spaceId }
            : {}),
        ...(parentPeerId ? { parentPeerId } : {}),
        ...(ctx.MemberRoleIds !== undefined ? { memberRoleIds: ctx.MemberRoleIds } : {}),
    });
}
export function serializeStoredConversationRouteContext(context, observedAt) {
    const canonical = context === null ? null : parseConversationRouteContext(context);
    if (context !== null && !canonical) {
        throw new Error("Invalid conversation route context");
    }
    return JSON.stringify({
        version: 1,
        writeId: randomUUID(),
        observedAt,
        context: canonical ?? null,
    });
}
export function parseStoredConversationRouteContext(value, expectedObservedAt) {
    if (!value || value.length > MAX_STORED_ROUTE_CONTEXT_LENGTH) {
        return undefined;
    }
    let parsed;
    try {
        parsed = JSON.parse(value);
    }
    catch {
        return undefined;
    }
    if (!isRecord(parsed) ||
        parsed.version !== 1 ||
        typeof parsed.writeId !== "string" ||
        parsed.writeId.length === 0 ||
        typeof parsed.observedAt !== "number" ||
        parsed.observedAt !== expectedObservedAt) {
        return undefined;
    }
    const context = parseConversationRouteContext(parsed.context);
    if (parsed.context !== null && !context) {
        return undefined;
    }
    return context ? { context } : {};
}
export function refreshStoredConversationRouteContext(value, previousObservedAt, observedAt) {
    const stored = parseStoredConversationRouteContext(value, previousObservedAt);
    return stored
        ? serializeStoredConversationRouteContext(stored.context ?? null, observedAt)
        : null;
}
