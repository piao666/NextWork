export function sessionCreatorProfileId(actor) {
    return actor?.type === "human" && actor.source === "profile" ? actor.id : undefined;
}
export const MAX_SESSION_PARTICIPANTS = 32;
// Return shape mirrors the SessionEntry creation fields as a leaf contract;
// types.ts imports from here, never the reverse (madge cycle guard).
export function buildSessionCreationStamp(params) {
    return {
        createdVia: params.via,
        ...(params.actor ? { createdActor: params.actor } : {}),
        createdAt: params.now ?? Date.now(),
        ...(params.sandbox === "required" ? { sandbox: "required" } : {}),
    };
}
/** Logical nodes retain creation attribution and isolation across writes and rollovers. */
export function preserveCreationStamp(entry, authoritative) {
    return authoritative
        ? {
            ...entry,
            createdVia: authoritative.createdVia,
            createdActor: authoritative.createdActor,
            createdAt: authoritative.createdAt,
            ...(authoritative.sandbox === "required" ? { sandbox: authoritative.sandbox } : {}),
        }
        : entry;
}
/** Delegation keeps a required parent's human isolation identity, regardless of current roles. */
export function inheritSessionCreationPolicy(source, actor) {
    return source?.sandbox === "required"
        ? { actor: source.createdActor, sandbox: "required" }
        : { actor };
}
