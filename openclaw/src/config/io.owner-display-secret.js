/** Retains generated owner display secrets in memory without persisting them into config. */
export function retainGeneratedOwnerDisplaySecret(params) {
    const { config, configPath, generatedSecret, state } = params;
    if (!generatedSecret) {
        // Clear stale pending secrets once the config load no longer generated one for this path.
        state.pendingByPath.delete(configPath);
        return config;
    }
    // Keep the generated secret available to runtime callers while preserving config object identity
    // and avoiding a write of the secret back to disk.
    state.pendingByPath.set(configPath, generatedSecret);
    return config;
}
