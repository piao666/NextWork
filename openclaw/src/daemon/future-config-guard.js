/** Prevents daemon write actions when the config belongs to a newer OpenClaw. */
import { formatFutureConfigActionBlock, resolveFutureConfigActionBlock, } from "../config/future-version-guard.js";
// Blocks daemon mutations when config was written by a newer OpenClaw.
async function readFutureConfigActionBlock(action) {
    const { readConfigFileSnapshot } = await import("../config/io.runtime.js");
    try {
        const snapshot = await readConfigFileSnapshot();
        return resolveFutureConfigActionBlock({ action, snapshot });
    }
    catch {
        return null;
    }
}
export async function assertFutureConfigActionAllowed(action) {
    const block = await readFutureConfigActionBlock(action);
    if (block) {
        throw new Error(formatFutureConfigActionBlock(block));
    }
}
