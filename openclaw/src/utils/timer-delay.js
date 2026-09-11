// Timer delay helpers clamp delays to runtime-safe timeout values.
import { resolveSafeTimeoutDelayMs } from "../../packages/gateway-client/src/timeouts.js";
export { addSafeTimeoutDelayGraceMs, resolveSafeTimeoutDelayMs, } from "../../packages/gateway-client/src/timeouts.js";
/** Wrapper around setTimeout that clamps unsafe or invalid delays before arming the timer. */
export function setSafeTimeout(callback, delayMs, opts) {
    return setTimeout(callback, resolveSafeTimeoutDelayMs(delayMs, opts));
}
