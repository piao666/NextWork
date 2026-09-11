const PLUGIN_CANDIDATE_INSTALL_OWNER = Symbol.for("openclaw.pluginCandidateInstallOwner");
const PLUGIN_INSTALL_OWNER_LOOKUP = Symbol.for("openclaw.pluginInstallOwnerLookup");
export function recordPluginCandidateInstallOwner(candidate, installOwner, ambiguous = false) {
    if (!installOwner && !ambiguous) {
        return candidate;
    }
    Object.defineProperty(candidate, PLUGIN_CANDIDATE_INSTALL_OWNER, {
        configurable: true,
        enumerable: true,
        value: ambiguous ? { ambiguous: true } : { installOwner },
    });
    return candidate;
}
function readPluginCandidateInstallOwner(candidate) {
    return candidate[PLUGIN_CANDIDATE_INSTALL_OWNER];
}
export function resolvePluginCandidateInstallOwner(candidate) {
    return readPluginCandidateInstallOwner(candidate)?.installOwner;
}
export function isPluginCandidateInstallOwnerAmbiguous(candidate) {
    return readPluginCandidateInstallOwner(candidate)?.ambiguous === true;
}
export function recordPluginInstallOwnerLookup(params, installOwnerByPluginId) {
    Object.defineProperty(params, PLUGIN_INSTALL_OWNER_LOOKUP, {
        configurable: false,
        enumerable: true,
        value: installOwnerByPluginId,
    });
    return params;
}
export function resolvePluginInstallOwnerLookup(params) {
    return params[PLUGIN_INSTALL_OWNER_LOOKUP];
}
