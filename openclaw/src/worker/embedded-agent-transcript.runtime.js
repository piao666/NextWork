import { WORKER_TRANSCRIPT_MAX_BATCH_MESSAGES } from "../../packages/gateway-protocol/src/schema/worker-admission.js";
import { WORKER_INFERENCE_MAX_CONTEXT_MESSAGES } from "../../packages/gateway-protocol/src/schema/worker-inference.js";
import { windowWorkerReplayMessages, } from "./replay-message-window.js";
import { cloneImageContent, cloneTextContent, isWorkerTranscriptMessageFrameSafe, toWorkerTranscriptMessage, } from "./transcript-message.js";
export function toAgentMessage(message) {
    if (message.role === "user") {
        return {
            role: "user",
            content: message.content.map((part) => part.type === "text" ? cloneTextContent(part) : cloneImageContent(part)),
            timestamp: message.timestamp,
        };
    }
    if (message.role === "toolResult") {
        return {
            role: "toolResult",
            toolCallId: message.toolCallId,
            toolName: message.toolName,
            content: message.content.map((part) => part.type === "text" ? cloneTextContent(part) : cloneImageContent(part)),
            ...(message.details === undefined ? {} : { details: structuredClone(message.details) }),
            isError: message.isError,
            timestamp: message.timestamp,
        };
    }
    return structuredClone(message);
}
function toWorkerInferenceMessage(message) {
    if (message.role === "user") {
        return {
            kind: "complete",
            message: {
                role: "user",
                content: typeof message.content === "string"
                    ? message.content
                    : message.content.map((part) => part.type === "text" ? cloneTextContent(part) : cloneImageContent(part)),
                timestamp: message.timestamp,
                ...(message.runtimeContextCarrier ? { runtimeContextCarrier: true } : {}),
            },
        };
    }
    const projected = toWorkerTranscriptMessage(message, "inference");
    if (!projected) {
        throw new Error(`Unsupported inference message role: ${message.role}`);
    }
    return projected;
}
export function toWorkerInferenceContext(context) {
    const windowed = windowWorkerReplayMessages(context.messages, WORKER_INFERENCE_MAX_CONTEXT_MESSAGES);
    if (windowed.kind === "provider-replay-unavailable") {
        return windowed;
    }
    const messages = [];
    for (const message of windowed.messages) {
        const projected = toWorkerInferenceMessage(message);
        if (projected.kind === "provider-replay-unavailable") {
            return projected;
        }
        messages.push(projected.message);
    }
    return {
        kind: "complete",
        context: {
            ...(context.systemPrompt === undefined ? {} : { systemPrompt: context.systemPrompt }),
            messages,
            ...(context.tools
                ? {
                    tools: context.tools.map((tool) => ({
                        name: tool.name,
                        description: tool.description,
                        parameters: structuredClone(tool.parameters),
                    })),
                }
                : {}),
        },
    };
}
export function createWorkerTranscriptRuntime(client) {
    const pendingTranscriptMessages = [];
    const onMessagePersisted = (message) => {
        const projected = toWorkerTranscriptMessage(message, "transcript");
        if (!projected) {
            return;
        }
        if (projected.kind === "provider-replay-unavailable") {
            throw new Error(`Worker transcript cannot persist authoritative provider replay: ${projected.details.reason}.`);
        }
        if (!isWorkerTranscriptMessageFrameSafe(projected.message)) {
            throw new Error("Worker transcript message exceeds the protocol payload limit.");
        }
        pendingTranscriptMessages.push(projected.message);
    };
    const flushTranscript = async () => {
        while (pendingTranscriptMessages.length > 0) {
            const batch = pendingTranscriptMessages.slice(0, WORKER_TRANSCRIPT_MAX_BATCH_MESSAGES);
            await client.commit(batch);
            pendingTranscriptMessages.splice(0, batch.length);
        }
    };
    let sessionWriteQueue = Promise.resolve();
    const withSessionWriteSettlement = (operation) => {
        const result = sessionWriteQueue.then(async () => {
            const value = await operation();
            await flushTranscript();
            return value;
        });
        sessionWriteQueue = result.then(() => undefined, () => undefined);
        return result;
    };
    return { onMessagePersisted, withSessionWriteSettlement };
}
