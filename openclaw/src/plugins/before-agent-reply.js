import { AsyncLocalStorage } from "node:async_hooks";
import { SILENT_REPLY_TOKEN } from "../auto-reply/tokens.js";
import { runOncePerAgentRun } from "../infra/agent-events.js";
import { resolveGlobalSingleton } from "../shared/global-singleton.js";
import { getGlobalHookRunner } from "./hook-runner-global.js";
import { isPluginHookAgentTrigger } from "./hook-types.js";
const BEFORE_AGENT_REPLY_OBSERVER_KEY = Symbol.for("openclaw.beforeAgentReply.observer");
const beforeAgentReplyObserver = resolveGlobalSingleton(BEFORE_AGENT_REPLY_OBSERVER_KEY, () => new AsyncLocalStorage());
/** Attaches durable admission bookkeeping without moving hook ownership out of the runner. */
export function withBeforeAgentReplyObserver(observer, run) {
    return beforeAgentReplyObserver.run({ ...observer }, run);
}
/** Preserves the full plugin reply contract, including private payload metadata. */
export function buildHandledBeforeAgentReplyPayloads(reply) {
    return [reply ?? { text: SILENT_REPLY_TOKEN }];
}
/** Runs the reply claim hook once for one admitted turn, across model fallbacks. */
export function runBeforeAgentReplyForTurn(params) {
    const trigger = params.trigger;
    if (!isPluginHookAgentTrigger(trigger)) {
        return Promise.resolve(undefined);
    }
    const context = { ...params.context, trigger };
    return runOncePerAgentRun(params.runId, "before_agent_reply", async () => {
        const hookRunner = getGlobalHookRunner();
        if (!hookRunner?.hasHooks("before_agent_reply", context)) {
            return undefined;
        }
        const observerScope = beforeAgentReplyObserver.getStore();
        // Nested agent runs inherit async context. Bind recovery to the first runner
        // so a hook-spawned child cannot checkpoint its parent's admitted turn.
        const observer = observerScope && (!observerScope.runId || observerScope.runId === params.runId)
            ? observerScope
            : undefined;
        if (observer && !observer.runId) {
            observer.runId = params.runId;
        }
        if ((await observer?.beforeDispatch()) === false) {
            return undefined;
        }
        params.onDispatch?.();
        let result = await hookRunner.runBeforeAgentReply(params.event, context);
        if (!result?.handled) {
            params.onDeclined?.();
        }
        if (observer) {
            result = await observer.afterDispatch(result);
        }
        return result;
    });
}
