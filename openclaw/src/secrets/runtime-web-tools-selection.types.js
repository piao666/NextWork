/** Carries typed web-provider ownership through strict reload failures. */
export class RuntimeWebProviderUnavailableError extends Error {
    unavailableProviders;
    constructor(code, reason, unavailableProviders) {
        super(`[${code}] ${reason}`);
        this.name = "RuntimeWebProviderUnavailableError";
        this.unavailableProviders = unavailableProviders;
    }
}
