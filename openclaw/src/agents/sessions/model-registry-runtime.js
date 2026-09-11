import { createApiRegistry, createLlmRuntime, } from "@openclaw/ai";
import { registerBuiltInApiProviders } from "@openclaw/ai/providers";
import "../ai-transport-runtime-host.js";
import { bindStreamLlmRuntime } from "../../llm/model-runtime-binding.js";
const modelRegistryRuntimes = new WeakMap();
function resetApiRegistry(runtime) {
    runtime.apiRegistry.clearApiProviders();
    registerBuiltInApiProviders(runtime.apiRegistry);
}
/** Creates the runtime facts owned by one model-registry lifecycle. */
export function initializeModelRegistryRuntime(owner) {
    const apiRegistry = createApiRegistry();
    const llmRuntime = createLlmRuntime(apiRegistry);
    const runtime = { apiRegistry, llmRuntime };
    bindStreamLlmRuntime(llmRuntime.streamSimple, llmRuntime);
    resetApiRegistry(runtime);
    modelRegistryRuntimes.set(owner, runtime);
}
/** Returns the prepared runtime facts for one model-registry lifecycle. */
export function getModelRegistryRuntime(owner) {
    const runtime = modelRegistryRuntimes.get(owner);
    if (!runtime) {
        throw new Error("Model registry runtime is not initialized");
    }
    return runtime;
}
export function resetModelRegistryRuntime(owner) {
    resetApiRegistry(getModelRegistryRuntime(owner));
}
