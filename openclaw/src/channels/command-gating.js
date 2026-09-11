/**
 * Shared text-control command authorization policy for channel runtimes.
 *
 * These helpers are re-exported through the plugin SDK so built-in and external
 * channels make the same access-groups decisions for native command text.
 */
/** Resolves whether any configured authorizer permits a control command. */
export function resolveCommandAuthorizedFromAuthorizers(params) {
    const { useAccessGroups, authorizers } = params;
    const mode = params.modeWhenAccessGroupsOff ?? "allow";
    if (!useAccessGroups) {
        if (mode === "allow") {
            return true;
        }
        if (mode === "deny") {
            return false;
        }
        // `configured` preserves the old open-by-default behavior until a channel has at least one
        // command authorizer configured, then enforces that configured source.
        const anyConfigured = authorizers.some((entry) => entry.configured);
        if (!anyConfigured) {
            return true;
        }
        return authorizers.some((entry) => entry.configured && entry.allowed);
    }
    return authorizers.some((entry) => entry.configured && entry.allowed);
}
/** Resolves command authorization and whether the current text command should be blocked. */
export function resolveControlCommandGate(params) {
    const commandAuthorized = resolveCommandAuthorizedFromAuthorizers({
        useAccessGroups: params.useAccessGroups,
        authorizers: params.authorizers,
        modeWhenAccessGroupsOff: params.modeWhenAccessGroupsOff,
    });
    const shouldBlock = params.allowTextCommands && params.hasControlCommand && !commandAuthorized;
    return { commandAuthorized, shouldBlock };
}
/** Convenience gate for channels that check primary and secondary text command identities. */
export function resolveDualTextControlCommandGate(params) {
    // Treat primary and secondary identities as independent authorization sources; channels use
    // this when a text command can come from either a sender id or a platform-specific actor id.
    return resolveControlCommandGate({
        useAccessGroups: params.useAccessGroups,
        authorizers: [
            { configured: params.primaryConfigured, allowed: params.primaryAllowed },
            { configured: params.secondaryConfigured, allowed: params.secondaryAllowed },
        ],
        allowTextCommands: true,
        hasControlCommand: params.hasControlCommand,
        modeWhenAccessGroupsOff: params.modeWhenAccessGroupsOff,
    });
}
