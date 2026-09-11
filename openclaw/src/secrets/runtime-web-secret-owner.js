/** Stable degraded-owner id for one configured web provider surface. */
export function runtimeWebSecretOwnerId(kind, providerId) {
    return `web-${kind}:${providerId}`;
}
