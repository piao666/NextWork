/**
 * Plugin Hook Runner
 *
 * Provides utilities for executing plugin lifecycle hooks with proper
 * error handling and priority ordering.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { clampPositiveTimerTimeoutMs } from "@openclaw/normalization-core/number-coercion";
import { isPromiseLike } from "@openclaw/normalization-core/promise-like";
import { createToolPolicyMatcher } from "../agents/tool-policy-match.js";
import { attachToolAllowlistIntersection, expandToolGroups, normalizeToolList, normalizeToolPolicyName, readToolAllowlistIntersection, } from "../agents/tool-policy.js";
import { recordRuntimeActionDecision } from "../audit/runtime-action-decision.js";
import { copyReplyPayloadMetadata } from "../auto-reply/reply-payload.js";
import { formatHookErrorForLog } from "../hooks/fire-and-forget.js";
import { formatErrorMessage } from "../infra/errors.js";
import { concatOptionalTextSegments } from "../shared/text/join-segments.js";
import { isHookDecision, } from "./hook-decision-types.js";
import { cloneHookIsolationValue, HookIsolationError } from "./hook-isolation.js";
import { isPluginHookReplyDispatchKind } from "./hook-types.js";
import { withPluginSubagentRequesterContext, } from "./runtime/subagent-requester-context.js";
import { createPluginToolMatcherScope, pluginToolMatcherCoversTool, } from "./tool-hook-matcher.js";
const DEFAULT_VOID_HOOK_TIMEOUT_MS_BY_HOOK = {
    agent_end: 30000,
    channel_pairing_requested: 2000,
    // Defensive default for the compaction lifecycle hooks. Without a budget an
    // unresponsive handler runs fully unbounded, and in the codex agent harness
    // these hooks fire on the serialized notification queue
    // (event-projector handleItemStarted awaits before_compaction / after_compaction
    // for a contextCompaction item), so a hung handler freezes every later codex
    // notification — including turn/completed — and the whole turn hangs. These
    // hooks can legitimately do real work (e.g. a memory flush), so the budget
    // matches agent_end's 30s rather than the tighter modifying-hook defaults.
    // The runner is fail-open for void hooks, so a timed-out handler is logged
    // and compaction proceeds.
    before_compaction: 30000,
    after_compaction: 30000,
    skill_changed: 30000,
    skill_proposal_changed: 30000,
    // Shutdown hooks share the Gateway's five-second teardown budget. They fail
    // open after logging so one plugin cannot consume the process watchdog.
    gateway_stop: 5000,
};
const DEFAULT_MODIFYING_HOOK_TIMEOUT_MS_BY_HOOK = {
    before_agent_run: 15000,
    // Policy hooks fail closed in the global runner. A bounded timeout turns a
    // stalled policy process into a denial instead of freezing the operation.
    before_install: 15000,
    before_tool_call: 15000,
    // Terminal finalization hooks sit on the runner's completion path. A hung
    // handler must not freeze final delivery or keep compaction retry recovery
    // unresolved; timeout fail-opens with the original final answer.
    before_agent_finalize: 15000,
    before_prompt_build: 15000,
    // Outbound modifying hooks run inside the serialized reply delivery lane.
    // A hung plugin must fail open so later hooks and queued replies can settle.
    message_sending: 15000,
    reply_payload_sending: 15000,
    resolve_exec_env: 15000,
    skill_proposal_evaluate: 120000,
};
function deepFreezeHookValue(value, seen = new WeakSet()) {
    if ((typeof value !== "object" && typeof value !== "function") || value === null) {
        return value;
    }
    const object = value;
    if (seen.has(object)) {
        return value;
    }
    seen.add(object);
    for (const child of Object.values(object)) {
        deepFreezeHookValue(child, seen);
    }
    return Object.freeze(value);
}
/**
 * Get hooks for a specific hook name, sorted by priority (higher first).
 */
