import { readPersistedMediaImageLayout } from "../agents/embedded-agent-runner/run/prompt-image-metadata.js";
import { isImageMediaFact, readPersistedMediaFacts } from "./media-facts.js";
/** Stored images require vision; facts already replaced by text descriptions do not. */
export function hasPromptImageInput(input) {
    const message = input?.userTurnTranscriptRecorder?.message;
    const suppressed = message
        ? readPersistedMediaImageLayout(message)?.suppressedFactIndexes
        : undefined;
    const needsImageBytes = (fact) => isImageMediaFact(fact) && fact.hydrationSuppressed !== true;
    return Boolean(input?.images?.length ||
        input?.imageOrder?.length ||
        input?.media?.some(needsImageBytes) ||
        (message &&
            readPersistedMediaFacts(message)?.some((fact, index) => needsImageBytes(fact) && !suppressed?.includes(index))));
}
