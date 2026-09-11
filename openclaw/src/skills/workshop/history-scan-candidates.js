import { resolveSessionStorePathCore } from "../../config/sessions/paths.js";
import { listSessionTranscriptInstances, } from "../../config/sessions/session-accessor.js";
import { compareSkillHistoryScanCandidates, isSkillHistoryScanSessionEligible, } from "./history-scan-candidate-rules.js";
export function candidateOlderThanCursor(candidate, cursor) {
    return compareSkillHistoryScanCandidates(candidate, cursor) > 0;
}
function candidateNewerThanCursor(candidate, cursor) {
    return compareSkillHistoryScanCandidates(candidate, cursor) < 0;
}
export function selectSkillHistoryScanCandidates(params) {
    if (params.direction === "newer") {
        return params.newestCursor
            ? params.candidates
                .filter((candidate) => candidateNewerThanCursor(candidate, params.newestCursor))
                .toReversed()
            : [...params.candidates].toReversed();
    }
    return params.oldestCursor
        ? params.candidates.filter((candidate) => candidateOlderThanCursor(candidate, params.oldestCursor))
        : [...params.candidates];
}
export function listHistoryScanCandidates(params) {
    const storePath = resolveSessionStorePathCore(params.config.session?.store, {
        agentId: params.agentId,
        ...(params.env ? { env: params.env } : {}),
    });
    return listSessionTranscriptInstances({
        agentId: params.agentId,
        storePath,
        readConsistency: "latest",
        hydrateSkillPromptRefs: false,
        ...(params.env ? { env: params.env } : {}),
    })
        .filter(isSkillHistoryScanSessionEligible)
        .map(({ entry, sessionId, sessionKey, updatedAtMs }) => ({
        entry,
        instanceId: sessionId,
        sessionKey,
        updatedAtMs,
    }))
        .toSorted(compareSkillHistoryScanCandidates);
}
