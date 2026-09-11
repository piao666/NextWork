export async function replaceSubagentRunAfterSteer(params) {
    return (await import("./subagent-registry.js")).replaceSubagentRunAfterSteerCore(params);
}
