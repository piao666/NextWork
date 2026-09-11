/** Applies only the exact model choice authorized during spawn planning. */
export function applySubagentLaunchAuthorization(request, authorization) {
    const modelOverride = authorization?.modelOverride;
    if (!modelOverride) {
        return request;
    }
    return {
        ...request,
        ...(modelOverride.provider ? { provider: modelOverride.provider } : {}),
        model: modelOverride.model,
    };
}
