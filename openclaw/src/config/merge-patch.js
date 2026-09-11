// Creates and applies JSON merge-patch updates to config-like objects.
import { isDeepStrictEqual } from "node:util";
import { isPlainObject } from "../infra/plain-object.js";
import { isBlockedObjectKey } from "../infra/prototype-keys.js";
import { isRecord } from "../utils.js";
function cloneUnknown(value) {
    return structuredClone(value);
}
/** Builds an RFC-7396-style merge patch between source and target config values. */
export function createMergePatch(base, target) {
    if (!isRecord(base) || !isRecord(target)) {
        return cloneUnknown(target);
    }
    const patch = {};
    const keys = new Set([...Object.keys(base), ...Object.keys(target)]);
    for (const key of keys) {
        const hasBase = Object.hasOwn(base, key);
        const hasTarget = Object.hasOwn(target, key);
        if (!hasTarget) {
            patch[key] = null;
            continue;
        }
        const targetValue = target[key];
        if (!hasBase) {
            patch[key] = cloneUnknown(targetValue);
            continue;
        }
        const baseValue = base[key];
        if (isRecord(baseValue) && isRecord(targetValue)) {
            const childPatch = createMergePatch(baseValue, targetValue);
            if (isRecord(childPatch) && Object.keys(childPatch).length === 0) {
                continue;
            }
            patch[key] = childPatch;
            continue;
        }
        if (!isDeepStrictEqual(baseValue, targetValue)) {
            patch[key] = cloneUnknown(targetValue);
        }
    }
    return patch;
}
function isObjectWithStringId(value) {
    if (!isPlainObject(value)) {
        return false;
    }
    return typeof value.id === "string" && value.id.length > 0;
}
function formatMergePatchPath(parentPath, key) {
    return parentPath ? `${parentPath}.${key}` : key;
}
function formatMergePatchArrayEntryPath(arrayPath) {
    return `${arrayPath}[]`;
}
/** Whether a merge-patch key is safe at its exact config path. */
export function isMergePatchObjectKeyAllowed(key, parentPath) {
    if (!isBlockedObjectKey(key)) {
        return true;
    }
    // Browser profile names are schema-validated map ids. Their values still
    // recurse through this guard, so nested prototype-related keys stay blocked.
    return parentPath === "browser.profiles" && (key === "constructor" || key === "prototype");
}
/**
 * Merge arrays of object-like entries keyed by `id`.
 *
 * Contract:
 * - Base array must be fully id-keyed; otherwise return undefined (caller should replace).
 * - Patch entries with valid id merge by id (or append when the id is new).
 * - Patch entries without valid id append as-is, avoiding destructive full-array replacement.
 */
function mergeObjectArraysById(base, patch, options, arrayPath) {
    if (!base.every(isObjectWithStringId)) {
        return undefined;
    }
    const merged = [...base];
    const indexById = new Map();
    for (const [index, entry] of merged.entries()) {
        if (!isObjectWithStringId(entry)) {
            return undefined;
        }
        indexById.set(entry.id, index);
    }
    for (const patchEntry of patch) {
        if (!isObjectWithStringId(patchEntry)) {
            merged.push(structuredClone(patchEntry));
            continue;
        }
        const existingIndex = indexById.get(patchEntry.id);
        if (existingIndex === undefined) {
            merged.push(structuredClone(patchEntry));
            indexById.set(patchEntry.id, merged.length - 1);
            continue;
        }
        merged[existingIndex] = applyMergePatch(merged[existingIndex], patchEntry, {
            ...options,
            path: formatMergePatchArrayEntryPath(arrayPath),
        });
    }
    return merged;
}
/**
 * Applies an RFC 7396-style object merge patch with OpenClaw config safeguards.
 *
 * Non-object patches replace the base, `null` deletes keys, blocked prototype
 * keys are ignored outside schema-owned record-key paths, and id-keyed arrays
 * may merge when the caller opts in.
 */
export function applyMergePatch(base, patch, options = {}) {
    if (!isPlainObject(patch)) {
        return patch;
    }
    const result = isPlainObject(base) ? { ...base } : {};
    for (const [key, value] of Object.entries(patch)) {
        const path = formatMergePatchPath(options.path, key);
        if (!isMergePatchObjectKeyAllowed(key, options.path)) {
            continue;
        }
        if (value === null) {
            delete result[key];
            continue;
        }
        if (options.mergeObjectArraysById && Array.isArray(result[key]) && Array.isArray(value)) {
            if (options.replaceArrayPaths?.has(path)) {
                result[key] = value;
                continue;
            }
            // Config arrays like agents/plugins can patch by id; non-id arrays keep RFC replacement.
            const mergedArray = mergeObjectArraysById(result[key], value, options, path);
            if (mergedArray) {
                result[key] = mergedArray;
                continue;
            }
        }
        if (isPlainObject(value)) {
            const baseValue = result[key];
            result[key] = applyMergePatch(isPlainObject(baseValue) ? baseValue : {}, value, {
                ...options,
                path,
            });
            continue;
        }
        result[key] = value;
    }
    return result;
}
