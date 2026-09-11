// Owner and bootstrap approval flows for pending device pairing requests.
import { normalizeDeviceAuthScopes } from "../shared/device-auth.js";
import { resolveDeviceProfileRoleScopes, resolveDeviceProfileScopes, } from "../shared/device-bootstrap-profile.js";
import { resolveMissingRequestedScope, resolveScopeOutsideRequestedRoles, } from "../shared/operator-scope-compat.js";
import { loadDevicePairingState, mergeDevicePairingRoles, mergeDevicePairingScopes, preserveDeviceRoleScopes, resolveRequestedDeviceRoles, sameDevicePairingStringSet, withDevicePairingLock, } from "./device-pairing-state.js";
import { persistDevicePairingStoreState as persistState } from "./device-pairing-store.js";
import { createDeviceAuthToken, resolveRoleTokenScopes } from "./device-pairing-tokens.js";
import { clearNodePairingGenerationState, invalidatePairedCardRendererCache, resolveNodePairingGeneration, } from "./device-pairing.js";
import { generatePairingToken } from "./pairing-token.js";
const OPERATOR_ROLE = "operator";
const OPERATOR_SCOPE_PREFIX = "operator.";
/** Format a device-pairing authorization failure for CLI/API callers. */
export function formatDevicePairingForbiddenMessage(result) {
    switch (result.reason) {
        case "caller-scopes-required":
            return `missing scope: ${result.scope ?? "callerScopes-required"}`;
        case "caller-missing-scope":
            return `missing scope: ${result.scope ?? "unknown"}`;
        case "scope-outside-requested-roles":
            return `invalid scope for requested roles: ${result.scope ?? "unknown"}`;
        case "bootstrap-role-not-allowed":
            return `bootstrap profile does not allow role: ${result.role ?? "unknown"}`;
        case "bootstrap-scope-not-allowed":
            return `bootstrap profile does not allow scope: ${result.scope ?? "unknown"}`;
    }
    throw new Error("Unsupported device pairing forbidden reason");
}
// Interactive approvals must stay sticky: a later silent repair/re-approve of the
// same device id cannot downgrade an owner/bootstrap record into prune-eligible
// state. Pre-provenance records (approvedVia undefined) may have been approved by
// an owner, so a non-interactive re-approve must keep them protected (undefined).
function mergeApprovalKind(existing, incoming) {
    if (incoming === "owner" || !existing) {
        return incoming;
    }
    if (existing.approvedVia === undefined) {
        return incoming === "bootstrap" ? "bootstrap" : undefined;
    }
    if (existing.approvedVia === "owner" || existing.approvedVia === "bootstrap") {
        return existing.approvedVia;
    }
    return incoming;
}
function buildApprovedPairedDevice(params) {
    return {
        deviceId: params.pending.deviceId,
        publicKey: params.pending.publicKey,
        displayName: params.accessMetadata?.displayName ?? params.pending.displayName,
        platform: params.pending.platform,
        deviceFamily: params.pending.deviceFamily,
        clientId: params.pending.clientId,
        clientMode: params.pending.clientMode,
        browserOrigin: params.pending.browserOrigin,
        role: params.pending.role,
        roles: params.roles,
        scopes: params.approvedScopes,
        approvedScopes: params.approvedScopes,
        remoteIp: params.accessMetadata?.remoteIp ?? params.pending.remoteIp,
        tokens: params.tokens,
        approvedVia: mergeApprovalKind(params.existing, params.approvedVia),
        // Node capability approvals ride on the device record; device repair or
        // role re-approval must not silently revoke an approved node surface.
        ...(params.existing?.nodeSurface ? { nodeSurface: params.existing.nodeSurface } : {}),
        ...(params.existing?.pendingNodeSurface
            ? { pendingNodeSurface: params.existing.pendingNodeSurface }
            : {}),
        // Operator-assigned label is owner-side state; device repair or role
        // re-approval must not silently drop it.
        ...(params.existing?.operatorLabel ? { operatorLabel: params.existing.operatorLabel } : {}),
        createdAtMs: params.existing?.createdAtMs ?? params.now,
        approvedAtMs: params.now,
        lastSeenAtMs: params.accessMetadata?.lastSeenAtMs ?? params.existing?.lastSeenAtMs,
        lastSeenReason: params.accessMetadata?.lastSeenReason ?? params.existing?.lastSeenReason,
    };
}
function commitApprovedDevicePairing(params) {
    const { state, requestId, device, baseDir } = params;
    const existing = state.pairedByDeviceId[device.deviceId];
    // The approved device preserves nodeSurface by reference, so capture its
    // generation before cleanup mutates generation-owned fields.
    const previousNodeGeneration = resolveNodePairingGeneration(existing ?? null);
    const nextNodeGeneration = resolveNodePairingGeneration(device);
    const nodePairingGenerationChanged = Boolean(previousNodeGeneration && previousNodeGeneration.key !== nextNodeGeneration?.key);
    clearNodePairingGenerationState(device, previousNodeGeneration);
    const installationIdentityChanged = Boolean(existing && existing.publicKey !== device.publicKey);
    delete state.pendingById[requestId];
    state.pairedByDeviceId[device.deviceId] = device;
    persistState(state, baseDir, "both", installationIdentityChanged ? { clearApnsNodeIds: [device.deviceId] } : undefined);
    invalidatePairedCardRendererCache();
    return {
        status: "approved",
        requestId,
        device,
        ...(nodePairingGenerationChanged ? { nodePairingGenerationChanged: true } : {}),
    };
}
function resolveApprovedTokenScopes(params) {
    const pendingScopes = resolveRoleTokenScopes(params.role, params.pending.scopes);
    if (pendingScopes.length > 0) {
        const approvedBaseline = resolveRoleTokenScopes(params.role, params.existing?.approvedScopes ?? params.existing?.scopes);
        const requestedScopeDelta = params.existingToken && approvedBaseline.length > 0
            ? pendingScopes.filter((scope) => !approvedBaseline.includes(scope))
            : pendingScopes;
        if (requestedScopeDelta.length === 0 && params.existingToken) {
            return resolveRoleTokenScopes(params.role, params.existingToken.scopes);
        }
        return resolveRoleTokenScopes(params.role, mergeDevicePairingScopes(params.existingToken?.scopes, requestedScopeDelta));
    }
    return resolveRoleTokenScopes(params.role, params.existingToken?.scopes ??
        params.approvedScopes ??
        params.existing?.approvedScopes ??
        params.existing?.scopes);
}
export async function approveDevicePairing(requestId, optionsOrBaseDir, maybeBaseDir) {
    const options = typeof optionsOrBaseDir === "string" || optionsOrBaseDir === undefined
        ? undefined
        : optionsOrBaseDir;
    const baseDir = typeof optionsOrBaseDir === "string" ? optionsOrBaseDir : maybeBaseDir;
    return await approveDevicePairingWithOptions(requestId, options, baseDir);
}
async function approveDevicePairingWithOptions(requestId, options, baseDir) {
    return await withDevicePairingLock(async () => {
        const state = await loadDevicePairingState(baseDir);
        const pendingRecord = state.pendingById[requestId];
        if (!pendingRecord) {
            return null;
        }
        const autoApproveScopes = options?.autoApproveNewDeviceScopes;
        const requestedRoles = resolveRequestedDeviceRoles(pendingRecord);
        const knownDevice = state.pairedByDeviceId[pendingRecord.deviceId];
        // Trusted-proxy connects carry an SSO-authenticated user, and the connect
        // handshake has already proven possession of the pending public key. A
        // matching key on the paired record is therefore the same physical device
        // re-requesting (typically a scope upgrade) and may auto-approve; a key
        // mismatch is a real repair — possibly a deviceId squat — and stays a
        // manual owner decision.
        const trustedProxySameKeyDevice = options?.approvedVia === "trusted-proxy" &&
            knownDevice !== undefined &&
            knownDevice.publicKey === pendingRecord.publicKey;
        if (autoApproveScopes &&
            (((pendingRecord.isRepair || knownDevice) && !trustedProxySameKeyDevice) ||
                !sameDevicePairingStringSet(requestedRoles, [OPERATOR_ROLE]))) {
            return null;
        }
        const pending = autoApproveScopes
            ? { ...pendingRecord, scopes: [...autoApproveScopes] }
            : pendingRecord;
        const requestedScopes = normalizeDeviceAuthScopes(pending.scopes);
        const roleMismatchScope = resolveScopeOutsideRequestedRoles({
            requestedRoles,
            requestedScopes,
        });
        if (roleMismatchScope) {
            return {
                status: "forbidden",
                reason: "scope-outside-requested-roles",
                scope: roleMismatchScope,
            };
        }
        const now = Date.now();
        const existing = state.pairedByDeviceId[pending.deviceId];
        const roles = mergeDevicePairingRoles(existing?.roles, existing?.role, pending.roles, pending.role);
        const approvedScopes = mergeDevicePairingScopes(existing?.approvedScopes ?? existing?.scopes, pending.scopes);
        const tokens = existing?.tokens ? { ...existing.tokens } : {};
        const nextTokenScopesByRole = new Map();
        for (const roleForToken of requestedRoles) {
            const existingToken = tokens[roleForToken];
            const nextScopes = resolveApprovedTokenScopes({
                role: roleForToken,
                pending,
                existingToken,
                approvedScopes,
                existing,
            });
            nextTokenScopesByRole.set(roleForToken, nextScopes);
            if (roleForToken === OPERATOR_ROLE && nextScopes.length > 0) {
                const callerRequiredScopes = mergeDevicePairingScopes(resolveRoleTokenScopes(roleForToken, pending.scopes), nextScopes) ?? nextScopes;
                if (!options?.callerScopes) {
                    return {
                        status: "forbidden",
                        reason: "caller-scopes-required",
                        scope: callerRequiredScopes[0],
                    };
                }
                const missingScope = resolveMissingRequestedScope({
                    role: OPERATOR_ROLE,
                    requestedScopes: callerRequiredScopes,
                    allowedScopes: options.callerScopes,
                });
                if (missingScope) {
                    return { status: "forbidden", reason: "caller-missing-scope", scope: missingScope };
                }
            }
        }
        for (const [roleForToken, nextScopes] of nextTokenScopesByRole) {
            const existingToken = tokens[roleForToken];
            const tokenNow = Date.now();
            tokens[roleForToken] = {
                token: generatePairingToken(),
                role: roleForToken,
                scopes: nextScopes,
                createdAtMs: existingToken?.createdAtMs ?? tokenNow,
                rotatedAtMs: existingToken ? tokenNow : undefined,
                revokedAtMs: undefined,
                lastUsedAtMs: existingToken?.lastUsedAtMs,
            };
        }
        const device = buildApprovedPairedDevice({
            pending,
            existing,
            roles,
            approvedScopes,
            tokens,
            now,
            approvedVia: options?.approvedVia ?? "owner",
            accessMetadata: options?.accessMetadata,
        });
        return commitApprovedDevicePairing({ state, requestId, device, baseDir });
    });
}
export async function approveBootstrapDevicePairing(requestId, bootstrapProfile, optionsOrBaseDir, maybeBaseDir) {
    const options = typeof optionsOrBaseDir === "string" || optionsOrBaseDir === undefined
        ? undefined
        : optionsOrBaseDir;
    const baseDir = typeof optionsOrBaseDir === "string" ? optionsOrBaseDir : maybeBaseDir;
    const approvedRoles = mergeDevicePairingRoles(bootstrapProfile.roles) ?? [];
    const approvedScopes = resolveDeviceProfileScopes(bootstrapProfile, approvedRoles);
    return await withDevicePairingLock(async () => {
        const state = await loadDevicePairingState(baseDir);
        const pending = state.pendingById[requestId];
        if (!pending) {
            return null;
        }
        const requestedRoles = resolveRequestedDeviceRoles(pending);
        const missingRole = requestedRoles.find((role) => !approvedRoles.includes(role));
        if (missingRole) {
            return { status: "forbidden", reason: "bootstrap-role-not-allowed", role: missingRole };
        }
        const requestedOperatorScopes = normalizeDeviceAuthScopes(pending.scopes).filter((scope) => scope.startsWith(OPERATOR_SCOPE_PREFIX));
        const missingScope = resolveMissingRequestedScope({
            role: OPERATOR_ROLE,
            requestedScopes: requestedOperatorScopes,
            allowedScopes: approvedScopes,
        });
        if (missingScope) {
            return { status: "forbidden", reason: "bootstrap-scope-not-allowed", scope: missingScope };
        }
        const now = Date.now();
        const existing = state.pairedByDeviceId[pending.deviceId];
        const grantedRoles = requestedRoles;
        const grantedScopes = resolveDeviceProfileScopes(bootstrapProfile, grantedRoles, pending.scopes ?? []);
        const grantedRoleSet = new Set(grantedRoles);
        const preservedExistingScopes = (mergeDevicePairingRoles(existing?.roles, existing?.role) ?? []).flatMap((existingRole) => grantedRoleSet.has(existingRole)
            ? []
            : preserveDeviceRoleScopes(existingRole, existing?.approvedScopes ?? existing?.scopes));
        const roles = mergeDevicePairingRoles(existing?.roles, existing?.role, pending.roles, pending.role);
        const nextApprovedScopes = mergeDevicePairingScopes(preservedExistingScopes, grantedScopes);
        const tokens = existing?.tokens ? { ...existing.tokens } : {};
        for (const roleForToken of grantedRoles) {
            const existingToken = tokens[roleForToken];
            const tokenScopes = roleForToken === OPERATOR_ROLE
                ? resolveDeviceProfileRoleScopes(bootstrapProfile, roleForToken, grantedScopes)
                : [];
            tokens[roleForToken] = createDeviceAuthToken({
                role: roleForToken,
                scopes: tokenScopes,
                existing: existingToken,
                now,
                ...(existingToken ? { rotatedAtMs: now } : {}),
            });
        }
        const device = buildApprovedPairedDevice({
            pending,
            existing,
            roles,
            approvedScopes: nextApprovedScopes,
            tokens,
            now,
            approvedVia: "bootstrap",
            accessMetadata: options?.accessMetadata,
        });
        return commitApprovedDevicePairing({ state, requestId, device, baseDir });
    });
}
