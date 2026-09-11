const sourceReplyDeliveryRuntimeKey = "__openclawSourceReplyDeliveryRuntime";
export function bindSourceReplyDeliveryRuntime(owner, runtime) {
    owner[sourceReplyDeliveryRuntimeKey] = runtime;
}
export function readSourceReplyDeliveryRuntime(owner) {
    return owner[sourceReplyDeliveryRuntimeKey];
}
export function createSourceReplyDeliveryRuntime(params) {
    const projections = new Set(params.projections);
    let currentMode = params.initialMode;
    const applyMode = (owner, mode, updatePrompt) => {
        currentMode = mode;
        for (const projection of new Set([...projections, owner])) {
            projection.sourceReplyDeliveryMode = mode;
            if (!updatePrompt) {
                continue;
            }
            const nextComponent = params.promptComponentByMode[mode];
            const prompt = projection.extraSystemPrompt;
            if (!nextComponent || !prompt) {
                continue;
            }
            const offset = params.promptComponentOffset ?? -1;
            const currentComponent = [...new Set(Object.values(params.promptComponentByMode))].find((component) => component && prompt.slice(offset, offset + component.length) === component);
            // Replace only the delivery-owned prompt component. Later context additions
            // must survive prepared harness selection instead of restoring a stale prompt.
            if (currentComponent && currentComponent !== nextComponent && offset >= 0) {
                projection.extraSystemPrompt =
                    prompt.slice(0, offset) + nextComponent + prompt.slice(offset + currentComponent.length);
            }
        }
        params.onModeResolved?.(mode);
    };
    const runtime = {
        origin: params.origin,
        get currentMode() {
            return currentMode;
        },
        track: (owner) => projections.add(owner),
        applyMode: (owner, mode) => applyMode(owner, mode, false),
        applyPreparedMode: (owner, mode) => applyMode(owner, mode, true),
    };
    return runtime;
}
