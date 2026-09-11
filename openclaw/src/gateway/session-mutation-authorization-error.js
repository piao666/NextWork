export class SessionMutationAuthorizationChangedError extends Error {
    error;
    constructor(error) {
        super(error.message);
        this.name = "SessionMutationAuthorizationChangedError";
        this.error = error;
    }
}