function getHooksForName(registry, hookName, ctx, toolName) {
    return registry.typedHooks
        .filter((hook) => {
        if (hook.hookName !== hookName) {
            return false;
        }
        if (hookName === "reply_dispatch" && hook.eligibleDispatchKinds !== undefined) {
            const kind = typeof ctx === "object" && ctx !== null && "dispatchKind" in ctx
                ? ctx.dispatchKind
                : undefined;
            // Unknown callers cannot prove exclusion from a hook, including during recovery checks.
            return !isPluginHookReplyDispatchKind(kind) || hook.eligibleDispatchKinds.includes(kind);
        }
        if (hookName !== "before_agent_reply" || hook.eligibleTriggers === undefined) {
            return true;
        }
        const trigger = typeof ctx === "object" && ctx !== null && "trigger" in ctx
            ? ctx.trigger
            : undefined;
        return (typeof trigger === "string" &&
            hook.eligibleTriggers.includes(trigger));
    })
        .filter((hook) => toolName === undefined || pluginToolMatcherCoversTool(hook.matcher, toolName))
        .toSorted((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
}
export function getToolHookMatcherScope(registry, hookName) {
    return createPluginToolMatcherScope(getHooksForName(registry, hookName).map((registration) => registration.matcher));
}
function getHooksForNameAndPlugin(registry, hookName, pluginId) {
    return getHooksForName(registry, hookName).filter((hook) => hook.pluginId === pluginId);
}
/**
 * Create a hook runner for a specific registry.
 */
export function createHookRunner(registry, options = {}) {
    const logger = options.logger;
    const catchErrors = options.catchErrors ?? true;
    const failurePolicyByHook = {
        before_agent_run: "fail-closed",
        ...options.failurePolicyByHook,
    };
    const voidHookTimeoutMsByHook = {
        ...DEFAULT_VOID_HOOK_TIMEOUT_MS_BY_HOOK,
        ...options.voidHookTimeoutMsByHook,
    };
    const modifyingHookTimeoutMsByHook = {
        ...DEFAULT_MODIFYING_HOOK_TIMEOUT_MS_BY_HOOK,
        ...options.modifyingHookTimeoutMsByHook,
    };
    // Prompt-build hooks may start nested agent runs through any caller. The
    // mutable token lets detached descendants dispatch after the outer run settles.
    const beforePromptBuildDispatch = new AsyncLocalStorage();
    const runtimeDecisionScopeId = randomUUID();
    let runtimeDecisionOrdinal = 0;
    const shouldCatchHookErrors = (hookName) => catchErrors && (failurePolicyByHook[hookName] ?? "fail-open") === "fail-open";
    const recordBeforeToolCallDecision = (params) => {
        if (!params.receiptAuthority) {
            return;
        }
        try {
            if (params.receiptAuthority() === false) {
                return;
            }
        }
        catch {
            return;
        }
        const failed = params.failOpen !== undefined;
        const blocked = params.result?.block === true || params.failOpen === false;
        recordRuntimeActionDecision({
            token: params.token,
            family: "plugin",
            operation: "before_tool_call",
            outcome: blocked ? "denied" : params.failOpen ? "unknown" : "allowed",
            coverageState: blocked || !failed ? "enforced" : "unknown",
            reasonCode: failed
                ? params.failOpen
                    ? "plugin_hook_failed_open"
                    : "plugin_hook_failed_closed"
                : blocked
                    ? "plugin_hook_blocked"
                    : params.result?.requireApproval
                        ? "plugin_hook_approval_required"
                        : "plugin_hook_allowed",
            owner: "plugin-hook",
            decisionBoundary: "plugin.before-tool-call",
            policyRefs: ["plugin-hook:before-tool-call"],
            summary: failed
                ? params.failOpen
                    ? "A plugin hook failed open, so its policy outcome is unknown."
                    : "A plugin hook failed closed before tool execution."
                : blocked
                    ? "A registered plugin hook denied tool execution."
                    : params.result?.requireApproval
                        ? "A registered plugin hook required a separate owner-native approval decision."
                        : "A registered plugin hook allowed tool execution to continue.",
            missingEvidence: params.failOpen ? ["plugin.hook_decision"] : [],
            remediation: params.failOpen
                ? [
                    {
                        code: "repair_plugin_hook",
                        text: "Inspect the registered plugin hook failure before relying on this action.",
                    },
                ]
                : [],
            discriminator: JSON.stringify([
                params.hook.pluginId,
                params.hook.registrationId ?? null,
                params.event.toolCallId ?? null,
                ++runtimeDecisionOrdinal,
                params.event.toolName,
                runtimeDecisionScopeId,
            ]),
        });
    };
    const firstDefined = (prev, next) => prev ?? next;
    const lastDefined = (prev, next) => next ?? prev;
    const stickyTrue = (prev, next) => prev === true || next === true ? true : undefined;
    const toPluginReplyPayload = (payload) => {
        const { trustedLocalMedia: _trustedLocalMedia, ...visiblePayload } = payload;
        return structuredClone(visiblePayload);
    };
    const areMediaUrlArraysEqual = (left, right) => {
        const normalizedLeft = left ?? [];
        const normalizedRight = right ?? [];
        return (normalizedLeft.length === normalizedRight.length &&
            normalizedLeft.every((value, index) => value === normalizedRight[index]));
    };
    const preservesTrustedMediaRefs = (previous, next) => {
        return (previous.trustedLocalMedia === true &&
            previous.mediaUrl === next.mediaUrl &&
            areMediaUrlArraysEqual(previous.mediaUrls, next.mediaUrls));
    };
    const acceptPluginReplyPayload = (previous, next) => {
        const { trustedLocalMedia: _trustedLocalMedia, ...safePayload } = next;
        const clonedPayload = structuredClone(safePayload);
        const acceptedPayload = preservesTrustedMediaRefs(previous, clonedPayload)
            ? { ...clonedPayload, trustedLocalMedia: true }
            : clonedPayload;
        return copyReplyPayloadMetadata(previous, acceptedPayload);
    };
    const mergeBeforeModelResolve = (acc, next) => ({
        // Keep the first defined override so higher-priority hooks win.
        modelOverride: firstDefined(acc?.modelOverride, next.modelOverride),
        providerOverride: firstDefined(acc?.providerOverride, next.providerOverride),
    });
    const normalizeHookToolsAllow = (value) => {
        if (value === undefined) {
            return undefined;
        }
        if (!Array.isArray(value)) {
            return [];
        }
        if (value.some((entry) => typeof entry !== "string")) {
            return [];
        }
        return value;
    };
    const readHookToolsAllowRestrictions = (value) => {
        const normalized = normalizeHookToolsAllow(value);
        if (normalized === undefined) {
            return [];
        }
        const attached = Array.isArray(value) ? readToolAllowlistIntersection(value) : undefined;
        return attached
            ? attached.map((restriction) => normalizeHookToolsAllow(restriction) ?? [])
            : [normalized];
    };
    const intersectToolsAllow = (left, right) => {
        if (left === undefined) {
            return right;
        }
        if (left.length === 0 || right.length === 0) {
            return [];
        }
        const normalizedLeft = normalizeToolList(expandToolGroups(left));
        const normalizedRight = normalizeToolList(expandToolGroups(right));
        if (normalizedLeft.includes("*")) {
            return normalizedRight;
        }
        if (normalizedRight.includes("*")) {
            return normalizedLeft;
        }
        const matchesLeft = createToolPolicyMatcher({ allow: normalizedLeft });
        const matchesRight = createToolPolicyMatcher({ allow: normalizedRight });
        return [...new Set(normalizeToolList([...normalizedLeft, ...normalizedRight]))].filter((name) => matchesLeft(name) && matchesRight(name));
    };
    const mergeBeforePromptBuild = (acc, next) => {
        const toolRestrictions = [
            ...readHookToolsAllowRestrictions(acc?.toolsAllow),
            ...readHookToolsAllowRestrictions(next.toolsAllow),
        ];
        const toolsAllow = toolRestrictions.length === 0
            ? undefined
            : attachToolAllowlistIntersection([
                ...(toolRestrictions.reduce(intersectToolsAllow, undefined) ??
                    []),
            ], toolRestrictions);
        return {
            // Keep the first defined system prompt so higher-priority hooks win.
            systemPrompt: firstDefined(acc?.systemPrompt, next.systemPrompt),
            prependContext: concatOptionalTextSegments({
                left: acc?.prependContext,
                right: next.prependContext,
            }),
            appendContext: concatOptionalTextSegments({
                left: acc?.appendContext,
                right: next.appendContext,
            }),
            ...(toolsAllow !== undefined ? { toolsAllow } : {}),
            prependSystemContext: concatOptionalTextSegments({
                left: acc?.prependSystemContext,
                right: next.prependSystemContext,
            }),
            appendSystemContext: concatOptionalTextSegments({
                left: acc?.appendSystemContext,
                right: next.appendSystemContext,
            }),
        };
    };
    const mergeAgentTurnPrepare = (acc, next) => ({
        prependContext: concatOptionalTextSegments({
            left: acc?.prependContext,
            right: next.prependContext,
        }),
        appendContext: concatOptionalTextSegments({
            left: acc?.appendContext,
            right: next.appendContext,
        }),
    });
    const mergeBeforeAgentFinalize = (acc, next) => {
        const normalizeRetry = (retry) => {
            const instruction = typeof retry?.instruction === "string" ? retry.instruction.trim() : "";
            if (!instruction) {
                return undefined;
            }
            return {
                ...retry,
                instruction,
            };
        };
        const readRetryCandidates = (result) => {
            if (!result || result.action !== "revise") {
                return [];
            }
            const candidateList = result
                .retryCandidates;
            if (Array.isArray(candidateList) && candidateList.length > 0) {
                return candidateList
                    .map((retry) => normalizeRetry(retry))
                    .filter((retry) => retry !== undefined);
            }
            const retry = normalizeRetry(result.retry);
            return retry ? [retry] : [];
        };
        const attachRetryCandidates = (result, candidates) => {
            if (result.action !== "revise" || candidates.length <= 1) {
                return result;
            }
            Object.defineProperty(result, "retryCandidates", {
                configurable: true,
                enumerable: false,
                value: candidates,
            });
            return result;
        };
        if (acc?.action === "finalize") {
            return acc;
        }
        if (next.action === "finalize") {
            return { action: "finalize", reason: next.reason };
        }
        if (acc?.action === "revise" && next.action === "revise") {
            const retryCandidates = [...readRetryCandidates(acc), ...readRetryCandidates(next)];
            const retry = retryCandidates[0];
            return attachRetryCandidates({
                action: "revise",
                reason: concatOptionalTextSegments({
                    left: acc.reason,
                    right: next.reason,
                }),
                ...(retry ? { retry } : {}),
            }, retryCandidates);
        }
        if (acc?.action === "revise") {
            return acc;
        }
        if (next.action === "revise") {
            const retry = normalizeRetry(next.retry);
            return {
                action: "revise",
                reason: next.reason,
                ...(retry ? { retry } : {}),
            };
        }
        return next.action === "continue" ? { action: "continue", reason: next.reason } : (acc ?? next);
    };
    const mergeSubagentDeliveryTargetResult = (acc, next) => {
        if (acc?.origin) {
            return acc;
        }
        return next;
    };
    const handleHookError = (params) => {
        const msg = `[hooks] ${params.hookName} handler from ${params.pluginId} failed: ${formatHookErrorForLog(params.error)}`;
        if (shouldCatchHookErrors(params.hookName)) {
            logger?.error(msg);
            return;
        }
        throw new Error(msg, { cause: params.error });
    };
    const sanitizeHookError = (error) => {
        const raw = formatErrorMessage(error);
        const firstLine = raw.split("\n")[0]?.trim();
        return firstLine || "unknown error";
    };
    const getPluginPackageVersion = (pluginId) => registry.plugins.find((plugin) => plugin.id === pluginId)?.packageVersion;
    const normalizePositiveTimeoutMs = (timeoutMs) => {
        return clampPositiveTimerTimeoutMs(timeoutMs);
    };
    const getVoidHookTimeoutMs = (hookName, hook) => normalizePositiveTimeoutMs(hook.timeoutMs) ??
        normalizePositiveTimeoutMs(voidHookTimeoutMsByHook[hookName]);
    const getModifyingHookTimeoutMs = (hookName, hook) => normalizePositiveTimeoutMs(hook.timeoutMs) ??
        normalizePositiveTimeoutMs(modifyingHookTimeoutMsByHook[hookName]);
    const getClaimingHookTimeoutMs = (hook) => normalizePositiveTimeoutMs(hook.timeoutMs);
    const withHookTimeout = async (promise, timeoutMs, optionsResult = {}) => {
        let timer;
        const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => {
                reject(new Error(`timed out after ${timeoutMs}ms`));
            }, timeoutMs);
            if (optionsResult.unref) {
                timer.unref?.();
            }
        });
        try {
            return await Promise.race([promise, timeout]);
        }
        finally {
            if (timer) {
                clearTimeout(timer);
            }
        }
    };
    const runSyncMessageHookStep = (hook, hookName, event, message, ctx) => {
        try {
            const handler = hook.handler;
            const result = handler({ ...event, message }, ctx);
            if (isPromiseLike(result)) {
                // Sync-only hooks ignore async results; observe rejections so the global fatal handler cannot crash.
                void Promise.resolve(result).catch(() => undefined);
                const msg = `[hooks] ${hookName} handler from ${hook.pluginId} returned a Promise; ` +
                    `this hook is synchronous and the result was ignored.`;
                if (!shouldCatchHookErrors(hookName)) {
                    throw new Error(msg);
                }
                logger?.warn?.(msg);
                return undefined;
            }
            if (!result) {
                return undefined;
            }
            if (hookName === "before_message_write" && result.block) {
                return { block: true };
            }
            const nextMessage = result.message;
            return nextMessage ? { message: nextMessage } : undefined;
        }
        catch (err) {
            const msg = `[hooks] ${hookName} handler from ${hook.pluginId} failed: ${String(err)}`;
            if (shouldCatchHookErrors(hookName)) {
                logger?.error(msg);
                return undefined;
            }
            throw new Error(msg, { cause: err });
        }
    };
    const runSyncMessageHooks = (hookName, event, ctx) => {
        const hooks = getHooksForName(registry, hookName);
        if (hooks.length === 0) {
            return undefined;
        }
        let current = event.message;
        for (const hook of hooks) {
            const result = runSyncMessageHookStep(hook, hookName, event, current, ctx);
            if (result?.block) {
                return { message: current, block: true };
            }
            if (result?.message) {
                current = result.message;
            }
        }
        return { message: current };
    };
    /**
     * Run a hook that doesn't return a value (fire-and-forget style).
     * All handlers are executed in parallel for performance.
     */
    async function runVoidHook(hookName, event, ctx, optionsValue = {}, matcherToolName) {
        const hooks = getHooksForName(registry, hookName, undefined, matcherToolName);
        if (hooks.length === 0) {
            return;
        }
        logger?.debug?.(`[hooks] running ${hookName} (${hooks.length} handlers)`);
        const promises = hooks.map(async (hook) => {
            try {
                const promise = Promise.resolve(hook.handler(event, ctx));
                const timeoutMs = getVoidHookTimeoutMs(hookName, hook);
                if (timeoutMs) {
                    await withHookTimeout(promise, timeoutMs, { unref: optionsValue.unrefTimeout ?? true });
                }
                else {
                    await promise;
                }
            }
            catch (err) {
                handleHookError({ hookName, pluginId: hook.pluginId, error: err });
            }
        });
        await Promise.all(promises);
    }
    function bindVoidHook(hookName) {
        return async (event, ctx) => runVoidHook(hookName, event, ctx);
    }
    /**
     * Run a hook that can return a modifying result.
     * Handlers are executed sequentially in priority order, and results are merged.
     */
    async function runModifyingHook(hookName, event, ctx, policy = {}, matcherToolName) {
        const hooks = getHooksForName(registry, hookName, undefined, matcherToolName);
        const selectedHooks = policy.includeRegistration
            ? hooks.filter(policy.includeRegistration)
            : hooks;
        if (selectedHooks.length === 0) {
            return undefined;
        }
        logger?.debug?.(`[hooks] running ${hookName} (${selectedHooks.length} handlers, sequential)`);
        let result;
        for (const hook of selectedHooks) {
            policy.assertHandlerBoundaryActive?.();
            let shouldStop = false;
            try {
                const handler = hook.handler;
                const handlerEvent = policy.isolateEventPerHandler
                    ? cloneHookIsolationValue(hookName, event)
                    : event;
                const promise = Promise.resolve(handler(handlerEvent, ctx));
                const timeoutMs = getModifyingHookTimeoutMs(hookName, hook);
                const handlerResult = timeoutMs ? await withHookTimeout(promise, timeoutMs) : await promise;
                policy.onHandlerResult?.({ hook, result: handlerResult });
                const shouldMergeResult = handlerResult !== undefined && (handlerResult !== null || policy.mergeNullResults);
                if (shouldMergeResult) {
                    if (policy.mergeResults) {
                        result = policy.mergeResults(result, handlerResult, hook);
                    }
                    else {
                        result = handlerResult;
                    }
                    if (result && policy.shouldStop?.(result)) {
                        const terminalLabel = policy.terminalLabel ? ` ${policy.terminalLabel}` : "";
                        const priority = hook.priority ?? 0;
                        logger?.debug?.(`[hooks] ${hookName}${terminalLabel} decided by ${hook.pluginId} (priority=${priority}); skipping remaining handlers`);
                        policy.onTerminal?.({ hookName, pluginId: hook.pluginId, result });
                        shouldStop = true;
                    }
                }
            }
            catch (err) {
                const failOpen = !(err instanceof HookIsolationError) && shouldCatchHookErrors(hookName);
                policy.onHandlerError?.(hook, failOpen);
                if (err instanceof HookIsolationError) {
                    throw err;
                }
                handleHookError({ hookName, pluginId: hook.pluginId, error: err });
            }
            policy.assertHandlerBoundaryActive?.();
            if (shouldStop) {
                break;
            }
        }
        return result;
    }
    /**
     * Run a sequential claim hook where the first `{ handled: true }` result wins.
     */
    async function runClaimingHook(hookName, event, ctx, runHandler) {
        const hooks = getHooksForName(registry, hookName, ctx);
        if (hooks.length === 0) {
            return undefined;
        }
        logger?.debug?.(`[hooks] running ${hookName} (${hooks.length} handlers, first-claim wins)`);
        return await runClaimingHooksList(hooks, hookName, event, ctx, runHandler);
    }
    async function runClaimingHookForPlugin(hookName, pluginId, event, ctx) {
        const hooks = getHooksForNameAndPlugin(registry, hookName, pluginId);
        if (hooks.length === 0) {
            return undefined;
        }
        logger?.debug?.(`[hooks] running ${hookName} for ${pluginId} (${hooks.length} handlers, targeted)`);
        return await runClaimingHooksList(hooks, hookName, event, ctx);
    }
    async function runClaimingHooksList(hooks, hookName, event, ctx, runHandler) {
        for (const hook of hooks) {
            try {
                const invokeHandler = async () => {
                    const promise = Promise.resolve(hook.handler(event, ctx));
                    const timeoutMs = getClaimingHookTimeoutMs(hook);
                    return timeoutMs ? await withHookTimeout(promise, timeoutMs) : await promise;
                };
                const handlerResult = runHandler ? await runHandler(invokeHandler) : await invokeHandler();
                if (handlerResult?.handled) {
                    return handlerResult;
                }
            }
            catch (err) {
                handleHookError({ hookName, pluginId: hook.pluginId, error: err });
            }
        }
        return undefined;
    }
    async function runClaimingHookForPluginOutcome(hookName, pluginId, event, ctx) {
        const pluginLoaded = registry.plugins.some((plugin) => plugin.id === pluginId && plugin.status === "loaded");
        if (!pluginLoaded) {
            return { status: "missing_plugin" };
        }
        const hooks = getHooksForNameAndPlugin(registry, hookName, pluginId);
        if (hooks.length === 0) {
            return { status: "no_handler" };
        }
        logger?.debug?.(`[hooks] running ${hookName} for ${pluginId} (${hooks.length} handlers, targeted outcome)`);
        let firstError = null;
        for (const hook of hooks) {
            try {
                const promise = Promise.resolve(hook.handler(event, ctx));
                const timeoutMs = getClaimingHookTimeoutMs(hook);
                const handlerResult = timeoutMs ? await withHookTimeout(promise, timeoutMs) : await promise;
                if (handlerResult?.handled) {
                    return { status: "handled", result: handlerResult };
                }
            }
            catch (err) {
                firstError ??= sanitizeHookError(err);
                handleHookError({ hookName, pluginId: hook.pluginId, error: err });
            }
        }
        if (firstError) {
            return { status: "error", error: firstError };
        }
        return { status: "declined" };
    }
    // =========================================================================
    // Agent Hooks
    // =========================================================================
    function withAgentRunId(event, ctx) {
        if (event.runId || !ctx.runId) {
            return event;
        }
        return { ...event, runId: ctx.runId };
    }
    /**
     * Run before_model_resolve hook.
     * Allows plugins to override provider/model before model resolution.
     */
    async function runBeforeModelResolve(event, ctx) {
        return runModifyingHook("before_model_resolve", event, ctx, { mergeResults: mergeBeforeModelResolve });
    }
    /**
     * Run before_prompt_build hook.
     * Allows plugins to inject context and system prompt before prompt submission.
     */
    async function runBeforePromptBuild(event, ctx) {
        if (beforePromptBuildDispatch.getStore()?.active) {
            return undefined;
        }
        const token = { active: true };
        return await beforePromptBuildDispatch.run(token, async () => {
            try {
                return await runModifyingHook("before_prompt_build", event, ctx, {
                    mergeResults: mergeBeforePromptBuild,
                    includeRegistration: (registration) => registration.requiresToolAuthority !== true,
                });
            }
            finally {
                token.active = false;
            }
        });
    }
    /** Runs context enrichment only after the host has finalized the turn's tool surface. */
    async function runAuthorizedPromptBuild(event, ctx, params) {
        const sourceFingerprint = params.toolAuthorityFingerprint.trim();
        if (!sourceFingerprint) {
            return undefined;
        }
        const activeToolNames = [
            ...new Set(params.activeToolNames.map(normalizeToolPolicyName).filter(Boolean)),
        ].toSorted();
        const activeToolNameSet = new Set(activeToolNames);
        const token = { active: true };
        const assertActive = () => {
            if (!token.active) {
                throw new Error("prompt tool authority is no longer active");
            }
            params.assertHostActive();
        };
        const authority = Object.freeze({
            fingerprint: createHash("sha256")
                .update(sourceFingerprint)
                .update("\0")
                .update(activeToolNames.join("\0"))
                .digest("hex"),
            allows(toolName) {
                assertActive();
                return activeToolNameSet.has(normalizeToolPolicyName(toolName));
            },
            assertActive,
        });
        try {
            const result = await runModifyingHook("before_prompt_build", event, { ...ctx, toolAuthority: authority }, {
                mergeResults: mergeBeforePromptBuild,
                includeRegistration: (registration) => registration.requiresToolAuthority === true,
                assertHandlerBoundaryActive: assertActive,
            });
            if (!result) {
                return undefined;
            }
            return {
                ...(result.prependContext ? { prependContext: result.prependContext } : {}),
                ...(result.appendContext ? { appendContext: result.appendContext } : {}),
            };
        }
        finally {
            token.active = false;
        }
    }
    async function runAgentTurnPrepare(event, ctx) {
        return runModifyingHook("agent_turn_prepare", event, ctx, { mergeResults: mergeAgentTurnPrepare });
    }
    /**
     * Run before_agent_reply hook.
     * Allows plugins to intercept messages and return a synthetic reply,
     * short-circuiting the LLM agent. First handler to return { handled: true } wins.
     */
    async function runBeforeAgentReply(event, ctx) {
        return runClaimingHook("before_agent_reply", event, ctx);
    }
    /**
     * Run agent_end hook.
     * Allows plugins to analyze completed conversations.
     * Runs handlers in parallel.
     */
    async function runAgentEnd(event, ctx, optionsLocal) {
        return runVoidHook("agent_end", withAgentRunId(event, ctx), ctx, optionsLocal);
    }
    /**
     * Run before_agent_finalize hook.
     * Allows plugins to request one more model pass before a natural final reply
     * is accepted. This is not the user-facing /stop cancellation path.
     */
    async function runBeforeAgentFinalize(event, ctx) {
        return runModifyingHook("before_agent_finalize", withAgentRunId(event, ctx), ctx, { mergeResults: mergeBeforeAgentFinalize });
    }
    /**
     * Run before_compaction hook.
     */
    async function runBeforeCompaction(event, ctx) {
        return runVoidHook("before_compaction", event, ctx);
    }
    /**
     * Run after_compaction hook.
     */
    async function runAfterCompaction(event, ctx) {
        return runVoidHook("after_compaction", event, ctx);
    }
    // =========================================================================
    // Message Hooks
    // =========================================================================
    /**
     * Run inbound_claim hook.
     * Allows plugins to claim an inbound event before commands/agent dispatch.
     */
    async function runInboundClaim(event, ctx) {
        return runClaimingHook("inbound_claim", event, ctx);
    }
    async function runInboundClaimForPlugin(pluginId, event, ctx) {
        return runClaimingHookForPlugin("inbound_claim", pluginId, event, ctx);
    }
    async function runInboundClaimForPluginOutcome(pluginId, event, ctx) {
        return runClaimingHookForPluginOutcome("inbound_claim", pluginId, event, ctx);
    }
    /**
     * Run before_dispatch hook.
     * Allows plugins to inspect or handle a message before model dispatch.
     * First handler returning { handled: true } wins.
     */
    async function runBeforeDispatch(event, ctx, requester) {
        const runHandler = requester
            ? (run) => withPluginSubagentRequesterContext(requester, run)
            : undefined;
        return runClaimingHook("before_dispatch", event, ctx, runHandler);
    }
    /**
     * Run reply_dispatch hook.
     * Allows plugins to own reply dispatch before the default model path runs.
     * First handler returning { handled: true } wins.
     */
    async function runReplyDispatch(event, ctx) {
        return runClaimingHook("reply_dispatch", event, ctx);
    }
    /**
     * Run reply_payload_sending hook.
     * Allows plugins to modify or cancel normalized reply payloads before delivery.
     * Runs sequentially, passing each handler the latest payload.
     */
    async function runReplyPayloadSending(event, ctx) {
        const hooks = getHooksForName(registry, "reply_payload_sending");
        if (hooks.length === 0) {
            return undefined;
        }
        logger?.debug?.(`[hooks] running reply_payload_sending (${hooks.length} handlers, sequential)`);
        let currentPayload = event.payload;
        let result;
        for (const hook of hooks) {
            try {
                const handler = hook.handler;
                const promise = Promise.resolve(handler({ ...event, payload: toPluginReplyPayload(currentPayload) }, ctx));
                const timeoutMs = getModifyingHookTimeoutMs("reply_payload_sending", hook);
                const handlerResult = timeoutMs ? await withHookTimeout(promise, timeoutMs) : await promise;
                if (!handlerResult) {
                    continue;
                }
                if (handlerResult.payload !== undefined) {
                    currentPayload = acceptPluginReplyPayload(currentPayload, handlerResult.payload);
                }
                result = {
                    payload: currentPayload,
                    cancel: stickyTrue(result?.cancel, handlerResult.cancel),
                    reason: lastDefined(result?.reason, handlerResult.reason),
                };
                if (result.cancel === true) {
                    const priority = hook.priority ?? 0;
                    logger?.debug?.(`[hooks] reply_payload_sending cancel=true decided by ${hook.pluginId} (priority=${priority}); skipping remaining handlers`);
                    break;
                }
            }
            catch (err) {
                handleHookError({ hookName: "reply_payload_sending", pluginId: hook.pluginId, error: err });
            }
        }
        return result;
    }
    /**
     * Run message_sending hook.
     * Allows plugins to modify or cancel outgoing messages.
     * Runs sequentially.
     */
    async function runMessageSending(event, ctx) {
        return runModifyingHook("message_sending", event, ctx, {
            mergeResults: (acc, next) => {
                if (acc?.cancel === true) {
                    return acc;
                }
                return {
                    content: lastDefined(acc?.content, next.content),
                    cancel: stickyTrue(acc?.cancel, next.cancel),
                    cancelReason: lastDefined(acc?.cancelReason, next.cancelReason),
                    metadata: next.metadata ?? acc?.metadata,
                };
            },
            shouldStop: (result) => result.cancel === true,
            terminalLabel: "cancel=true",
        });
    }
    /**
     * Run before_agent_run gate hook.
     * Fires after session resolution and workspace preparation, before model inference.
     * Returns the most-restrictive pass/block decision from all handlers.
     * Handlers that return void are treated as pass.
     */
    async function runBeforeAgentRun(event, ctx) {
        let winningPluginId;
        const decision = await runModifyingHook("before_agent_run", event, ctx, {
            mergeResults: (_acc, next, reg) => {
                if (next === undefined || next === null) {
                    const normalized = {
                        outcome: "block",
                        reason: "before_agent_run returned an invalid decision",
                    };
                    winningPluginId = reg.pluginId;
                    return normalized;
                }
                const normalized = isHookDecision(next)
                    ? next
                    : {
                        outcome: "block",
                        reason: "before_agent_run returned an invalid decision",
                    };
                const merged = !_acc || (normalized.outcome === "block" && _acc.outcome !== "block")
                    ? normalized
                    : _acc;
                if (merged === normalized) {
                    winningPluginId = reg.pluginId;
                }
                return merged;
            },
            mergeNullResults: true,
            shouldStop: (result) => result?.outcome === "block",
            terminalLabel: "gate-decision",
        });
        if (!decision) {
            return undefined;
        }
        return { decision, pluginId: winningPluginId ?? "unknown" };
    }
    // Tool Hooks
    // =========================================================================
    /**
     * Run before_tool_call hook.
     * Allows plugins to modify or block tool calls.
     * Runs sequentially.
     */
    async function runBeforeToolCall(event, ctx, receipt) {
        return runModifyingHook("before_tool_call", event, ctx, {
            // A plugin may mutate its local event, but direct writes must not alter
            // the caller's params or the event observed by another plugin.
            isolateEventPerHandler: true,
            mergeResults: (acc, next, reg) => {
                if (acc?.block === true) {
                    return acc;
                }
                const approvalAlreadyRequested = acc?.requireApproval !== undefined;
                let params = lastDefined(acc?.params, next.params);
                if (approvalAlreadyRequested) {
                    params = acc?.params;
                }
                else if (next.requireApproval && params !== undefined) {
                    // Approval covers one detached snapshot. Later hooks may still
                    // block, but they cannot change what the operator reviewed.
                    params = cloneHookIsolationValue("before_tool_call", params);
                }
                return {
                    params,
                    block: stickyTrue(acc?.block, next.block),
                    blockReason: lastDefined(acc?.blockReason, next.blockReason),
                    requireApproval: acc?.requireApproval ??
                        (next.requireApproval
                            ? { ...next.requireApproval, pluginId: reg.pluginId }
                            : undefined),
                };
            },
            shouldStop: (result) => result.block === true,
            terminalLabel: "block=true",
            onHandlerResult: ({ hook, result }) => {
                receipt?.markOwnerDecision?.();
                recordBeforeToolCallDecision({
                    event,
                    hook,
                    token: receipt?.token,
                    result,
                    receiptAuthority: receipt?.assertAuthority,
                });
            },
            onHandlerError: (hook, failOpen) => {
                receipt?.markOwnerDecision?.();
                recordBeforeToolCallDecision({
                    event,
                    hook,
                    token: receipt?.token,
                    failOpen,
                    receiptAuthority: receipt?.assertAuthority,
                });
            },
        }, event.toolName);
    }
    /**
     * Run after_tool_call hook.
     * Runs in parallel (fire-and-forget).
     */
    async function runAfterToolCall(event, ctx) {
        return runVoidHook("after_tool_call", event, ctx, {}, event.toolName);
    }
    /**
     * Run tool_result_persist hook.
     *
     * This hook is intentionally synchronous: it runs in hot paths where session
     * transcripts are appended synchronously.
     *
     * Handlers are executed sequentially in priority order (higher first). Each
     * handler may return `{ message }` to replace the message passed to the next
     * handler.
     */
    function runToolResultPersist(event, ctx) {
        const result = runSyncMessageHooks("tool_result_persist", event, ctx);
        return result ? { message: result.message } : undefined;
    }
    // =========================================================================
    // Message Write Hooks
    // =========================================================================
    /**
     * Run before_message_write hook.
     *
     * This hook is intentionally synchronous: it runs on the hot path where
     * session transcripts are appended synchronously.
     *
     * Handlers are executed sequentially in priority order (higher first).
     * If any handler returns { block: true }, the message is NOT written
     * to the session JSONL and we return immediately.
     * If a handler returns { message }, the modified message replaces the
     * original for subsequent handlers and the final write.
     */
    function runBeforeMessageWrite(event, ctx) {
        const result = runSyncMessageHooks("before_message_write", event, ctx);
        if (result?.block) {
            return { block: true };
        }
        return result && result.message !== event.message ? { message: result.message } : undefined;
    }
    // =========================================================================
    // Session Hooks
    // =========================================================================
    /**
     * Run subagent_delivery_target hook.
     * Runs sequentially so channel plugins can deterministically resolve routing.
     */
    async function runSubagentDeliveryTarget(event, ctx) {
        return runModifyingHook("subagent_delivery_target", event, ctx, { mergeResults: mergeSubagentDeliveryTargetResult });
    }
    // =========================================================================
    // Gateway Hooks
    // =========================================================================
    async function runHeartbeatPromptContribution(event, ctx) {
        return runModifyingHook("heartbeat_prompt_contribution", event, ctx, { mergeResults: mergeAgentTurnPrepare });
    }
    // =========================================================================
    // Skill Hooks
    // =========================================================================
    /**
     * Run every registered proposal evaluator and retain its attribution.
     *
     * Evaluator failures are returned as data so Workshop can persist and show
     * them. A broken optional evaluator must not make proposal state unreadable.
     */
    async function runSkillProposalEvaluate(event, ctx) {
        const hookName = "skill_proposal_evaluate";
        const hooks = getHooksForName(registry, hookName);
        if (hooks.length === 0) {
            return [];
        }
        logger?.debug?.(`[hooks] running ${hookName} (${hooks.length} handlers, attributed)`);
        const immutableEvent = deepFreezeHookValue(structuredClone(event));
        return await Promise.all(hooks.map(async (hook) => {
            const pluginVersion = getPluginPackageVersion(hook.pluginId);
            const attribution = {
                evaluatorId: hook.registrationId ?? hook.pluginId,
                pluginId: hook.pluginId,
                ...(pluginVersion ? { pluginVersion } : {}),
            };
            try {
                const handler = hook.handler;
                const promise = Promise.resolve(handler(immutableEvent, ctx));
                const timeoutMs = getModifyingHookTimeoutMs(hookName, hook);
                const result = timeoutMs ? await withHookTimeout(promise, timeoutMs) : await promise;
                return result
                    ? Object.assign({}, attribution, { status: "completed", result })
                    : Object.assign({}, attribution, { status: "skipped" });
            }
            catch (error) {
                const message = sanitizeHookError(error);
                logger?.error(`[hooks] ${hookName} handler from ${hook.pluginId} failed: ${formatHookErrorForLog(error)}`);
                return Object.assign({}, attribution, { status: "error", error: message });
            }
        }));
    }
    async function runSkillProposalChanged(event, ctx) {
        const immutableEvent = deepFreezeHookValue(structuredClone(event));
        return runVoidHook("skill_proposal_changed", immutableEvent, ctx);
    }
    async function runSkillChanged(event, ctx) {
        const immutableEvent = deepFreezeHookValue(structuredClone(event));
        return runVoidHook("skill_changed", immutableEvent, ctx);
    }
    // =========================================================================
    // Skill Install Hooks
    // =========================================================================
    /**
     * Run before_install hook.
     * Allows plugins to augment scan findings or block installs.
     * Runs sequentially so higher-priority hooks can block before lower ones run.
     */
    async function runBeforeInstall(event, ctx) {
        return runModifyingHook("before_install", event, ctx, {
            mergeResults: (acc, next) => {
                if (acc?.block === true) {
                    return acc;
                }
                const mergedFindings = [...(acc?.findings ?? []), ...(next.findings ?? [])];
                return {
                    findings: mergedFindings.length > 0 ? mergedFindings : undefined,
                    block: stickyTrue(acc?.block, next.block),
                    blockReason: lastDefined(acc?.blockReason, next.blockReason),
                };
            },
            shouldStop: (result) => result.block === true,
            terminalLabel: "block=true",
        });
    }
    async function runResolveExecEnv(event, ctx) {
        const result = await runModifyingHook("resolve_exec_env", event, ctx, {
            mergeResults: (acc, next) => (acc ? { ...acc, ...next } : next),
        });
        return result ?? {};
    }
    // =========================================================================
    // Utility
    // =========================================================================
    function hasHooks(hookName, ctx) {
        if (ctx === undefined) {
            return registry.typedHooks.some((hook) => hook.hookName === hookName);
        }
        return getHooksForName(registry, hookName, ctx).length > 0;
    }
    /**
     * Get count of registered hooks for a given hook name.
     */
    function getHookCount(hookName) {
        return registry.typedHooks.filter((h) => h.hookName === hookName).length;
    }
    return {
        // Agent hooks
        runBeforeModelResolve,
        runAgentTurnPrepare,
        runBeforePromptBuild,
        runAuthorizedPromptBuild,
        runBeforeAgentReply,
        runModelCallStarted: bindVoidHook("model_call_started"),
        runModelCallEnded: bindVoidHook("model_call_ended"),
        runLlmInput: bindVoidHook("llm_input"),
        runLlmOutput: bindVoidHook("llm_output"),
        runBeforeAgentFinalize,
        runAgentEnd,
        runBeforeCompaction,
        runAfterCompaction,
        runBeforeReset: async (event, ctx) => runVoidHook("before_reset", event, ctx),
        // Lifecycle gate hooks
        runBeforeAgentRun,
        // Message hooks
        runInboundClaim,
        runInboundClaimForPlugin,
        runInboundClaimForPluginOutcome,
        runChannelPairingRequested: bindVoidHook("channel_pairing_requested"),
        runMessageReceived: bindVoidHook("message_received"),
        runBeforeDispatch,
        runReplyDispatch,
        runReplyPayloadSending,
        runMessageSending,
        runMessageSent: async (event, ctx) => runVoidHook("message_sent", event, ctx),
        // Tool hooks
        runBeforeToolCall,
        runAfterToolCall,
        runToolResultPersist,
        // Message write hooks
        runBeforeMessageWrite,
        // Session hooks
        runSessionStart: async (event, ctx) => runVoidHook("session_start", event, ctx),
        runSessionEnd: bindVoidHook("session_end"),
        runSubagentDeliveryTarget,
        runSubagentSpawned: async (event, ctx) => runVoidHook("subagent_spawned", event, ctx),
        runSubagentProgress: async (event, ctx) => runVoidHook("subagent_progress", event, ctx),
        runSubagentEnded: async (event, ctx) => runVoidHook("subagent_ended", event, ctx),
        // Gateway hooks
        runGatewayStart: async (event, ctx) => runVoidHook("gateway_start", event, ctx),
        runGatewayStop: bindVoidHook("gateway_stop"),
        runHeartbeatPromptContribution,
        runCronReconciled: bindVoidHook("cron_reconciled"),
        runCronChanged: bindVoidHook("cron_changed"),
        // Skill hooks
        runSkillProposalEvaluate,
        runSkillProposalChanged,
        runSkillChanged,
        // Install hooks
        runBeforeInstall,
        runResolveExecEnv,
        // Utility
        hasHooks,
        getHookCount,
    };
}
/* oxlint-disable max-lines -- TODO: split this grandfathered oversized file. */
