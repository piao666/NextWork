/**
 * OAuth identity comparison and mirroring decisions.
 * Guards cross-agent credential copy/adoption so refreshed credentials cannot
 * overwrite a different account's local auth state.
 */
import { asDateTimestampMs } from "@openclaw/normalization-core/number-coercion";
/** Normalize account-id style identity tokens for exact comparison. */
export function normalizeAuthIdentityToken(value) {
    const trimmed = value?.trim();
    return trimmed ? trimmed : undefined;
}
/** Normalize email identity tokens for case-insensitive comparison. */
export function normalizeAuthEmailToken(value) {
    return normalizeAuthIdentityToken(value)?.toLowerCase();
}
/**
 * One-sided copy gate for both directions:
 * - mirror: sub-agent refresh -> main-agent store
 * - adopt: main-agent store -> sub-agent store
 */
export function isSafeToCopyOAuthIdentity(existing, incoming) {
    const aAcct = normalizeAuthIdentityToken(existing.accountId);
    const bAcct = normalizeAuthIdentityToken(incoming.accountId);
    const aEmail = normalizeAuthEmailToken(existing.email);
    const bEmail = normalizeAuthEmailToken(incoming.email);
    if (aAcct !== undefined && bAcct !== undefined) {
        return aAcct === bAcct;
    }
    if (aEmail !== undefined && bEmail !== undefined) {
        return aEmail === bEmail;
    }
    const aHasIdentity = aAcct !== undefined || aEmail !== undefined;
    if (aHasIdentity) {
        return false;
    }
    return true;
}
/** Decide whether a refreshed OAuth credential should mirror into another store. */
export function shouldMirrorRefreshedOAuthCredential(params) {
    const { existing, refreshed } = params;
    if (!existing) {
        return { shouldMirror: true, reason: "no-existing-credential" };
    }
    if (existing.type !== "oauth") {
        return { shouldMirror: false, reason: "non-oauth-existing-credential" };
    }
    if (existing.provider !== refreshed.provider) {
        return { shouldMirror: false, reason: "provider-mismatch" };
    }
    if (!isSafeToCopyOAuthIdentity(existing, refreshed)) {
        return { shouldMirror: false, reason: "identity-mismatch-or-regression" };
    }
    const refreshedExpires = asDateTimestampMs(refreshed.expires);
    if (refreshedExpires === undefined) {
        return { shouldMirror: false, reason: "incoming-not-fresher" };
    }
    const existingExpires = asDateTimestampMs(existing.expires);
    if (existingExpires !== undefined && existingExpires >= refreshedExpires) {
        return { shouldMirror: false, reason: "incoming-not-fresher" };
    }
    return { shouldMirror: true, reason: "incoming-fresher" };
}
