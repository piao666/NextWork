// Projects prepared connection identity into user-turn attribution fields.
import { ErrorCodes, errorShape, } from "../../../packages/gateway-protocol/src/index.js";
export function isGatewayClientProfilePending(client) {
    return Boolean(client?.authenticatedGitHubIdentitySync && !client.authenticatedUserProfile);
}
export function authenticatedProfileUnavailableError() {
    return errorShape(ErrorCodes.UNAVAILABLE, "Authenticated profile verification is unavailable; retry the request.", {
        retryable: true,
        retryAfterMs: 1000,
        details: { code: "AUTHENTICATED_PROFILE_UNAVAILABLE" },
    });
}
export function gatewayClientSenderFields(client) {
    if (client?.internal?.senderAttribution) {
        return { sender: client.internal.senderAttribution };
    }
    const profile = client?.authenticatedUserProfile;
    if (profile) {
        return {
            sender: {
                id: profile.profileId,
                ...(!client?.internal?.syntheticClient
                    ? { identity: { type: "profile", id: profile.profileId } }
                    : {}),
                ...(profile.displayName ? { name: profile.displayName } : {}),
            },
        };
    }
    if (client?.authenticatedGitHubIdentitySync) {
        return {};
    }
    return client?.authenticatedUserId ? { sender: { id: client.authenticatedUserId } } : {};
}
/** Returns the same durable human profile identity used for session creation attribution. */
export function gatewayClientSessionCreator(client) {
    const profile = client?.authenticatedUserProfile;
    return profile
        ? {
            type: "human",
            id: profile.profileId,
            ...(profile.displayName ? { label: profile.displayName } : {}),
        }
        : undefined;
}
