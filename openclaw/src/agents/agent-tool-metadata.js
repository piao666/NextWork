import { copyPluginToolMeta, getPluginToolMeta } from "../plugins/tool-metadata.js";
import { copyBeforeToolCallHookMarker } from "./before-tool-call-metadata.js";
import { copyChannelAgentToolMeta } from "./channel-tool-metadata.js";
import { copyCodeModeControlToolIdentity } from "./code-mode-control-tools.js";
import { copyCronScheduledToolProjection } from "./exec-tool-target-pinning.js";
import { copyInternalToolExecutionPreparer } from "./runtime/internal-hooks.js";
import { copyToolTerminalPresentation } from "./tool-terminal-presentation.js";
const actionDescriptors = new WeakMap();
export function bindAgentToolActionDescriptor(tool, descriptor) {
    actionDescriptors.set(tool, descriptor);
}
export function getAgentToolActionDescriptor(tool) {
    return actionDescriptors.get(tool);
}
function copyAgentToolActionDescriptor(source, target) {
    const descriptor = actionDescriptors.get(source);
    if (descriptor) {
        actionDescriptors.set(target, descriptor);
    }
}
/** Preserve only the metadata owned by a before-tool-call wrapper rebuild. */
export function copyBeforeToolCallWrapperMetadata(source, target) {
    copyPluginToolMeta(source, target);
    // SAFETY: both metadata owners attach to the same runtime tool object shape.
    copyChannelAgentToolMeta(source, target);
    copyToolTerminalPresentation(source, target);
    copyAgentToolActionDescriptor(source, target);
}
/** Bind the broad family at final assembly from private, process-stable owner metadata. */
export function bindAssembledAgentToolActionDescriptor(tool) {
    if (actionDescriptors.has(tool)) {
        return;
    }
    const kind = getPluginToolMeta(tool)?.kind;
    const memory = kind === "memory" || (Array.isArray(kind) && kind.includes("memory"));
    actionDescriptors.set(tool, memory ? { family: "data", operation: "memory" } : { family: "tool", operation: "openclaw" });
}
/**
 * Preserve identity-backed tool metadata that object spread cannot carry.
 * Losing it detaches policy, hooks, presentation, and control-flow ownership.
 */
export function copyAgentToolMetadata(source, target) {
    if (source === target) {
        return target;
    }
    copyPluginToolMeta(source, target);
    copyChannelAgentToolMeta(source, target);
    copyBeforeToolCallHookMarker(source, target);
    copyToolTerminalPresentation(source, target);
    copyCodeModeControlToolIdentity(source, target);
    copyCronScheduledToolProjection(source, target);
    copyInternalToolExecutionPreparer(source, target);
    copyAgentToolActionDescriptor(source, target);
    return target;
}
