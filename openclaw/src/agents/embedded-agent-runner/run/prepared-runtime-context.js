/** Rebinds every config-derived run projection to one committed prepared generation. */
export function bindRunToPreparedModelRuntime(params) {
    const preparedAgentId = params.preparedModelRuntime.agentId ?? params.requestedWorkspaceResolution.agentId;
    const workspaceResolution = {
        ...params.requestedWorkspaceResolution,
        agentId: preparedAgentId,
        workspaceDir: params.preparedModelRuntime.workspaceDir ?? params.requestedWorkspaceResolution.workspaceDir,
    };
    return {
        runParams: {
            ...params.runParams,
            agentId: preparedAgentId,
            agentDir: params.preparedModelRuntime.agentDir,
            config: params.preparedModelRuntime.config,
            workspaceDir: workspaceResolution.workspaceDir,
        },
        workspaceResolution,
    };
}
