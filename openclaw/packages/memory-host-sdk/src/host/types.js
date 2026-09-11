// Public memory host contracts shared by runtime, builtin search, and package consumers.
import { asNullableRecord } from "@openclaw/normalization-core/record-coerce";
/** Automatic prompt injection is reserved for content with authoritative trusted provenance. */
export function isMemoryOriginEligibleForAutomaticInjection(originClass) {
    return originClass === "owner" || originClass === "agent";
}
export function isAutomaticMemoryEntryEligible(entry) {
    return isMemoryOriginEligibleForAutomaticInjection(entry.provenance?.originClass);
}
export function resolveMemoryIndexIdentityReason(status) {
    const identity = asNullableRecord(status.custom?.indexIdentity);
    if (identity?.status !== "mismatched" && identity?.status !== "missing") {
        return undefined;
    }
    const reason = typeof identity.reason === "string" ? identity.reason.trim() : "";
    return reason || "memory index identity is missing or mismatched";
}
export function resolveMemorySearchStaleness(status, agentId) {
    const reason = resolveMemoryIndexIdentityReason(status) ?? status.lastSyncError?.trim();
    if (!reason) {
        return null;
    }
    return {
        stale: true,
        warning: `Memory index is stale: ${reason}. Search results may be incomplete.`,
        action: `Run: openclaw memory status --index${agentId?.trim() ? ` --agent ${agentId.trim()}` : ""}`,
    };
}
