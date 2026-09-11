/**
 * Splits SDK tools from OpenClaw tool definitions for provider calls.
 */
import { toToolDefinitions } from "../agent-tool-definition-adapter.js";
export function splitSdkTools(options) {
    const { tools, toolHookContext } = options;
    return {
        customTools: toToolDefinitions(tools, toolHookContext),
    };
}
