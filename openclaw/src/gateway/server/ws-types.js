export const GATEWAY_WS_CONNECTION_KIND_PROPERTY = "__openclawConnectionKind";
export const GATEWAY_WS_PREAUTH_BUDGET_PROPERTY = "__openclawPreauthBudget";
export const WS_HANDSHAKE_PHASES = [
    "tcp_accepted",
    "ws_upgrade_started",
    "auth_credentials_received",
    "auth_validated",
    "session_attached",
    "hello_payload_prepared",
    "ready",
];
