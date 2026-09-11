/**
 * Extension-safe session SDK surface.
 *
 * Keep this barrel free of the session runtime and resource loader. The
 * extension loader imports it to virtualize `openclaw/plugin-sdk/agent-sessions`,
 * so importing loader-owned modules here creates runtime cycles.
 */
export { getAgentDir, PACKAGE_MANIFEST_VERSION as VERSION } from "../config.js";
export * from "./auth-storage.js";
export * from "./bash-executor.js";
export * from "./compaction/index.js";
export * from "./event-bus.js";
export { convertToLlm } from "./messages.js";
export * from "./model-registry.js";
export * from "./model-resolver.js";
export * from "./package-manager.js";
export * from "./session-manager.js";
export { FileSettingsStorage, InMemorySettingsStorage, SettingsManager, } from "./settings-manager.js";
export * from "./source-info.js";
export * from "./tools/index.js";
export { defineTool, isBashToolResult, isEditToolResult, isFindToolResult, isGrepToolResult, isLsToolResult, isReadToolResult, isToolCallEventType, isWriteToolResult, } from "./extensions/types.js";
export { wrapRegisteredTool, wrapRegisteredTools } from "./extensions/wrapper.js";
