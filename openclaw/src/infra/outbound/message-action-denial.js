export class MessageActionDeniedError extends Error {
    reasonCode;
    policyRef;
    constructor(message, reasonCode, policyRef) {
        super(message);
        this.reasonCode = reasonCode;
        this.policyRef = policyRef;
        this.name = "MessageActionDeniedError";
    }
}
