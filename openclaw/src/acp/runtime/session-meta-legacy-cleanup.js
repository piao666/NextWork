import { patchSessionEntryWithKey } from "../../config/sessions/session-accessor.js";
export async function clearLegacyEmbeddedAcpMetadata(params) {
    const sessionKeys = new Set(Array.from(params.sessionKeys, (sessionKey) => sessionKey?.trim()).filter((sessionKey) => Boolean(sessionKey)));
    for (const sessionKey of sessionKeys) {
        await patchSessionEntryWithKey({ storePath: params.storePath, sessionKey }, (entry) => {
            if (!entry.acp) {
                return null;
            }
            const next = { ...entry };
            delete next.acp;
            return next;
        }, { replaceEntry: true, skipMaintenance: true });
    }
}
