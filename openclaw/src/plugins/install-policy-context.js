function emptyBuiltinScan() {
    return {
        status: "ok",
        scannedFiles: 0,
        critical: 0,
        warn: 0,
        info: 0,
        findings: [],
    };
}
export function createBeforeInstallHookPayload(params) {
    const event = {
        targetType: params.targetType,
        targetName: params.targetName,
        sourcePath: params.sourcePath,
        sourcePathKind: params.sourcePathKind,
        ...(params.origin ? { origin: params.origin } : {}),
        request: params.request,
        builtinScan: params.builtinScan ?? emptyBuiltinScan(),
        ...(params.skill ? { skill: params.skill } : {}),
        ...(params.plugin ? { plugin: params.plugin } : {}),
    };
    const ctx = {
        targetType: params.targetType,
        requestKind: params.request.kind,
        ...(params.origin ? { origin: params.origin } : {}),
    };
    return { event, ctx };
}
