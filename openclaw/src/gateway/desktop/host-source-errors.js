export class DesktopCredentialsRequiredError extends Error {
    auth;
    detailCode = "DESKTOP_CREDENTIALS_REQUIRED";
    constructor(auth, message) {
        super(message);
        this.auth = auth;
        this.name = "DesktopCredentialsRequiredError";
    }
}
export class HostDesktopCredentialsRequiredError extends DesktopCredentialsRequiredError {
    constructor() {
        super("ard-account", "macOS account credentials are required to observe Screen Sharing");
        this.name = "HostDesktopCredentialsRequiredError";
    }
}
export function isDesktopCredentialsRequiredError(error) {
    return error instanceof DesktopCredentialsRequiredError;
}
