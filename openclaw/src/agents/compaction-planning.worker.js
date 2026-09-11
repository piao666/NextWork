/**
 * Worker-thread entrypoint for serializable compaction planning requests.
 */
import { parentPort, workerData } from "node:worker_threads";
import { buildOversizedFallbackPlan, buildStageSplitPlan, buildSummaryChunks, computeAdaptiveChunkRatio, } from "./compaction-planning.js";
function isWorkerInput(value) {
    if (!value || typeof value !== "object" || !("kind" in value)) {
        return false;
    }
    const input = value;
    if (!Array.isArray(input.messages)) {
        return false;
    }
    switch (input.kind) {
        case "summaryChunks":
        case "stageSplit":
            return typeof input.maxChunkTokens === "number" && Number.isFinite(input.maxChunkTokens);
        case "oversizedFallback":
        case "adaptiveChunkRatio":
            return typeof input.contextWindow === "number" && Number.isFinite(input.contextWindow);
        default:
            return false;
    }
}
function createMessageIndexer(source) {
    const indexByMessage = new Map(source.map((message, index) => [message, index]));
    return (selected) => selected.map((message) => {
        const index = indexByMessage.get(message);
        if (index === undefined) {
            throw new Error("Compaction planning result contains an unknown message");
        }
        return index;
    });
}
function planCompactionWorkerInput(input) {
    switch (input.kind) {
        case "summaryChunks":
            return {
                kind: input.kind,
                chunkIndexes: buildSummaryChunks(input).map(createMessageIndexer(input.messages)),
            };
        case "oversizedFallback": {
            const plan = buildOversizedFallbackPlan(input);
            return {
                kind: input.kind,
                smallMessageIndexes: createMessageIndexer(input.messages)(plan.smallMessages),
                oversizedNotes: plan.oversizedNotes,
            };
        }
        case "stageSplit": {
            const plan = buildStageSplitPlan(input);
            return plan.mode === "split"
                ? {
                    kind: input.kind,
                    mode: "split",
                    chunkIndexes: plan.chunks.map(createMessageIndexer(input.messages)),
                }
                : { kind: input.kind, mode: "single" };
        }
        case "adaptiveChunkRatio":
            return {
                kind: input.kind,
                ratio: computeAdaptiveChunkRatio(input.messages, input.contextWindow),
            };
    }
    throw new Error("unsupported compaction planning worker input");
}
/** Run one compaction planning request and return a serializable result. */
export function runCompactionPlanningWorkerInput(input) {
    if (!isWorkerInput(input)) {
        return { status: "failed", error: "invalid compaction planning worker input" };
    }
    try {
        return { status: "ok", value: planCompactionWorkerInput(input) };
    }
    catch (error) {
        return { status: "failed", error: error instanceof Error ? error.message : String(error) };
    }
}
if (parentPort) {
    // Worker-thread mode: process the single workerData payload and post one result.
    const sendToParent = parentPort.postMessage.bind(parentPort);
    sendToParent(runCompactionPlanningWorkerInput(workerData));
}
