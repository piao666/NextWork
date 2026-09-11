export { err, ok } from "@openclaw/normalization-core/result";
export class CompactionError extends Error {
    code;
    constructor(code, message, cause) {
        super(message, cause === undefined ? undefined : { cause });
        this.name = "CompactionError";
        this.code = code;
    }
}
/** Internal typed signal for a completed summary response with no usable text. */
export class InvalidSummaryOutputError extends CompactionError {
    constructor(message) {
        super("summarization_failed", message);
    }
}
export class BranchSummaryError extends Error {
    code;
    constructor(code, message, cause) {
        super(message, cause === undefined ? undefined : { cause });
        this.name = "BranchSummaryError";
        this.code = code;
    }
}
