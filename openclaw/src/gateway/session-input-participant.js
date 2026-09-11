import { isOperatorUiClient } from "../utils/message-channel.js";
/** Only the live authenticated profile establishes a person; client metadata stays unresolved. */
export function resolveGatewayInputParticipant(client, provenance) {
    if (!client ||
        client.internal?.syntheticClient ||
        (provenance && provenance.kind !== "external_user")) {
        return undefined;
    }
    const profileId = client.authenticatedUserProfile?.profileId;
    if (profileId) {
        return { type: "profile", id: profileId };
    }
    // Direct dispatch can omit transport metadata; absence cannot identify a sender.
    const clientInfo = client.connect?.client;
    return !clientInfo || isOperatorUiClient(clientInfo)
        ? undefined
        : {
            type: "observation",
            pluginId: null,
            accountId: null,
            senderKind: "unknown",
            id: clientInfo.id,
        };
}
