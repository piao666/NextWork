/**
 * Wraps stream functions with pre-call message transforms.
 */
import { PROVIDER_CONTEXT_HANDOFF, } from "../../../../packages/ai/src/provider-types.js";
/** Wraps a stream function with a conditional message-list transform. */
export function wrapStreamFnWithMessageTransform(streamFn, transform, materializeProviderContext) {
    return (model, context, options) => {
        const messages = context?.messages;
        const nextMessages = Array.isArray(messages)
            ? transform(messages, model)
            : messages;
        const nextContext = Array.isArray(messages) && nextMessages !== messages
            ? {
                ...context,
                messages: nextMessages,
            }
            : context;
        if (!materializeProviderContext) {
            return streamFn(model, nextContext, options);
        }
        let availableContext = nextContext;
        const handoff = async () => {
            const captured = availableContext;
            availableContext = undefined;
            if (!captured) {
                throw new Error("provider context handoff already consumed");
            }
            options?.signal?.throwIfAborted();
            return await materializeProviderContext({
                context: captured,
                signal: options?.signal,
            });
        };
        return streamFn(model, nextContext, {
            ...options,
            [PROVIDER_CONTEXT_HANDOFF]: handoff,
        });
    };
}
