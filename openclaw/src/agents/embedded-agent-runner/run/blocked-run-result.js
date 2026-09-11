export function buildEmbeddedRunBlockedResult(input) {
    return {
        payloads: [{ text: input.text, isError: true }],
        meta: {
            durationMs: input.durationMs,
            agentMeta: input.agentMeta,
            systemPromptReport: input.attempt.systemPromptReport,
            finalAssistantVisibleText: input.text,
            finalAssistantRawText: input.text,
            finalPromptText: input.finalPromptText,
            replayInvalid: input.replayInvalid,
            livenessState: "blocked",
            error: { kind: input.errorKind, message: input.errorMessage },
        },
    };
}
