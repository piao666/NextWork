/** Public singleton facade for the ACP session manager control plane. */
import { AcpSessionManager } from "./manager.core.js";
export { AcpSessionManager } from "./manager.core.js";
let ACP_SESSION_MANAGER_SINGLETON = null;
/** Returns the process-wide ACP session manager singleton. */
export function getAcpSessionManager() {
    if (!ACP_SESSION_MANAGER_SINGLETON) {
        ACP_SESSION_MANAGER_SINGLETON = new AcpSessionManager();
    }
    return ACP_SESSION_MANAGER_SINGLETON;
}
export const testing = {
    resetAcpSessionManagerForTests() {
        ACP_SESSION_MANAGER_SINGLETON = null;
    },
    setAcpSessionManagerForTests(manager) {
        ACP_SESSION_MANAGER_SINGLETON = manager;
    },
};
