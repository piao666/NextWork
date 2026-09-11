// Normalizes config.patch replacePaths shared by Gateway and agent preflight checks.
function normalizeConfigPatchReplacePath(value) {
    const trimmed = value.trim();
    if (trimmed.endsWith("[]")) {
        return trimmed.slice(0, -2).replace(/\[\d+\](?=\.)/g, "[]");
    }
    return trimmed.replace(/\[\d+\](?=\.)/g, "[]");
}
export function normalizeConfigPatchReplacePaths(values) {
    if (!values) {
        return new Set();
    }
    return new Set(values
        .filter((value) => typeof value === "string")
        .map(normalizeConfigPatchReplacePath)
        .filter((value) => value.length > 0));
}
