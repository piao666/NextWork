import { resolveHookKey } from "./frontmatter.js";
const HOOK_SOURCE_POLICIES = {
    "openclaw-bundled": {
        precedence: 10,
        trustedLocalCode: true,
        defaultEnableMode: "default-on",
        canOverride: ["openclaw-bundled"],
        canBeOverriddenBy: ["openclaw-managed", "openclaw-plugin"],
    },
    "openclaw-plugin": {
        precedence: 20,
        trustedLocalCode: true,
        defaultEnableMode: "default-on",
        canOverride: ["openclaw-bundled", "openclaw-plugin"],
        canBeOverriddenBy: ["openclaw-managed"],
    },
    "openclaw-managed": {
        precedence: 30,
        trustedLocalCode: true,
        defaultEnableMode: "default-on",
        canOverride: ["openclaw-bundled", "openclaw-managed", "openclaw-plugin"],
        canBeOverriddenBy: ["openclaw-managed"],
    },
    "openclaw-workspace": {
        precedence: 40,
        trustedLocalCode: true,
        defaultEnableMode: "explicit-opt-in",
        canOverride: ["openclaw-workspace"],
        canBeOverriddenBy: ["openclaw-workspace"],
    },
};
/** Resolve source trust, precedence, default enablement, and override rules. */
function getHookSourcePolicy(source) {
    return HOOK_SOURCE_POLICIES[source];
}
/** Resolve explicit per-hook config by hook key. */
export function resolveHookConfig(config, hookKey) {
    const hooks = config?.hooks?.internal?.entries;
    if (!hooks || typeof hooks !== "object") {
        return undefined;
    }
    const entry = hooks[hookKey];
    if (!entry || typeof entry !== "object") {
        return undefined;
    }
    return entry;
}
/** Resolve whether a hook is enabled before runtime requirement checks. */
export function resolveHookEnableState(params) {
    const { entry, config } = params;
    const hookKey = resolveHookKey(entry.hook.name, entry);
    const hookConfig = params.hookConfig ?? resolveHookConfig(config, hookKey);
    if (entry.hook.source === "openclaw-plugin") {
        return { enabled: true };
    }
    if (hookConfig?.enabled === false) {
        return { enabled: false, reason: "disabled in config" };
    }
    const sourcePolicy = getHookSourcePolicy(entry.hook.source);
    if (sourcePolicy.defaultEnableMode === "explicit-opt-in" && hookConfig?.enabled !== true) {
        return { enabled: false, reason: "workspace hook (disabled by default)" };
    }
    return { enabled: true };
}
function canOverrideHook(candidate, existing) {
    const candidatePolicy = getHookSourcePolicy(candidate.hook.source);
    const existingPolicy = getHookSourcePolicy(existing.hook.source);
    return (candidatePolicy.canOverride.includes(existing.hook.source) &&
        existingPolicy.canBeOverriddenBy.includes(candidate.hook.source));
}
/** Merge hook entries by name using source precedence and override policy. */
export function resolveHookEntries(entries, opts) {
    const ordered = entries
        .map((entry, index) => ({ entry, index }))
        .toSorted((a, b) => {
        const precedenceDelta = getHookSourcePolicy(a.entry.hook.source).precedence -
            getHookSourcePolicy(b.entry.hook.source).precedence;
        return precedenceDelta !== 0 ? precedenceDelta : a.index - b.index;
    });
    const merged = new Map();
    for (const { entry } of ordered) {
        const existing = merged.get(entry.hook.name);
        if (!existing) {
            merged.set(entry.hook.name, entry);
            continue;
        }
        // Source policy is asymmetric: higher precedence alone is not enough unless
        // both source policies agree the candidate may replace the existing hook.
        if (canOverrideHook(entry, existing)) {
            merged.set(entry.hook.name, entry);
            continue;
        }
        opts?.onCollisionIgnored?.({
            name: entry.hook.name,
            kept: existing,
            ignored: entry,
        });
    }
    return Array.from(merged.values());
}
