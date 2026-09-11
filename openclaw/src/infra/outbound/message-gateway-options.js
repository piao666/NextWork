// Gateway option normalization hides transport URL details for backend/managed
// gateway clients and clamps timeout values.
import { resolveTimerTimeoutMs } from "@openclaw/normalization-core/number-coercion";
import { GATEWAY_CLIENT_MODES, GATEWAY_CLIENT_NAMES, } from "../../utils/message-channel.js";
/** Normalizes outbound gateway options and fills CLI defaults. */
export function resolveOutboundMessageGatewayOptions(gateway) {
    const clientName = gateway?.clientName ?? GATEWAY_CLIENT_NAMES.CLI;
    const mode = gateway?.mode ?? GATEWAY_CLIENT_MODES.CLI;
    // Backend-mode callers and gateway clients use the managed transport endpoint.
    const url = mode === GATEWAY_CLIENT_MODES.BACKEND || clientName === GATEWAY_CLIENT_NAMES.GATEWAY_CLIENT
        ? undefined
        : gateway?.url;
    return {
        url,
        token: gateway?.token,
        timeoutMs: resolveTimerTimeoutMs(gateway?.timeoutMs, 10000),
        clientName,
        clientDisplayName: gateway?.clientDisplayName,
        mode,
    };
}
