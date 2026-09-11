import { resolveModelAsync } from "./embedded-agent-runner/model.js";
/** Bind every resolution in one completion to one prepared generation and store pair. */
export function createPreparedSimpleCompletionResolverContext(params) {
    const stores = params.preparedModelRuntime.createStores();
    const modelResolver = params.modelResolver ?? resolveModelAsync;
    return {
        preparedModelRuntime: params.preparedModelRuntime,
        workspaceDir: params.workspaceDir,
        modelResolver: (provider, modelId, agentDir, cfg, options) => modelResolver(provider, modelId, agentDir, cfg, {
            ...options,
            authStorage: stores.authStorage,
            modelRegistry: stores.modelRegistry,
            preparedModelRuntime: params.preparedModelRuntime,
            workspaceDir: params.workspaceDir,
            ...(params.agentRuntimeId ? { agentRuntimeId: params.agentRuntimeId } : {}),
        }),
    };
}
