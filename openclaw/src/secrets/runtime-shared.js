/** Shared secrets runtime resolver context, assignments, and warning helpers. */
import { resolveConfigSecretRef } from "../config/resolution-facts.js";
import { secretRefKey } from "./ref-contract.js";
import { canonicalizeSecretRefsForOwnerContract, digestSecretOwnerContract, } from "./runtime-owner-contract.js";
import { assertExpectedResolvedSecretValue } from "./secret-value.js";
import { isRecord } from "./shared.js";
class SecretAssignmentValidationError extends Error {
    failures;
    constructor(params) {
        super(params.error.message, { cause: params.error });
        this.name = "SecretAssignmentValidationError";
        this.failures = params.failures.map((failure) => ({ ...failure }));
    }
}
/** Returns every assignment whose resolved value failed its target shape contract. */
export function getSecretAssignmentValidationFailures(error) {
    if (!(error instanceof SecretAssignmentValidationError)) {
        return [];
    }
    return error.failures.map((failure) => ({ ...failure }));
}
/**
 * Creates the mutable collection context used while preparing a secrets runtime snapshot.
 */
export function createResolverContext(params) {
    return {
        sourceConfig: params.sourceConfig,
        env: params.env,
        cache: {},
        ...(params.manifestRegistry ? { manifestRegistry: params.manifestRegistry } : {}),
        warnings: [],
        warningKeys: new Set(),
        assignments: [],
    };
}
/**
 * Records a SecretRef assignment that should be resolved and applied later.
 */
export function pushAssignment(context, assignment) {
    context.assignments.push(assignment);
}
/**
 * Records a resolver warning once per code/path/message tuple.
 */
export function pushWarning(context, warning) {
    const warningKey = `${warning.code}:${warning.path}:${warning.message}`;
    if (context.warningKeys.has(warningKey)) {
        return;
    }
    context.warningKeys.add(warningKey);
    context.warnings.push(warning);
}
/**
 * Emits the standard warning for refs configured on currently inactive surfaces.
 */
export function pushInactiveSurfaceWarning(params) {
    pushWarning(params.context, {
        code: "SECRETS_REF_IGNORED_INACTIVE_SURFACE",
        path: params.path,
        message: params.details && params.details.trim().length > 0
            ? `${params.path}: ${params.details}`
            : `${params.path}: secret ref is configured on an inactive surface; skipping resolution until it becomes active.`,
    });
}
/**
 * Converts an inline SecretInput value into a deferred assignment when its surface is active.
 */
export function collectSecretInputAssignment(params) {
    collectRuntimeSecretInputAssignment(params);
}
/** Internal owner-aware variant used while migrating runtime surfaces to isolation. */
export function collectRuntimeSecretInputAssignment(params) {
    const ref = resolveConfigSecretRef({
        config: params.context.sourceConfig,
        path: params.path,
        value: params.value,
        defaults: params.defaults,
    });
    if (!ref) {
        return;
    }
    if (params.active === false) {
        pushInactiveSurfaceWarning({
            context: params.context,
            path: params.path,
            details: params.inactiveReason,
        });
        return;
    }
    pushAssignment(params.context, {
        ref,
        path: params.path,
        expected: params.expected,
        ownerKind: params.owner?.ownerKind ?? "unknown",
        ownerId: params.owner?.ownerId ?? params.path,
        requiredForGateway: params.owner?.requiredForGateway ?? false,
        disposition: params.owner?.disposition ?? "isolate",
        ...(params.owner?.contract !== undefined
            ? {
                ownerContractDigest: digestSecretOwnerContract(canonicalizeSecretRefsForOwnerContract(params.owner.contract, params.defaults)),
            }
            : {}),
        apply: params.apply,
        ...(params.applyUnavailable ? { applyUnavailable: params.applyUnavailable } : {}),
    });
}
/**
 * Applies resolved SecretRef values to their collected config targets with shape validation.
 */
export function applyResolvedAssignments(params) {
    const values = [];
    const failures = [];
    let firstValidationError;
    for (const assignment of params.assignments) {
        const key = secretRefKey(assignment.ref);
        if (!params.resolved.has(key)) {
            throw new Error(`Secret reference "${key}" resolved to no value.`);
        }
        const value = params.resolved.get(key);
        try {
            assertExpectedResolvedSecretValue({
                value,
                expected: assignment.expected,
                errorMessage: assignment.expected === "string"
                    ? `${assignment.path} resolved to a non-string or empty value.`
                    : `${assignment.path} resolved to an unsupported value type.`,
            });
        }
        catch (error) {
            const validationError = error instanceof Error ? error : new Error(String(error));
            firstValidationError ??= validationError;
            failures.push({
                ownerKind: assignment.ownerKind,
                ownerId: assignment.ownerId,
                expected: assignment.expected,
                refKey: key,
            });
        }
        values.push(value);
    }
    if (firstValidationError) {
        throw new SecretAssignmentValidationError({ error: firstValidationError, failures });
    }
    for (const [index, assignment] of params.assignments.entries()) {
        assignment.apply(values[index]);
    }
}
/**
 * Own-property helper used by config collectors that receive unknown object shapes.
 */
export function hasOwnProperty(record, key) {
    return Object.hasOwn(record, key);
}
/**
 * Treats missing or non-object enabled state as enabled by default.
 */
export function isEnabledFlag(value) {
    if (!isRecord(value)) {
        return true;
    }
    return value.enabled !== false;
}
/**
 * Returns whether both a channel and one account are enabled for secret resolution.
 */
export function isChannelAccountEffectivelyEnabled(channel, account) {
    return isEnabledFlag(channel) && isEnabledFlag(account);
}
