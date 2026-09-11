/**
 * Decodes HTML-entity escaped tool-call arguments in stream wrappers.
 */
import { decodeHtmlEntities } from "../../shared/html-entities.js";
import { visitObjectContentBlocks } from "../../shared/message-content-blocks.js";
/**
 * Decodes HTML entities inside streamed tool-call arguments before downstream execution.
 *
 * Some providers HTML-escape JSON-ish argument strings in tool-call content blocks; this wrapper
 * repairs only arguments, preserving user-facing assistant text exactly as emitted.
 */
/** Recursively decodes HTML entities in string leaves of an object graph. */
function decodeHtmlEntitiesInObject(value) {
    if (typeof value === "string") {
        return decodeHtmlEntities(value);
    }
    if (Array.isArray(value)) {
        return value.map(decodeHtmlEntitiesInObject);
    }
    if (value && typeof value === "object") {
        const result = {};
        for (const [key, entry] of Object.entries(value)) {
            result[key] = decodeHtmlEntitiesInObject(entry);
        }
        return result;
    }
    return value;
}
const decodedToolCallArguments = new WeakSet();
function decodeToolCallArgumentsHtmlEntitiesInMessage(message) {
    visitObjectContentBlocks(message, (block) => {
        const typedBlock = block;
        if (typedBlock.type !== "toolCall" ||
            typeof typedBlock.arguments !== "object" ||
            !typedBlock.arguments) {
            return;
        }
        if (decodedToolCallArguments.has(typedBlock.arguments)) {
            return;
        }
        const decoded = decodeHtmlEntitiesInObject(typedBlock.arguments);
        decodedToolCallArguments.add(decoded);
        typedBlock.arguments = decoded;
    });
}
function wrapStreamMessageObjects(stream, transformMessage) {
    const originalResult = stream.result.bind(stream);
    stream.result = async () => {
        const message = await originalResult();
        transformMessage(message);
        return message;
    };
    const originalAsyncIterator = stream[Symbol.asyncIterator].bind(stream);
    // Patch both final result and streamed partial/message events. Tool execution can consume either
    // path depending on provider wrapper shape, so one-sided decoding would leave escaped args live.
    stream[Symbol.asyncIterator] =
        function () {
            const iterator = originalAsyncIterator();
            return {
                async next() {
                    const result = await iterator.next();
                    if (!result.done && result.value && typeof result.value === "object") {
                        const event = result.value;
                        transformMessage(event.partial);
                        transformMessage(event.message);
                    }
                    return result;
                },
                async return(value) {
                    return iterator.return?.(value) ?? { done: true, value: undefined };
                },
                async throw(error) {
                    return iterator.throw?.(error) ?? { done: true, value: undefined };
                },
            };
        };
    return stream;
}
/** Wraps a stream function so tool-call arguments are decoded before consumers inspect them. */
export function createHtmlEntityToolCallArgumentDecodingWrapper(baseStreamFn) {
    return (model, context, options) => {
        const maybeStream = baseStreamFn(model, context, options);
        if (maybeStream && typeof maybeStream === "object" && "then" in maybeStream) {
            return Promise.resolve(maybeStream).then((stream) => wrapStreamMessageObjects(stream, decodeToolCallArgumentsHtmlEntitiesInMessage));
        }
        return wrapStreamMessageObjects(maybeStream, decodeToolCallArgumentsHtmlEntitiesInMessage);
    };
}
