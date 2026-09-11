import { copyChannelParticipantAdmissionEvidence } from "../message-access/admission-evidence.js";
export function applyRouteDmScope(context, dmScope) {
    if (!dmScope || context.DmScope === dmScope) {
        return context;
    }
    const scoped = { ...context, DmScope: dmScope };
    // The route rewrite changes admission scope. Preserve the private carrier
    // operation so the replacement records unknown instead of reusing authority.
    copyChannelParticipantAdmissionEvidence(context, scoped);
    return scoped;
}
