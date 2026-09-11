// Media-understanding skip error used for non-fatal attachment omissions.
/** Error used when a media attachment should be skipped without failing the whole request. */
export class MediaUnderstandingSkipError extends Error {
    reason;
    constructor(reason, message) {
        super(message);
        this.reason = reason;
        this.name = "MediaUnderstandingSkipError";
    }
}
/** Narrow unknown errors to media-understanding skip errors. */
export function isMediaUnderstandingSkipError(err) {
    return err instanceof MediaUnderstandingSkipError;
}
