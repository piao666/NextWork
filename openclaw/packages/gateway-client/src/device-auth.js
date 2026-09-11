// Gateway Client module implements device auth behavior.
export function normalizeDeviceMetadataForAuth(value) {
    if (typeof value !== "string") {
        return "";
    }
    const trimmed = value.trim();
    if (!trimmed) {
        return "";
    }
    return trimmed.replace(/[A-Z]/g, (char) => String.fromCharCode(char.charCodeAt(0) + 32));
}
export function buildDeviceAuthPayload(params) {
    const scopes = params.scopes.join(",");
    const token = params.token ?? "";
    return [
        "v2",
        params.deviceId,
        params.clientId,
        params.clientMode,
        params.role,
        scopes,
        String(params.signedAtMs),
        token,
        params.nonce,
    ].join("|");
}
export function buildDeviceAuthPayloadV3(params) {
    const scopes = params.scopes.join(",");
    const token = params.token ?? "";
    // Device signatures are byte-for-byte compared by the gateway. Normalize
    // optional metadata before joining so case differences do not break auth.
    const platform = normalizeDeviceMetadataForAuth(params.platform);
    const deviceFamily = normalizeDeviceMetadataForAuth(params.deviceFamily);
    return [
        "v3",
        params.deviceId,
        params.clientId,
        params.clientMode,
        params.role,
        scopes,
        String(params.signedAtMs),
        token,
        params.nonce,
        platform,
        deviceFamily,
    ].join("|");
}
