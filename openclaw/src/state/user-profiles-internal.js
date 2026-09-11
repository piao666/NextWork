import { executeSqliteQueryTakeFirstSync, getNodeSqliteKysely } from "../infra/kysely-sync.js";
import { openOpenClawStateDatabase, } from "./openclaw-state-db.js";
import { ensureUserProfilesSchema, UserProfileNotFoundError, } from "./user-profiles-schema.js";
import { USER_PROFILE_AVATAR_MIME_TYPES, } from "./user-profiles-tailscale-avatar.js";
export function userProfilesDb(db) {
    return getNodeSqliteKysely(db);
}
export function normalizeUserProfileAvatarMime(value) {
    return USER_PROFILE_AVATAR_MIME_TYPES.find((candidate) => candidate === value) ?? null;
}
function selectUserProfileById(db, profileId) {
    return executeSqliteQueryTakeFirstSync(db, userProfilesDb(db).selectFrom("user_profiles").selectAll().where("id", "=", profileId));
}
export function selectResolvedUserProfileById(db, profileId) {
    const profile = selectUserProfileById(db, profileId);
    if (!profile?.merged_into) {
        return profile;
    }
    // Merge writers repoint aliases and existing tombstones, so durable profile
    // references need exactly one hop to reach the canonical row.
    return selectUserProfileById(db, profile.merged_into) ?? profile;
}
export function requireResolvedUserProfileById(db, profileId) {
    const profile = selectResolvedUserProfileById(db, profileId);
    if (!profile) {
        throw new UserProfileNotFoundError(profileId);
    }
    return profile;
}
export function formatUserProfileAvatarEtag(sha256, mime) {
    return `"${sha256}-${mime.slice("image/".length)}"`;
}
export function getProfileAvatar(profileId, options = {}) {
    ensureUserProfilesSchema(options);
    const profile = selectResolvedUserProfileById(openOpenClawStateDatabase(options).db, profileId);
    const mime = normalizeUserProfileAvatarMime(profile?.avatar_mime ?? null);
    return profile?.avatar && mime && profile.avatar_sha256
        ? { bytes: profile.avatar, mime, sha256: profile.avatar_sha256, updatedAt: profile.updated_at }
        : undefined;
}
