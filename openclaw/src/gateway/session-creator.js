import { sessionCreatorProfileId, } from "../config/sessions/session-entry-provenance.js";
import { readUserProfileAliases } from "../state/user-profile-list.js";
/** Namespace qualification precedes aliases; responsibility and participation never grant access. */
export function isSessionCreatorProfile(actor, profileId) {
    return prepareSessionCreatorProfile(profileId)(actor);
}
/** One read-only synchronous fan-out only; prepare again after awaits or profile/storage changes. */
export function prepareSessionCreatorProfile(profileId, aliases) {
    let callerAliases = aliases;
    return (actor) => {
        const creatorId = sessionCreatorProfileId(actor);
        return Boolean(creatorId &&
            profileId &&
            (creatorId === profileId ||
                (callerAliases ??= readUserProfileAliases(profileId)).has(creatorId)));
    };
}
