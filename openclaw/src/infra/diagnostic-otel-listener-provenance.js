const trustedOtelDiagnosticListeners = new WeakSet();
export function markTrustedOtelDiagnosticListener(listener) {
    const registeredListener = (...args) => listener(...args);
    trustedOtelDiagnosticListeners.add(registeredListener);
    return registeredListener;
}
export function isTrustedOtelDiagnosticListener(listener) {
    return trustedOtelDiagnosticListeners.has(listener);
}
