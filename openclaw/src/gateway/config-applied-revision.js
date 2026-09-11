export function createConfigAppliedRevisionTracker(options) {
    let pending = null;
    const flush = async (currentConfig) => {
        const owner = pending;
        if (!owner) {
            return;
        }
        await options.onConfigApplied?.(owner.plan, currentConfig);
        // A superseding transaction runs later; this committed owner is runtime truth meanwhile.
        options.onRevisionApplied?.(owner.hash);
        if (pending === owner) {
            pending = null;
        }
    };
    return {
        defer: (plan, hash) => {
            pending = { plan, hash };
        },
        flush,
        apply: async (plan, config, hash) => {
            if (pending?.plan === plan) {
                await flush(config);
                return;
            }
            await options.onConfigApplied?.(plan, config);
            options.onRevisionApplied?.(hash);
        },
    };
}
