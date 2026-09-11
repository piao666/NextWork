import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { parseAgentSessionKey } from "../routing/session-key.js";
import { hasOperatorBoundary } from "./operator-role-policy.js";
import { authorizeIncognitoSessionTarget, authorizeSessionSharingTarget, createSessionListEntryFilter, isGatewayAdmin, resolveSessionSharingTarget, } from "./session-sharing.js";
export function resolveTaskRequesterSessionTarget(task) {
    const sessionKey = normalizeOptionalString(task.requesterSessionKey);
    if (!sessionKey) {
        return undefined;
    }
    const agentId = normalizeOptionalString(task.requesterAgentId) ??
        parseAgentSessionKey(sessionKey)?.agentId ??
        parseAgentSessionKey(task.ownerKey)?.agentId;
    return { sessionKey, ...(agentId ? { agentId } : {}) };
}
export function canAccessTaskRequesterSession(params) {
    const target = resolveTaskRequesterSessionTarget(params.task);
    if (!target || isGatewayAdmin(params.client)) {
        return true;
    }
    const sharingTarget = resolveSessionSharingTarget({ cfg: params.cfg, ...target });
    if (authorizeIncognitoSessionTarget({
        client: params.client,
        sessionKey: target.sessionKey,
        target: sharingTarget,
    })) {
        return false;
    }
    if (!hasOperatorBoundary(params.client, params.cfg)) {
        return true;
    }
    if (!sharingTarget) {
        return false;
    }
    if (params.access === "write") {
        return !authorizeSessionSharingTarget({
            cfg: params.cfg,
            client: params.client,
            target: sharingTarget,
        });
    }
    const visibilityFilter = createSessionListEntryFilter({
        cfg: params.cfg,
        client: params.client,
    });
    return visibilityFilter?.(sharingTarget.storeKey, sharingTarget.entry) ?? true;
}
