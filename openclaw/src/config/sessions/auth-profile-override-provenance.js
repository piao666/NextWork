export function resolveSessionAuthProfileOverrideSource(entry) {
    if (!entry?.authProfileOverride?.trim()) {
        return undefined;
    }
    const isAutomatic = typeof entry.authProfileOverrideCompactionCount === "number";
    return entry.authProfileOverrideSource || (isAutomatic ? "auto" : "user");
}
