export class SessionTranscriptProjectionUnavailableError extends Error {
    sessionId;
    constructor(sessionId) {
        super(`Session transcript projection is rebuilding: ${sessionId}`);
        this.sessionId = sessionId;
        this.name = "SessionTranscriptProjectionUnavailableError";
    }
}
export function isSessionTranscriptProjectionUnavailableError(error) {
    return error instanceof SessionTranscriptProjectionUnavailableError;
}
