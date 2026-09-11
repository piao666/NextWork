/** Validates resolved secret values against expected value shapes. */
import { isNonEmptyString, isRecord } from "./shared.js";
/**
 * Returns whether a resolved provider value satisfies the target's accepted runtime shape.
 */
export function isExpectedResolvedSecretValue(value, expected) {
    if (expected === "string") {
        return isNonEmptyString(value);
    }
    return isNonEmptyString(value) || isRecord(value);
}
/**
 * Returns whether an inline configured value should be treated as plaintext secret material.
 */
export function hasConfiguredPlaintextSecretValue(value, expected) {
    if (expected === "string") {
        return isNonEmptyString(value);
    }
    return isNonEmptyString(value) || (isRecord(value) && Object.keys(value).length > 0);
}
/**
 * Throws a caller-provided error when a resolved secret value does not match its target shape.
 */
export function assertExpectedResolvedSecretValue(params) {
    if (!isExpectedResolvedSecretValue(params.value, params.expected)) {
        throw new Error(params.errorMessage);
    }
}
