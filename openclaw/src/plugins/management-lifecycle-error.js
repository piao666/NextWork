export class ManagedPluginLifecycleError extends Error {
    kind;
    code;
    version;
    warning;
    installPolicyWarning;
    capabilityConsent;
    constructor(message, details) {
        super(message, details?.cause !== undefined ? { cause: details.cause } : undefined);
        this.name = "ManagedPluginLifecycleError";
        this.kind = details?.kind ?? "invalid-request";
        this.code = details?.code;
        this.version = details?.version;
        this.warning = details?.warning;
        this.installPolicyWarning = details?.installPolicyWarning;
        this.capabilityConsent = details?.capabilityConsent;
    }
}
