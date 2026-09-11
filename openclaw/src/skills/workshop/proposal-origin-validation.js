import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { MAX_SKILL_PROPOSAL_ORIGIN_RUN_IDS } from "./types.js";
function isValidOrigin(value) {
    if (value === undefined) {
        return true;
    }
    if (!isRecord(value)) {
        return false;
    }
    return ["agentId", "sessionKey", "runId", "messageId"].every((key) => {
        const item = value[key];
        return item === undefined || typeof item === "string";
    });
}
function isValidRunIds(value) {
    if (value === undefined) {
        return true;
    }
    if (!Array.isArray(value) || value.length > MAX_SKILL_PROPOSAL_ORIGIN_RUN_IDS) {
        return false;
    }
    const ids = new Set();
    for (const item of value) {
        if (typeof item !== "string" || !item.trim() || ids.has(item)) {
            return false;
        }
        ids.add(item);
    }
    return true;
}
function isValidMutationCounts(value, originRunIds) {
    if (value === undefined) {
        return true;
    }
    if (!isRecord(value)) {
        return false;
    }
    const allowedIds = new Set(originRunIds);
    const entries = Object.entries(value);
    return (entries.length <= MAX_SKILL_PROPOSAL_ORIGIN_RUN_IDS &&
        entries.every(([runId, count]) => Boolean(runId.trim()) &&
            allowedIds.has(runId) &&
            typeof count === "number" &&
            Number.isSafeInteger(count) &&
            count > 0));
}
export function hasValidProposalOriginProvenance(value) {
    return (isValidOrigin(value.origin) &&
        isValidRunIds(value.originRunIds) &&
        isValidMutationCounts(value.originRunMutationCounts, value.originRunIds));
}
