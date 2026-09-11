import { openClawAgentCoreRuntime } from "../../runtime/index.js";
/** Adds a private usage sink without changing public summary result shapes. */
export function createCompactionRuntime(usageSink) {
    return usageSink
        ? { ...openClawAgentCoreRuntime, internalUsageSink: usageSink }
        : openClawAgentCoreRuntime;
}
