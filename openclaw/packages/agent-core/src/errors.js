export const TRANSCRIPT_NOT_CONTINUABLE_ERROR_CODE = "openclaw_transcript_not_continuable";
export class TranscriptNotContinuableError extends Error {
    code = TRANSCRIPT_NOT_CONTINUABLE_ERROR_CODE;
    role;
    constructor(role) {
        super(`Cannot continue from message role: ${role}`);
        this.name = "TranscriptNotContinuableError";
        this.role = role;
    }
}
