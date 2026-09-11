// Default CLI dependency surface with lazy outbound channel send adapters.
import { normalizeChatChannelId } from "../channels/registry.js";
import { getOrCreatePromise } from "../shared/lazy-promise.js";
const NON_CHANNEL_DEP_KEYS = new Set([
    "__proto__",
    "constructor",
    "cron",
    "cronConfig",
    "cronEnabled",
    "defaultAgentId",
    "enqueueSystemEvent",
    "getQueueSize",
    "hasOwnProperty",
    "inspect",
    "log",
    "migrateOrphanedSessionKeys",
    "nowMs",
    "onEvent",
    "requestHeartbeat",
    "resolveSessionStorePath",
    "runHeartbeatOnce",
    "runIsolatedAgentJob",
    "runtime",
    "sendCronFailureAlert",
    "sessionStorePath",
    "storePath",
    "then",
    "toJSON",
    "toString",
    "valueOf",
]);
function resolveKnownChannelId(raw) {
    return normalizeChatChannelId(raw) ?? undefined;
}
// Per-channel module caches for lazy loading.
const senderCache = new Map();
/**
 * Create a lazy-loading send function proxy for a channel.
 * The channel's module is loaded on first call and cached for reuse.
 */
function createLazySender(channelId, loader) {
    return async (...args) => {
        const runtimeSend = await getOrCreatePromise(senderCache, channelId, async () => (await loader()).runtimeSend, { cacheRejections: false });
        return await runtimeSend.sendMessage(...args);
    };
}
export function createDefaultDeps() {
    // Proxy lookup preserves the historic deps.channelName shape without eagerly importing plugins.
    const deps = {};
    const resolveSender = (channelId) => createLazySender(channelId, async () => {
        const { createChannelOutboundRuntimeSend } = await import("./send-runtime/channel-outbound-send.js");
        return {
            runtimeSend: createChannelOutboundRuntimeSend({
                channelId: channelId,
                unavailableMessage: `${channelId} outbound adapter is unavailable.`,
            }),
        };
    });
    return new Proxy(deps, {
        get(target, property, receiver) {
            if (typeof property !== "string") {
                return Reflect.get(target, property, receiver);
            }
            const existing = Reflect.get(target, property, receiver);
            if (existing !== undefined || NON_CHANNEL_DEP_KEYS.has(property)) {
                return existing;
            }
            const channelId = resolveKnownChannelId(property);
            if (!channelId) {
                return existing;
            }
            // Synthesized senders re-enter the full channel adapter. Keep them off the
            // enumerable target so transport dependency mapping cannot inject them back into it.
            return resolveSender(channelId);
        },
    });
}
export { createOutboundSendDeps } from "./outbound-send-deps.js";
