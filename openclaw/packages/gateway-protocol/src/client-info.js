/**
 * Shared gateway client identity contract.
 *
 * These values cross the WebSocket handshake boundary, so additions must stay
 * aligned with protocol schemas and server policy checks.
 */
import { normalizeOptionalProtocolString } from "./protocol-value-normalization.js";
function normalizeOptionalProtocolLowercaseString(raw) {
    return normalizeOptionalProtocolString(raw)?.toLowerCase();
}
/** Canonical client ids accepted in gateway hello/connect payloads. */
export const GATEWAY_CLIENT_IDS = {
    WEBCHAT_UI: "webchat-ui",
    CONTROL_UI: "openclaw-control-ui",
    BROWSER_COPILOT: "openclaw-browser-copilot",
    TUI: "openclaw-tui",
    WEBCHAT: "webchat",
    CLI: "cli",
    GATEWAY_CLIENT: "gateway-client",
    MACOS_APP: "openclaw-macos",
    // Native Linux UI uses the same trusted-client admission class as the macOS app.
    LINUX_APP: "openclaw-linux",
    IOS_APP: "openclaw-ios",
    WATCHOS_APP: "openclaw-watchos",
    ANDROID_APP: "openclaw-android",
    NODE_HOST: "node-host",
    WORKER: "openclaw-worker",
    TEST: "test",
    FINGERPRINT: "fingerprint",
    PROBE: "openclaw-probe",
};
// Back-compat naming (internal): these values are IDs, not display names.
export const GATEWAY_CLIENT_NAMES = GATEWAY_CLIENT_IDS;
/** Coarse modes let policy group clients without matching every product id. */
export const GATEWAY_CLIENT_MODES = {
    WEBCHAT: "webchat",
    CLI: "cli",
    UI: "ui",
    BACKEND: "backend",
    NODE: "node",
    WORKER: "worker",
    PROBE: "probe",
    TEST: "test",
};
/** Capability flags a client may advertise during the gateway handshake. */
export const GATEWAY_CLIENT_CAPS = {
    AGENT_KIND: "agent-kind",
    APPROVALS: "approvals",
    EXEC_APPROVALS: "exec-approvals",
    INLINE_WIDGETS: "inline-widgets",
    RUN_TOOL_BINDINGS: "run-tool-bindings",
    SESSION_SCOPED_EVENTS: "session-scoped-events",
    PLUGIN_APPROVALS: "plugin-approvals",
    TASK_SUGGESTIONS: "task-suggestions",
    TERMINAL_OFFSET_SEQ: "terminal-offset-seq",
    TOOL_EVENTS: "tool-events",
    UI_COMMANDS: "ui-commands",
    USAGE_REFRESHING: "usage-refreshing",
};
const GATEWAY_CLIENT_ID_SET = new Set(Object.values(GATEWAY_CLIENT_IDS));
const GATEWAY_CLIENT_MODE_SET = new Set(Object.values(GATEWAY_CLIENT_MODES));
/** Normalizes untrusted client ids and rejects unknown values. */
export function normalizeGatewayClientId(raw) {
    // Handshake input is intentionally case-insensitive, but policy decisions use
    // the canonical lowercase ids from the closed registry above.
    const normalized = normalizeOptionalProtocolLowercaseString(raw);
    if (!normalized) {
        return undefined;
    }
    return GATEWAY_CLIENT_ID_SET.has(normalized)
        ? normalized
        : undefined;
}
/** Normalizes legacy client-name fields through the canonical client-id registry. */
export function normalizeGatewayClientName(raw) {
    return normalizeGatewayClientId(raw);
}
/** Normalizes untrusted client modes and rejects unknown values. */
export function normalizeGatewayClientMode(raw) {
    const normalized = normalizeOptionalProtocolLowercaseString(raw);
    if (!normalized) {
        return undefined;
    }
    return GATEWAY_CLIENT_MODE_SET.has(normalized)
        ? normalized
        : undefined;
}
/** Checks a client-advertised capability list without treating missing caps as errors. */
export function hasGatewayClientCap(caps, cap) {
    if (!Array.isArray(caps)) {
        return false;
    }
    return caps.includes(cap);
}
