export const BEFORE_TOOL_CALL_WRAPPED = Symbol("beforeToolCallWrapped");
export const BEFORE_TOOL_CALL_DIAGNOSTIC_OPTIONS = Symbol("beforeToolCallDiagnosticOptions");
export const BEFORE_TOOL_CALL_SOURCE_TOOL = Symbol("beforeToolCallSourceTool");
export const BEFORE_TOOL_CALL_HOOK_CONTEXT = Symbol("beforeToolCallHookContext");
function withBeforeToolCallMetadata(tool) {
    return tool;
}
export function getBeforeToolCallSourceTool(tool) {
    return withBeforeToolCallMetadata(tool)[BEFORE_TOOL_CALL_SOURCE_TOOL];
}
export function getBeforeToolCallHookContext(tool) {
    return withBeforeToolCallMetadata(tool)[BEFORE_TOOL_CALL_HOOK_CONTEXT];
}
export function clearBeforeToolCallWrappedMarker(tool) {
    delete withBeforeToolCallMetadata(tool)[BEFORE_TOOL_CALL_WRAPPED];
}
/** Return true when a tool already carries the before_tool_call wrapper marker. */
export function isToolWrappedWithBeforeToolCallHook(tool) {
    return withBeforeToolCallMetadata(tool)[BEFORE_TOOL_CALL_WRAPPED] === true;
}
/** Toggle diagnostic event emission on an existing before_tool_call wrapper. */
export function setBeforeToolCallDiagnosticsEnabled(tool, enabled) {
    const options = withBeforeToolCallMetadata(tool)[BEFORE_TOOL_CALL_DIAGNOSTIC_OPTIONS];
    if (options) {
        options.emitDiagnostics = enabled;
    }
}
export function getBeforeToolCallDiagnosticOptions(tool) {
    return withBeforeToolCallMetadata(tool)[BEFORE_TOOL_CALL_DIAGNOSTIC_OPTIONS];
}
/** Copy before_tool_call marker metadata when another wrapper replaces a tool. */
export function copyBeforeToolCallHookMarker(source, target) {
    if (!isToolWrappedWithBeforeToolCallHook(source)) {
        return;
    }
    Object.defineProperty(target, BEFORE_TOOL_CALL_WRAPPED, {
        value: true,
        enumerable: true,
    });
    const diagnosticOptions = withBeforeToolCallMetadata(source)[BEFORE_TOOL_CALL_DIAGNOSTIC_OPTIONS];
    if (diagnosticOptions) {
        Object.defineProperty(target, BEFORE_TOOL_CALL_DIAGNOSTIC_OPTIONS, {
            value: diagnosticOptions,
            enumerable: false,
        });
    }
    const sourceTool = getBeforeToolCallSourceTool(source);
    if (sourceTool) {
        Object.defineProperty(target, BEFORE_TOOL_CALL_SOURCE_TOOL, {
            value: sourceTool,
            enumerable: false,
        });
    }
    const hookContext = getBeforeToolCallHookContext(source);
    Object.defineProperty(target, BEFORE_TOOL_CALL_HOOK_CONTEXT, {
        value: hookContext,
        enumerable: false,
    });
}
