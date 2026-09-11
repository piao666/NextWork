function normalizeRouteBaseUrl(value) {
    return value.replace(/\/+$/u, "");
}
function sameCompatibleRuntimeIds(left, right) {
    if (left === right) {
        return true;
    }
    if (!left || !right) {
        return false;
    }
    const leftIds = new Set(left);
    const rightIds = new Set(right);
    if (leftIds.size !== rightIds.size) {
        return false;
    }
    for (const id of leftIds) {
        if (!rightIds.has(id)) {
            return false;
        }
    }
    return true;
}
/** Compares the complete secret-free identity of two prepared model routes. */
export function sameAgentRuntimeAuthModelRoute(left, right) {
    return (left.provider.trim().toLowerCase() === right.provider.trim().toLowerCase() &&
        left.modelId === right.modelId &&
        left.api === right.api &&
        left.authRequirement === right.authRequirement &&
        left.requestTransportOverrides === right.requestTransportOverrides &&
        sameCompatibleRuntimeIds(left.runtimePolicy?.compatibleIds, right.runtimePolicy?.compatibleIds) &&
        normalizeRouteBaseUrl(left.baseUrl) === normalizeRouteBaseUrl(right.baseUrl));
}
