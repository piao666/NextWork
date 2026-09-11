import { extractModelDirective } from "../model.js";
import { isSessionDefaultDirectiveValue } from "../thinking.js";
import { extractElevatedDirective, extractExecDirective, extractFastDirective, extractReasoningDirective, extractStatusDirective, extractTraceDirective, extractThinkDirective, extractVerboseDirective, } from "./directives.js";
import { extractQueueDirective } from "./queue/directive.js";
const NATIVE_REPLY_DIRECTIVE_COMMANDS = {
    think: true,
    verbose: true,
    trace: true,
    fast: true,
    reasoning: true,
    elevated: true,
    exec: true,
    model: true,
    queue: true,
};
/** Resolves a registered command key without inferring directive ownership from slash text. */
export function resolveNativeReplyDirectiveCommand(commandKey) {
    return commandKey && Object.hasOwn(NATIVE_REPLY_DIRECTIVE_COMMANDS, commandKey)
        ? commandKey
        : undefined;
}
/** Parses supported inline directives in the same order they are stripped from text. */
export function parseInlineSessionDirectives(body, options) {
    const nativeCommand = options?.nativeCommand;
    let cleaned = body;
    let hasAnyDirective = false;
    const parseScopedDirective = (commandName, extract, enabled = true) => {
        const parsed = enabled && (!nativeCommand || nativeCommand === commandName)
            ? extract(cleaned)
            : { cleaned, hasDirective: false };
        cleaned = parsed.cleaned;
        hasAnyDirective ||= parsed.hasDirective;
        return parsed;
    };
    const think = parseScopedDirective("think", (value) => extractThinkDirective(value, { strict: nativeCommand === "think" }));
    const verbose = parseScopedDirective("verbose", (value) => extractVerboseDirective(value, { strict: nativeCommand === "verbose" }));
    const trace = parseScopedDirective("trace", (value) => extractTraceDirective(value, { strict: nativeCommand === "trace" }));
    const fast = parseScopedDirective("fast", (value) => extractFastDirective(value, { strict: nativeCommand === "fast" }));
    const reasoning = parseScopedDirective("reasoning", (value) => extractReasoningDirective(value, { strict: nativeCommand === "reasoning" }));
    const elevated = parseScopedDirective("elevated", (value) => extractElevatedDirective(value, { strict: nativeCommand === "elevated" }), !options?.disableElevated);
    const exec = parseScopedDirective("exec", extractExecDirective);
    const allowStatusDirective = options?.allowStatusDirective !== false && !nativeCommand;
    const { cleaned: statusCleaned, hasDirective: hasStatusDirective } = allowStatusDirective
        ? extractStatusDirective(cleaned)
        : { cleaned, hasDirective: false };
    cleaned = statusCleaned;
    hasAnyDirective ||= hasStatusDirective;
    const model = parseScopedDirective("model", (value) => extractModelDirective(value, {
        aliases: options?.modelAliases,
    }));
    const queue = parseScopedDirective("queue", extractQueueDirective);
    // Later directives see text cleaned by earlier directives; preserve that ordering.
    return {
        cleaned,
        ...(nativeCommand && hasAnyDirective
            ? {
                nativeCommand: {
                    name: nativeCommand,
                    ...(cleaned ? { unconsumedArguments: cleaned } : {}),
                },
            }
            : {}),
        hasThinkDirective: think.hasDirective,
        thinkLevel: think.thinkLevel,
        rawThinkLevel: think.rawLevel,
        clearThinkLevel: think.hasDirective && isSessionDefaultDirectiveValue(think.rawLevel),
        hasVerboseDirective: verbose.hasDirective,
        verboseLevel: verbose.verboseLevel,
        rawVerboseLevel: verbose.rawLevel,
        hasTraceDirective: trace.hasDirective,
        traceLevel: trace.traceLevel,
        rawTraceLevel: trace.rawLevel,
        hasFastDirective: fast.hasDirective,
        fastMode: fast.fastMode,
        rawFastMode: fast.rawLevel,
        clearFastMode: fast.hasDirective && isSessionDefaultDirectiveValue(fast.rawLevel),
        hasReasoningDirective: reasoning.hasDirective,
        reasoningLevel: reasoning.reasoningLevel,
        rawReasoningLevel: reasoning.rawLevel,
        hasElevatedDirective: elevated.hasDirective,
        elevatedLevel: elevated.elevatedLevel,
        rawElevatedLevel: elevated.rawLevel,
        hasExecDirective: exec.hasDirective,
        execHost: exec.execHost,
        execSecurity: exec.execSecurity,
        execAsk: exec.execAsk,
        execNode: exec.execNode,
        rawExecHost: exec.rawExecHost,
        rawExecSecurity: exec.rawExecSecurity,
        rawExecAsk: exec.rawExecAsk,
        rawExecNode: exec.rawExecNode,
        hasExecOptions: exec.hasExecOptions,
        invalidExecHost: exec.invalidHost,
        invalidExecSecurity: exec.invalidSecurity,
        invalidExecAsk: exec.invalidAsk,
        invalidExecNode: exec.invalidNode,
        hasStatusDirective,
        hasModelDirective: model.hasDirective,
        rawModelDirective: model.rawModel,
        rawModelProfile: model.rawProfile,
        rawModelRuntime: model.rawRuntime,
        modelDirectiveSource: model.source,
        modelScope: model.scope,
        modelScopeConflict: model.scopeConflict,
        hasQueueDirective: queue.hasDirective,
        queueMode: queue.queueMode,
        queueReset: queue.queueReset,
        rawQueueMode: queue.rawMode,
        debounceMs: queue.debounceMs,
        cap: queue.cap,
        dropPolicy: queue.dropPolicy,
        rawDebounce: queue.rawDebounce,
        rawCap: queue.rawCap,
        rawDrop: queue.rawDrop,
        hasQueueOptions: queue.hasOptions,
    };
}
