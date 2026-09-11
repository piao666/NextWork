import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { normalizeCronScheduledToolCallerOrigin, normalizeCronScheduledToolPolicy, } from "../cron/scheduled-tool-policy.js";
/** Separates a scheduled creator's authorization identity from its delivery route. */
export function resolveScheduledToolCallerContext(params) {
    const policy = params.scheduledToolPolicy;
    const origin = policy?.mode === "account" ? policy.ownerOrigin : undefined;
    return {
        accountId: policy?.ownerAccountId ?? params.accountId,
        ...(policy ? { scheduled: true } : {}),
        ...(origin?.kind === "local" ? { local: true } : {}),
        channel: origin?.kind === "external"
            ? origin.channel
            : origin?.kind === "local"
                ? undefined
                : policy?.mode === "account"
                    ? null
                    : params.channel,
    };
}
/** Builds scheduled policy context only when both the cap and trusted owner exist. */
export function resolveScheduledToolPolicyContext(params) {
    if (params.toolsAllow === undefined) {
        return undefined;
    }
    const rawPolicy = params.scheduledToolPolicy;
    // Already-resolved contexts carry context-only fields (ownerOrigin,
    // execTarget) that the strict persisted-policy normalizer rejects; rebuild
    // the closed policy shape for both modes before normalizing.
    const policy = normalizeCronScheduledToolPolicy(isRecord(rawPolicy) && rawPolicy.mode === "account"
        ? {
            version: rawPolicy.version,
            mode: rawPolicy.mode,
            ownerSessionKey: rawPolicy.ownerSessionKey,
            ownerAccountId: rawPolicy.ownerAccountId,
        }
        : isRecord(rawPolicy) && rawPolicy.mode === "trusted"
            ? { version: rawPolicy.version, mode: rawPolicy.mode }
            : rawPolicy);
    if (!policy) {
        return undefined;
    }
    // Accept the persisted `{version: 1, host}` shape and an already-resolved
    // context's bare `{host}` shape; anything else keeps the baseline (no pin).
    const rawExecTarget = params.execTarget ?? (isRecord(rawPolicy) ? rawPolicy.execTarget : undefined);
    const pinned = isRecord(rawExecTarget) &&
        rawExecTarget.host === "gateway" &&
        (rawExecTarget.version === undefined || rawExecTarget.version === 1)
        ? {
            execTarget: {
                host: "gateway",
                ...(rawExecTarget.ask === "always" ? { ask: "always" } : {}),
            },
        }
        : {};
    if (policy.mode === "trusted") {
        return { ...policy, ...pinned };
    }
    return {
        ...policy,
        ownerOrigin: normalizeCronScheduledToolCallerOrigin(params.callerOrigin ?? (isRecord(rawPolicy) ? rawPolicy.ownerOrigin : undefined)),
        ...pinned,
    };
}
