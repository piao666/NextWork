import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
export function hasOwnedActiveTalkClientRun(params) {
    const connId = normalizeOptionalString(params.clientConnId);
    const sessionKey = params.sessionKey.trim();
    if (!connId || !sessionKey) {
        return false;
    }
    for (const entry of params.context.chatAbortControllers.values()) {
        if (entry.sessionKey === sessionKey && entry.ownerConnId === connId && entry.kind !== "agent") {
            return true;
        }
    }
    return false;
}
