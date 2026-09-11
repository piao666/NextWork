import { createCronCreatorAuthorityCapability, runWithCronCreatorAuthorityCapability, } from "../../agents/cron-creator-authority-context.js";
import { isIncognitoSessionKey } from "../../routing/session-key.js";
import { handleChatSend } from "./chat-send-handler.js";
import { resolveGatewayChatCronCreatorAuthorityAdmission } from "./cron-creator-authority-admission.js";
const externalAuthorityAdmission = {
    resolve: (params) => {
        const authority = resolveGatewayChatCronCreatorAuthorityAdmission({
            runId: params.runId,
            resolvedSessionKey: params.sessionKey,
            spawnedBy: params.spawnedBy,
            client: params.client,
            inputProvenance: params.inputProvenance,
            hasExplicitOrigin: params.hasExplicitOrigin,
            hasRestoredCronContinuation: params.hasRestoredCronContinuation,
            isIncognito: params.isIncognitoEntry || isIncognitoSessionKey(params.sessionKey),
            isReconnectResume: params.isReconnectResume,
            isSystemGenerated: params.isSystemGenerated,
            turnKind: params.turnKind,
            isDirectExternalUser: true,
        });
        return authority
            ? createCronCreatorAuthorityCapability(authority.runId, authority.callerOrigin)
            : undefined;
    },
    run: (capability, run, signal) => runWithCronCreatorAuthorityCapability(capability, run, signal),
};
/** Authenticated external chat entry; internal re-entry must call handleChatSend directly. */
export function handleDirectExternalChatSend(options, onAdmissionOwned) {
    return handleChatSend(options, onAdmissionOwned, externalAuthorityAdmission);
}
