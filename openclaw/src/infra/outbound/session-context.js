// Outbound session context carries canonical hook/session policy keys plus
// requester metadata used by delivery policies and media roots.
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { resolveSessionAgentId } from "../../agents/agent-scope.js";
import { normalizeChatType } from "../../channels/chat-type.js";
import { parseSessionDeliveryRoute } from "../../routing/session-key.js";
/** Builds the outbound delivery session context, omitting empty policy fields. */
export function buildOutboundSessionContext(params) {
    const key = normalizeOptionalString(params.sessionKey);
    const policyKey = normalizeOptionalString(params.policySessionKey);
    const deliveryRoute = parseSessionDeliveryRoute(policyKey ?? key);
    const declaredChatType = normalizeChatType(params.conversationType ?? undefined);
    const normalizedChatType = declaredChatType ?? normalizeChatType(deliveryRoute?.peerKind);
    // conversationKind feeds the metadata-only audit projection and must carry
    // only caller-declared destination facts. Session-key parses can name a
    // policy/acted-on session that is not this delivery's destination (native
    // command target overrides); a guessed "direct" would over-collect under
    // audit.messages="direct". Destination-gated parsing lives in outbound-audit.
    const conversationKind = declaredChatType ??
        (params.isGroup === true ? "group" : params.isGroup === false ? "direct" : undefined);
    // conversationType keeps the historical policy derivation (declared type,
    // then session-key parse, then isGroup) and intentionally folds channels
    // into groups for silent-reply policy.
    const conversationType = normalizedChatType === "group" || normalizedChatType === "channel"
        ? "group"
        : normalizedChatType === "direct"
            ? "direct"
            : params.isGroup === true
                ? "group"
                : params.isGroup === false
                    ? "direct"
                    : undefined;
    const explicitAgentId = normalizeOptionalString(params.agentId);
    const requesterAccountId = normalizeOptionalString(params.requesterAccountId);
    const requesterSenderId = normalizeOptionalString(params.requesterSenderId);
    const requesterSenderName = normalizeOptionalString(params.requesterSenderName);
    const requesterSenderUsername = normalizeOptionalString(params.requesterSenderUsername);
    const requesterSenderE164 = normalizeOptionalString(params.requesterSenderE164);
    const agentId = key
        ? resolveSessionAgentId({ sessionKey: key, config: params.cfg, agentId: explicitAgentId })
        : explicitAgentId;
    if (!key &&
        !policyKey &&
        !conversationType &&
        !conversationKind &&
        !agentId &&
        !requesterAccountId &&
        !requesterSenderId &&
        !requesterSenderName &&
        !requesterSenderUsername &&
        !requesterSenderE164) {
        return undefined;
    }
    return {
        ...(key ? { key } : {}),
        ...(policyKey ? { policyKey } : {}),
        ...(conversationType ? { conversationType } : {}),
        ...(conversationKind ? { conversationKind } : {}),
        ...(agentId ? { agentId } : {}),
        ...(requesterAccountId ? { requesterAccountId } : {}),
        ...(requesterSenderId ? { requesterSenderId } : {}),
        ...(requesterSenderName ? { requesterSenderName } : {}),
        ...(requesterSenderUsername ? { requesterSenderUsername } : {}),
        ...(requesterSenderE164 ? { requesterSenderE164 } : {}),
    };
}
