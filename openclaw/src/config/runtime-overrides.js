import { err, ok } from "@openclaw/normalization-core/result";
import { isBlockedObjectKey } from "../infra/prototype-keys.js";
// Applies runtime-only config overrides without mutating persisted config.
import { isPlainObject } from "../utils.js";
import { attachAgentListProjection } from "./agent-list-projection.js";
import { parseConfigPath, setConfigValueAtPath, unsetConfigValueAtPath } from "./config-paths.js";
import { inheritLegacyDefaultAgentId } from "./legacy.default-agent-owner.js";
let overrides = {};
function sanitizeOverrideValue(value, seen = new WeakSet()) {
    if (Array.isArray(value)) {
        return value.map((entry) => sanitizeOverrideValue(entry, seen));
    }
    if (!isPlainObject(value)) {
        return value;
    }
    if (seen.has(value)) {
        return {};
    }
    seen.add(value);
    const sanitized = {};
    for (const [key, entry] of Object.entries(value)) {
        // Overrides can come from debug commands, so strip prototype keys before they reach config.
        if (entry === undefined || isBlockedObjectKey(key)) {
            continue;
        }
        sanitized[key] = sanitizeOverrideValue(entry, seen);
    }
    seen.delete(value);
    return sanitized;
}
function mergeOverrides(base, override) {
    if (!isPlainObject(base) || !isPlainObject(override)) {
        return override;
    }
    const next = { ...base };
    for (const [key, value] of Object.entries(override)) {
        if (value === undefined || isBlockedObjectKey(key)) {
            continue;
        }
        next[key] = mergeOverrides(base[key], value);
    }
    return next;
}
function applyOverrideTree(cfg, overrideTree) {
    const next = mergeOverrides(cfg, overrideTree);
    // Runtime cloning must preserve retained migration ownership or unrelated
    // overrides turn an upgraded fleet back into an ownerless explicit roster.
    if (next.agents === cfg.agents) {
        return inheritLegacyDefaultAgentId(cfg, next);
    }
    return inheritLegacyDefaultAgentId(cfg, attachAgentListProjection(next));
}
/** Return the process-local runtime override tree used by debug config commands. */
export function getConfigOverrides() {
    return overrides;
}
/** Clear all process-local runtime overrides. Intended for debug reset flows and tests. */
export function resetConfigOverrides() {
    overrides = {};
}
/** Set one runtime override at a parsed config path after sanitizing object values. */
export function setConfigOverride(pathRaw, value) {
    const parsed = parseConfigPath(pathRaw);
    if (!parsed.ok) {
        return err(parsed.error);
    }
    setConfigValueAtPath(overrides, parsed.path, sanitizeOverrideValue(value));
    return ok(parsed.path);
}
/** Remove one runtime override path and report whether an override was present. */
export function unsetConfigOverride(pathRaw) {
    const parsed = parseConfigPath(pathRaw);
    if (!parsed.ok) {
        return err(parsed.error);
    }
    const removed = unsetConfigValueAtPath(overrides, parsed.path);
    return ok(removed);
}
/** Merge the current runtime overrides over a loaded config without mutating the input config. */
export function applyConfigOverrides(cfg) {
    if (!overrides || Object.keys(overrides).length === 0) {
        return cfg;
    }
    return applyOverrideTree(cfg, overrides);
}
/** Capture an immutable applier for the process-local overrides active at this instant. */
export function captureConfigOverrideApplier() {
    const capturedOverrides = structuredClone(overrides);
    if (Object.keys(capturedOverrides).length === 0) {
        return (cfg) => cfg;
    }
    return (cfg) => applyOverrideTree(cfg, capturedOverrides);
}
