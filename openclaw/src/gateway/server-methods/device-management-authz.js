export function resolveDeviceSessionAuthz(client) {
    const callerScopes = Array.isArray(client?.connect?.scopes) ? client.connect.scopes : [];
    const rawCallerDeviceId = client?.connect?.device?.id;
    const callerDeviceId = client?.isDeviceTokenAuth && typeof rawCallerDeviceId === "string" && rawCallerDeviceId.trim()
        ? rawCallerDeviceId.trim()
        : null;
    return {
        callerDeviceId,
        callerScopes,
        isAdminCaller: callerScopes.includes("operator.admin"),
    };
}
export function resolveDeviceManagementAuthz(client, targetDeviceId) {
    return {
        ...resolveDeviceSessionAuthz(client),
        normalizedTargetDeviceId: targetDeviceId.trim(),
    };
}
export function deniesCrossDeviceManagement(authz) {
    return Boolean(authz.callerDeviceId &&
        authz.callerDeviceId !== authz.normalizedTargetDeviceId &&
        !authz.isAdminCaller);
}
export function deniesDeviceTokenRoleManagement(authz, targetRole) {
    const normalizedTargetRole = targetRole.trim();
    if (!normalizedTargetRole || authz.isAdminCaller) {
        return false;
    }
    return normalizedTargetRole !== "operator";
}
function hasNonOperatorDeviceRole(input) {
    const roles = new Set();
    const role = input.role?.trim();
    if (role) {
        roles.add(role);
    }
    for (const entry of input.roles ?? []) {
        const normalized = entry.trim();
        if (normalized) {
            roles.add(normalized);
        }
    }
    return [...roles].some((entry) => entry !== "operator");
}
function hasNonOperatorDeviceTokenRole(tokens) {
    for (const token of Object.values(tokens ?? {})) {
        const normalized = token.role.trim();
        if (normalized && normalized !== "operator") {
            return true;
        }
    }
    return false;
}
export function requestsNonOperatorDeviceRole(pending) {
    return hasNonOperatorDeviceRole(pending);
}
export function pairedDeviceHasNonOperatorRole(device) {
    return hasNonOperatorDeviceRole(device) || hasNonOperatorDeviceTokenRole(device.tokens);
}
