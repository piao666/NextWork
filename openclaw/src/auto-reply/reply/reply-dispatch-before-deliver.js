import { copyReplyPayloadMetadata } from "../reply-payload.js";
export const DEFAULT_BEFORE_DELIVER_TIMEOUT_MS = 15000;
const stagesByHook = new WeakMap();
function resolveTimeoutMs(options) {
    const timeoutMs = options?.timeoutMs ?? DEFAULT_BEFORE_DELIVER_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        throw new RangeError("beforeDeliver timeoutMs must be a positive finite number");
    }
    return timeoutMs;
}
export async function runReplyDispatchBeforeDeliverStage(stage, payload, info) {
    if (!stage.timeoutMs) {
        return await stage.hook(payload, info);
    }
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`beforeDeliver timed out after ${stage.timeoutMs}ms`)), stage.timeoutMs);
        timer.unref?.();
    });
    try {
        return await Promise.race([Promise.resolve(stage.hook(payload, info)), timeout]);
    }
    finally {
        clearTimeout(timer);
    }
}
function resolveStages(input) {
    if (!input) {
        return [];
    }
    const hook = typeof input === "function" ? input : input.hook;
    return (stagesByHook.get(hook) ?? [
        {
            hook,
            timeoutMs: resolveTimeoutMs(typeof input === "function" ? undefined : input.options),
        },
    ]);
}
export function composeReplyDispatchBeforeDeliver(...hooks) {
    const stages = hooks.flatMap(resolveStages);
    if (stages.length === 0) {
        return undefined;
    }
    const composed = async (payload, info) => {
        let current = payload;
        for (const stage of stages) {
            if (!current) {
                return null;
            }
            const next = await runReplyDispatchBeforeDeliverStage(stage, current, info);
            current = next ? copyReplyPayloadMetadata(current, next) : null;
        }
        return current;
    };
    stagesByHook.set(composed, stages);
    return composed;
}
export function markReplyDispatchBeforeDeliverDeadlineOwned(hook) {
    stagesByHook.set(hook, [{ hook }]);
    return hook;
}
