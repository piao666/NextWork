/** Error for failures that affect an entire configured secret provider. */
class SecretProviderResolutionError extends Error {
    scope = "provider";
    code;
    source;
    provider;
    constructor(params) {
        super(params.message, params.cause !== undefined ? { cause: params.cause } : undefined);
        this.name = "SecretProviderResolutionError";
        this.code = params.code;
        this.source = params.source;
        this.provider = params.provider;
    }
}
/** Error for failures limited to one SecretRef id under a provider. */
class SecretRefResolutionError extends Error {
    scope = "ref";
    code;
    source;
    provider;
    refId;
    constructor(params) {
        super(params.message, params.cause !== undefined ? { cause: params.cause } : undefined);
        this.name = "SecretRefResolutionError";
        this.code = params.code;
        this.source = params.source;
        this.provider = params.provider;
        this.refId = params.refId;
    }
}
/** Type guard for provider-scoped secret resolution failures. */
export function isProviderScopedSecretResolutionError(value) {
    return value instanceof SecretProviderResolutionError;
}
export function isSecretResolutionError(value) {
    return (value instanceof SecretProviderResolutionError || value instanceof SecretRefResolutionError);
}
/** Redacted reason suitable for warnings and status output. */
export function describeSecretResolutionError(value) {
    if (value instanceof SecretProviderResolutionError) {
        return value.code === "SECRET_PROVIDER_UNAVAILABLE" ||
            value.code === "SECRET_PROVIDER_PATH_SECURITY_UNVERIFIABLE"
            ? "secret provider failed"
            : undefined;
    }
    if (!(value instanceof SecretRefResolutionError)) {
        return undefined;
    }
    switch (value.code) {
        case "SECRET_REF_NOT_FOUND":
            return "secret reference was not found";
        case "SECRET_REF_POLICY_DENIED":
            return "secret provider policy denied resolution";
        case "SECRET_REF_PROVIDER_ERROR":
            return "secret provider failed";
        case "SECRET_REF_PROVIDER_CONTRACT":
            return "secret provider response violated its contract";
        case "SECRET_REF_INVALID":
            return undefined;
    }
    return undefined;
}
/** Sanitized provider detail suitable for operator-facing diagnostics. */
export function describeSecretResolutionOperatorDiagnostic(value) {
    if (value instanceof SecretProviderResolutionError &&
        value.code === "SECRET_PROVIDER_PATH_SECURITY_UNVERIFIABLE") {
        return "Windows path security could not be verified";
    }
    return undefined;
}
/** Sanitized recovery action suitable for operator-facing diagnostics. */
export function describeSecretResolutionOperatorRecovery(value) {
    if (!(value instanceof SecretProviderResolutionError) ||
        value.code !== "SECRET_PROVIDER_PATH_SECURITY_UNVERIFIABLE") {
        return undefined;
    }
    return value.source === "exec"
        ? "Restore Windows path security verification, or use an existing provider command whose owner and ACLs OpenClaw can verify"
        : "Restore Windows path security verification, or use an existing secret file whose owner and ACLs OpenClaw can verify";
}
export function providerResolutionError(params) {
    return new SecretProviderResolutionError({
        ...params,
        code: params.code ?? "SECRET_PROVIDER_UNAVAILABLE",
    });
}
export function refResolutionError(params) {
    return new SecretRefResolutionError(params);
}
/** Returns whether one SecretRef failed because its configured value is absent. */
export function isMissingSecretRefResolutionError(params) {
    const refId = params.ref.id.trim();
    // Canonical refs already own their provider identity. Config defaults only fill an omitted
    // provider during coercion; resolution never rewrites an explicit provider such as "default".
    return (params.error instanceof SecretRefResolutionError &&
        params.error.code === "SECRET_REF_NOT_FOUND" &&
        params.error.source === params.ref.source &&
        params.error.provider === params.ref.provider &&
        params.error.refId === refId);
}
