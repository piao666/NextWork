import { AsyncLocalStorage } from "node:async_hooks";
import { resolveGlobalSingleton } from "../shared/global-singleton.js";
const REQUEST_SIGNAL_KEY = Symbol.for("openclaw.sessionMcpRequestSignal");
const requestSignals = resolveGlobalSingleton(REQUEST_SIGNAL_KEY, () => new AsyncLocalStorage());
export function getSessionMcpRequestSignal() {
    return requestSignals.getStore();
}
export function runWithSessionMcpRequestSignal(signal, run) {
    return signal ? requestSignals.run(signal, run) : run();
}
