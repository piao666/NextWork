export const replyMessageInjectionTargetOperation = Symbol("replyMessageInjectionTargetOperation");
export const replyRunInterruptTargetOperation = Symbol("replyRunInterruptTargetOperation");
export const REPLY_RUN_IDLE_SETTLE_TIMEOUT_MS = 15000;
// Terminal results must release the lane even if the owner never resumes.
// Without this, abort/failure can leave the session wedged until process restart.
export const REPLY_RUN_TERMINAL_SETTLE_TIMEOUT_MS = 60000;
export class ReplyRunAlreadyActiveError extends Error {
    constructor(sessionKey) {
        super(`Reply run already active for ${sessionKey}`);
        this.name = "ReplyRunAlreadyActiveError";
    }
}
export class ReplyRunFollowupAdmissionBlockedError extends Error {
    constructor(sessionKey) {
        super(`Reply follow-up admission is blocked for ${sessionKey}`);
        this.name = "ReplyRunFollowupAdmissionBlockedError";
    }
}
export class ReplyRunSuccessorAdmissionBlockedError extends Error {
    constructor(sessionKey) {
        super(`Reply successor admission is blocked for ${sessionKey}`);
        this.name = "ReplyRunSuccessorAdmissionBlockedError";
    }
}
