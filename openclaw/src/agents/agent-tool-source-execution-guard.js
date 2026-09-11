import { copyAgentToolMetadata } from "./agent-tool-metadata.js";
const sourceExecutionGuards = new WeakMap();
/** Bind a host-owned guard without mutating a tool that another attempt may reuse. */
export function bindAgentToolSourceExecutionGuard(tool, guard) {
    const bound = copyAgentToolMetadata(tool, { ...tool });
    sourceExecutionGuards.set(bound, guard);
    return bound;
}
export function copyAgentToolSourceExecutionGuard(source, target) {
    const guard = sourceExecutionGuards.get(source);
    if (guard) {
        sourceExecutionGuards.set(target, guard);
    }
}
export function runAgentToolSourceExecutionGuard(tool) {
    sourceExecutionGuards.get(tool)?.();
}
