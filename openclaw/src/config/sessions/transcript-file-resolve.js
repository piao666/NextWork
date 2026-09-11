/**
 * Legacy command shim: runtime storage uses the returned session key only as a
 * process-local routing token; SQLite identity travels separately.
 */
export async function resolveSessionTranscriptFile(params) {
    return {
        sessionFile: params.sessionKey,
        sessionEntry: params.sessionEntry ?? params.sessionStore?.[params.sessionKey],
    };
}
