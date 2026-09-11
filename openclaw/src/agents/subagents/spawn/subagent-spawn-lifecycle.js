export function createSubagentSpawnLifecycleEmitter(params) {
    // "spawned"/"started" hooks mean an accepted Gateway run. Direct runs emit
    // after the shared pipeline; queued collectors emit from the scheduler start.
    return async (hookRunId) => {
        if (params.hookRunner?.hasHooks("subagent_progress")) {
            try {
                await params.hookRunner.runSubagentProgress({
                    phase: "started",
                    runId: hookRunId,
                    childSessionKey: params.childSessionKey,
                    requester: params.progressOrigin,
                }, {
                    runId: hookRunId,
                    childSessionKey: params.childSessionKey,
                    requesterSessionKey: params.requesterInternalKey,
                });
            }
            catch {
                // Presentation hooks are best-effort after durable registration.
            }
        }
        if (params.hookRunner?.hasHooks("subagent_spawned")) {
            try {
                await params.hookRunner.runSubagentSpawned({
                    runId: hookRunId,
                    childSessionKey: params.childSessionKey,
                    agentId: params.targetAgentId,
                    label: params.label,
                    requester: {
                        channel: params.requesterOrigin?.channel,
                        accountId: params.requesterOrigin?.accountId,
                        to: params.requesterOrigin?.to,
                        threadId: params.requesterOrigin?.threadId,
                    },
                    threadRequested: params.requestThreadBinding,
                    mode: params.spawnMode,
                    ...params.resolvedModelMetadata,
                }, {
                    runId: hookRunId,
                    childSessionKey: params.childSessionKey,
                    requesterSessionKey: params.requesterInternalKey,
                });
            }
            catch {
                // Spawn stays accepted if lifecycle presentation fails.
            }
        }
    };
}
