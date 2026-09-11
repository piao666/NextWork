export function normalizePluginToolContractNames(contracts) {
    return normalizePluginToolNames(contracts?.tools);
}
export function normalizePluginToolNames(names) {
    const normalized = new Set();
    for (const name of names ?? []) {
        const trimmed = name.trim();
        if (trimmed) {
            normalized.add(trimmed);
        }
    }
    return [...normalized];
}
export function findUndeclaredPluginToolNames(params) {
    const declared = new Set(normalizePluginToolNames(params.declaredNames));
    return normalizePluginToolNames(params.toolNames).filter((name) => !declared.has(name));
}
