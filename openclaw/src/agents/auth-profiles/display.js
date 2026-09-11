import { resolveAuthProfileMetadata } from "./identity.js";
/** Builds the human-readable profile label used in status and auth listings. */
export function resolveAuthProfileDisplayLabel(params) {
    const { displayName, email } = resolveAuthProfileMetadata(params);
    if (displayName) {
        return `${params.profileId} (${displayName})`;
    }
    if (email) {
        return `${params.profileId} (${email})`;
    }
    return params.profileId;
}
