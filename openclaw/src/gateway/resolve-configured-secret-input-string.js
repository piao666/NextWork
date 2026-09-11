// SecretRef-aware Gateway config string resolver.
// Resolves configured secret inputs and fallback values without leaking values.
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { resolveConfigSecretRef } from "../config/resolution-facts.js";
import { secretRefKey } from "../secrets/ref-contract.js";
import { describeSecretResolutionOperatorDiagnostic, describeSecretResolutionOperatorRecovery, } from "../secrets/resolve-errors.js";
import { resolveSecretRefValues } from "../secrets/resolve.js";
function buildUnresolvedReason(params) {
    if (params.style === "generic") {
        return `${params.path} SecretRef is unresolved (${params.refLabel}).`;
    }
    if (params.kind === "non-string") {
        return `${params.path} SecretRef resolved to a non-string value.`;
    }
    if (params.kind === "empty") {
        return `${params.path} SecretRef resolved to an empty value.`;
    }
    return `${params.path} SecretRef is unresolved (${params.refLabel}).`;
}
export async function resolveConfiguredSecretInputString(params) {
    const style = params.unresolvedReasonStyle ?? "generic";
    const ref = resolveConfigSecretRef({
        config: params.config,
        path: params.path,
        value: params.value,
        defaults: params.config.secrets?.defaults,
    });
    if (!ref) {
        return { value: normalizeOptionalString(params.value) };
    }
    const refLabel = `${ref.source}:${ref.provider}:${ref.id}`;
    try {
        const resolved = await resolveSecretRefValues([ref], {
            config: params.config,
            env: params.env,
            ...(params.manifestRegistry ? { manifestRegistry: params.manifestRegistry } : {}),
        });
        const resolvedValue = resolved.get(secretRefKey(ref));
        if (typeof resolvedValue !== "string") {
            return {
                unresolvedRefReason: buildUnresolvedReason({
                    path: params.path,
                    style,
                    kind: "non-string",
                    refLabel,
                }),
            };
        }
        const trimmed = normalizeOptionalString(resolvedValue);
        if (!trimmed) {
            return {
                unresolvedRefReason: buildUnresolvedReason({
                    path: params.path,
                    style,
                    kind: "empty",
                    refLabel,
                }),
            };
        }
        return { value: trimmed };
    }
    catch (error) {
        const operatorDiagnostic = style === "detailed" ? describeSecretResolutionOperatorDiagnostic(error) : undefined;
        const operatorRecovery = style === "detailed" ? describeSecretResolutionOperatorRecovery(error) : undefined;
        const unresolvedReason = buildUnresolvedReason({
            path: params.path,
            style,
            kind: "unresolved",
            refLabel,
        });
        const operatorDetail = [operatorDiagnostic, operatorRecovery].filter(Boolean).join(". ");
        return {
            unresolvedRefReason: operatorDetail
                ? `${unresolvedReason} ${operatorDetail}.`
                : unresolvedReason,
        };
    }
}
async function resolveConfiguredSecretRefOnlyInputString(params) {
    const ref = resolveConfigSecretRef({
        config: params.config,
        path: params.path,
        value: params.value,
        defaults: params.config.secrets?.defaults,
    });
    if (!ref) {
        return { refConfigured: false };
    }
    return {
        refConfigured: true,
        ...(await resolveConfiguredSecretInputString({
            config: params.config,
            env: params.env,
            value: params.value,
            path: params.path,
            ...(params.manifestRegistry ? { manifestRegistry: params.manifestRegistry } : {}),
            unresolvedReasonStyle: params.unresolvedReasonStyle,
        })),
    };
}
export async function resolveConfiguredSecretInputWithFallback(params) {
    const resolved = await resolveConfiguredSecretRefOnlyInputString(params);
    const configValue = !resolved.refConfigured ? normalizeOptionalString(params.value) : undefined;
    if (configValue) {
        return {
            value: configValue,
            source: "config",
            secretRefConfigured: false,
        };
    }
    if (!resolved.refConfigured) {
        const fallback = normalizeOptionalString(params.readFallback?.());
        if (fallback) {
            // Fallbacks are only returned after direct config is absent, preserving
            // explicit config precedence while still allowing credential stores.
            return {
                value: fallback,
                source: "fallback",
                secretRefConfigured: false,
            };
        }
        return { secretRefConfigured: false };
    }
    if (resolved.value) {
        return {
            value: resolved.value,
            source: "secretRef",
            secretRefConfigured: true,
        };
    }
    return {
        unresolvedRefReason: resolved.unresolvedRefReason,
        secretRefConfigured: true,
    };
}
export async function resolveRequiredConfiguredSecretRefInputString(params) {
    const resolved = await resolveConfiguredSecretRefOnlyInputString(params);
    if (!resolved.refConfigured) {
        return undefined;
    }
    if (resolved.value) {
        return resolved.value;
    }
    throw new Error(resolved.unresolvedRefReason ?? `${params.path} resolved to an empty value.`);
}
