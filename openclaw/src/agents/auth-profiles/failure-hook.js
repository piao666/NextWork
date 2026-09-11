let authProfileFailureHook;
/** Installs or clears the process-local auth profile failure hook. */
export function setAuthProfileFailureHook(hook) {
    authProfileFailureHook = hook;
}
/** Notifies the process-local auth profile failure hook. */
export function notifyAuthProfileFailureHook() {
    authProfileFailureHook?.();
}
