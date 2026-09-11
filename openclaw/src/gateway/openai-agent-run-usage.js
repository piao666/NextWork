/** Shared agent-run usage selection for OpenAI-compatible Gateway endpoints. */
import { hasNonzeroUsage, normalizeUsage, } from "../agents/usage.js";
/** Prefer a nonzero aggregate snapshot, then the latest model-call snapshot. */
export function resolveAgentRunUsage(result) {
    const agentMeta = result?.meta
        ?.agentMeta;
    const aggregate = normalizeUsage(agentMeta?.usage);
    if (hasNonzeroUsage(aggregate)) {
        return aggregate;
    }
    const lastCall = normalizeUsage(agentMeta?.lastCallUsage);
    if (hasNonzeroUsage(lastCall)) {
        return lastCall;
    }
    return aggregate ?? lastCall;
}
