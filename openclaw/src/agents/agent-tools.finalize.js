import { wrapToolWithAbortSignal } from "./agent-tools.abort.js";
import { rewrapToolWithBeforeToolCallHook, wrapToolWithBeforeToolCallHook, } from "./agent-tools.before-tool-call.wrapper.js";
import { applyToolAvailabilityDescriptions } from "./agent-tools.deferred-followup.js";
import { normalizeToolParameters } from "./agent-tools.schema.js";
import { isToolWrappedWithBeforeToolCallHook } from "./before-tool-call-metadata.js";
/** Apply the shared schema, hook, abort, and description wrappers to an authorized tool set. */
export function finalizeAgentTools(options) {
    const normalized = options.tools.map((tool) => normalizeToolParameters(tool, {
        modelProvider: options.modelProvider,
        modelId: options.modelId,
        modelCompat: options.modelCompat,
    }));
    options.recordToolPrepStage?.("schema-normalization");
    const hookOptions = {
        emitDiagnostics: options.emitBeforeToolCallDiagnostics,
        ...(options.approvalMode ? { approvalMode: options.approvalMode } : {}),
    };
    const withHooks = options.wrapBeforeToolCallHook === false
        ? normalized
        : normalized.map((tool) => isToolWrappedWithBeforeToolCallHook(tool)
            ? rewrapToolWithBeforeToolCallHook(tool, options.hookContext, hookOptions)
            : wrapToolWithBeforeToolCallHook(tool, options.hookContext, hookOptions));
    options.recordToolPrepStage?.("tool-hooks");
    const abortSignal = options.abortSignal;
    const withAbort = abortSignal
        ? withHooks.map((tool) => wrapToolWithAbortSignal(tool, abortSignal))
        : withHooks;
    options.recordToolPrepStage?.("abort-wrappers");
    const finalized = applyToolAvailabilityDescriptions(withAbort, {
        agentId: options.agentId,
    });
    options.recordToolPrepStage?.("deferred-followup-descriptions");
    return finalized;
}
