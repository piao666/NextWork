export function createGatewayCronReconciliation(params) {
    let lifecycleGeneration = 0;
    let activeAbortController;
    const supersedeActive = () => {
        lifecycleGeneration += 1;
        activeAbortController?.abort();
        activeAbortController = undefined;
    };
    return {
        arm: ({ reason, config, cronState }) => {
            supersedeActive();
            const generation = lifecycleGeneration;
            const abortController = new AbortController();
            activeAbortController = abortController;
            const cron = cronState.cron;
            const event = {
                reason,
                enabled: cronState.cronEnabled,
            };
            let completed = false;
            return {
                complete: async () => {
                    if (completed) {
                        return;
                    }
                    completed = true;
                    // Each signal owns one exact scheduler snapshot. Do not serialize
                    // generations: a stuck stale observer must not hide the current state.
                    if (params.isClosing() ||
                        generation !== lifecycleGeneration ||
                        abortController.signal.aborted) {
                        return;
                    }
                    await params.runHook(event, {
                        port: params.port,
                        config,
                        workspaceDir: params.workspaceDir,
                        getCron: () => cron,
                        abortSignal: abortController.signal,
                    });
                },
            };
        },
        invalidate: supersedeActive,
    };
}
