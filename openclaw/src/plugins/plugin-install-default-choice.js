export function normalizePluginInstallDefaultChoice(value) {
    return value === "clawhub" || value === "npm" || value === "local" ? value : undefined;
}
