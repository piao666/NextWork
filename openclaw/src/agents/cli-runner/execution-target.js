/** Preparation and execution must agree on the owner of private prompt context. */
export function resolveCliExecutionTarget(context) {
    const entry = context.params.sessionEntry;
    // Claude placement owns its CLI, auth, transcript, and exec tools together.
    if (context.backendId === "claude-cli" && entry?.execHost === "node") {
        const nodeId = entry.execNode?.trim();
        if (!nodeId) {
            throw new Error("node-placed Claude CLI session is missing execNode");
        }
        return {
            kind: "node",
            placement: { nodeId, ...(entry.execCwd?.trim() ? { cwd: entry.execCwd.trim() } : {}) },
        };
    }
    return context.execute && context.params.controlOperation !== "compact"
        ? { kind: "plugin", execute: context.execute }
        : { kind: "process" };
}
