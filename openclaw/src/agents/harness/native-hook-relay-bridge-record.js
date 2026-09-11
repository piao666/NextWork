/** Validate and convert a persisted native relay locator row. */
export function readNativeHookRelayBridgeRecordRow(row) {
    if (!row ||
        typeof row.relay_id !== "string" ||
        row.relay_id.length === 0 ||
        !Number.isSafeInteger(row.pid) ||
        row.hostname !== "127.0.0.1" ||
        !Number.isSafeInteger(row.port) ||
        Number(row.port) <= 0 ||
        Number(row.port) > 65535 ||
        typeof row.token !== "string" ||
        row.token.length === 0 ||
        !Number.isSafeInteger(row.expires_at_ms)) {
        return undefined;
    }
    return {
        relayId: row.relay_id,
        pid: Number(row.pid),
        hostname: row.hostname,
        port: Number(row.port),
        token: row.token,
        expiresAtMs: Number(row.expires_at_ms),
    };
}
