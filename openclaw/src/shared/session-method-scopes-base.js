import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { isIncognitoSessionKey } from "./incognito-session-key.js";
const SESSIONS_PATCH_WRITE_SCOPE_MUTATIONS = new Set([
    "label",
    "icon",
    "color",
    "category",
    "boardFace",
    "pinned",
    "archived",
    "unread",
    "model",
    "permissionMode",
]);
const SESSIONS_PATCH_WRITE_SCOPE_ENVELOPE_FIELDS = new Set([
    "key",
    "agentId",
    "expectedSessionId",
    "expectedLifecycleRevision",
    "expectedMarkedUnreadAt",
]);
const SESSIONS_DELETE_WRITE_SCOPE_FIELDS = new Set([
    "key",
    "agentId",
    "deleteTranscript",
    "expectedSessionId",
    "archivedOnly",
]);
function resolveSessionsPatchRequiredScope(params) {
    if (!isRecord(params)) {
        return "operator.write";
    }
    if (params.permissionMode === "full") {
        return "operator.admin";
    }
    return Object.keys(params).every((key) => SESSIONS_PATCH_WRITE_SCOPE_ENVELOPE_FIELDS.has(key) ||
        SESSIONS_PATCH_WRITE_SCOPE_MUTATIONS.has(key))
        ? "operator.write"
        : "operator.admin";
}
function resolveSessionsPatchManyRequiredScope(params) {
    if (!isRecord(params) || !isRecord(params.patch)) {
        return "operator.write";
    }
    if (params.patch.permissionMode === "full") {
        return "operator.admin";
    }
    return Object.keys(params.patch).every((key) => SESSIONS_PATCH_WRITE_SCOPE_MUTATIONS.has(key))
        ? "operator.write"
        : "operator.admin";
}
function resolveSessionsCreateRequiredScope(params) {
    if (!isRecord(params)) {
        return "operator.write";
    }
    if (params.incognito === true ||
        (typeof params.key === "string" && isIncognitoSessionKey(params.key)) ||
        (typeof params.parentSessionKey === "string" &&
            isIncognitoSessionKey(params.parentSessionKey)) ||
        Object.hasOwn(params, "execNode") ||
        Object.hasOwn(params, "toolOverrides") ||
        params.permissionMode === "full") {
        return "operator.admin";
    }
    return "operator.write";
}
function resolveSessionsDeleteRequiredScope(params) {
    if (!isRecord(params) || params.archivedOnly !== true) {
        return "operator.admin";
    }
    return Object.keys(params).every((key) => SESSIONS_DELETE_WRITE_SCOPE_FIELDS.has(key))
        ? "operator.write"
        : "operator.admin";
}
/** Browser-safe session mutation policy for methods without protocol validation. */
export function resolveBaseSessionMutationRequiredScope(method, params) {
    if (method === "sessions.recover") {
        return "operator.write";
    }
    if (method === "sessions.create") {
        return resolveSessionsCreateRequiredScope(params);
    }
    if (method === "sessions.patch") {
        return resolveSessionsPatchRequiredScope(params);
    }
    if (method === "sessions.patchMany") {
        return resolveSessionsPatchManyRequiredScope(params);
    }
    if (method === "sessions.delete") {
        return resolveSessionsDeleteRequiredScope(params);
    }
    return undefined;
}
