/** Applies a harness classifier while replacing any stale prior classification. */
export function applyAgentHarnessResultClassification(harness, result, params) {
    if (!harness.classify) {
        return { ...result, agentHarnessId: harness.id };
    }
    // Reclassify from the raw result so retries or wrappers cannot preserve an
    // obsolete classification from an earlier harness.
    const { agentHarnessResultClassification: _previousClassification, ...resultWithoutPrevious } = result;
    const classification = harness.classify(resultWithoutPrevious, params);
    if (!classification || classification === "ok") {
        return { ...resultWithoutPrevious, agentHarnessId: harness.id };
    }
    return {
        ...resultWithoutPrevious,
        agentHarnessId: harness.id,
        agentHarnessResultClassification: classification,
    };
}
