import { isInternalSessionEffectsKey } from "./internal-session-key.js";
import { applySessionEntryCanonicalReplacements } from "./session-accessor.sqlite-replacement-projection.js";
/** Compatibility adapter for the shipped detached-store projection. */
export async function applySessionEntryBatchProjection(params) {
    return await applySessionEntryCanonicalReplacements({
        ...params,
        update: async (entries) => {
            const store = Object.fromEntries(entries.flatMap(({ entry, sessionKey }) => isInternalSessionEffectsKey(sessionKey) ? [] : [[sessionKey, entry]]));
            const operation = await params.update(store);
            return {
                result: operation.result,
                replacements: [...(operation.mutations ?? [])].map((mutation) => ({
                    entry: mutation.entry,
                    previousSessionKeys: mutation.previousSessionKeys ?? [],
                    sessionKey: mutation.sessionKey,
                })),
            };
        },
    });
}
