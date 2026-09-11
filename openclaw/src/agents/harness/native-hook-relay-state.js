const NATIVE_HOOK_RELAY_STATE_SYMBOL = Symbol.for("openclaw.nativeHookRelay.state");
export const MAX_NATIVE_HOOK_RELAY_INVOCATIONS = 200;
function getNativeHookRelaySharedState() {
    const globalRecord = globalThis;
    globalRecord[NATIVE_HOOK_RELAY_STATE_SYMBOL] ??= {
        relays: new Map(),
        relayBridges: new Map(),
        invocations: [],
        pendingPermissionApprovals: new Map(),
        pendingPreToolUseApprovals: new Map(),
        permissionApprovalWindows: new Map(),
        permissionAllowAlwaysApprovals: new Map(),
    };
    return globalRecord[NATIVE_HOOK_RELAY_STATE_SYMBOL];
}
export const nativeHookRelayState = getNativeHookRelaySharedState();
