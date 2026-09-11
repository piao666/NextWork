import { resolveFailoverReasonFromError } from "../agents/failover-error.js";
/** Resolve one cron-owned classification before falling back to provider error inference. */
export function resolveCronRunErrorReason(error, provider, classification) {
    if (classification?.kind === "permanent") {
        return undefined;
    }
    if (classification?.kind === "reason") {
        return classification.reason;
    }
    return resolveFailoverReasonFromError(error, provider) ?? undefined;
}
