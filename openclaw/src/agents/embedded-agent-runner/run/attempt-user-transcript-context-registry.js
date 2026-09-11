/** Retains attempt-local runtime-to-transcript pairs across queued user turns. */
export function createUserTranscriptContextRegistry() {
    const contexts = [];
    const upsert = (runtimeMessage, transcriptMessage) => {
        const context = { runtimeMessage, transcriptMessage };
        const existingIndex = contexts.findIndex((candidate) => candidate.runtimeMessage === runtimeMessage);
        if (existingIndex === -1) {
            contexts.push(context);
        }
        else {
            contexts[existingIndex] = context;
        }
    };
    return {
        clear: () => {
            contexts.length = 0;
        },
        list: (latestRuntimeMessage, latestTranscriptMessage) => {
            if (latestRuntimeMessage && latestTranscriptMessage) {
                upsert(latestRuntimeMessage, latestTranscriptMessage);
            }
            return contexts;
        },
        record: upsert,
    };
}
