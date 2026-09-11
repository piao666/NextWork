// Matches plugin config contracts against config paths and values.
import { normalizeStringEntries } from "@openclaw/normalization-core/string-normalization";
import { appendConfigPathSegment } from "../shared/dot-path.js";
import { parseConfigPathArrayIndex } from "../shared/path-array-index.js";
import { isRecord } from "../utils.js";
function normalizePathPattern(pathPattern) {
    return normalizeStringEntries(pathPattern.split("."));
}
/** Match declared migration sources without widening a scoped config edit. */
export function hasPluginConfigMigrationSource(params) {
    return (params.pathPatterns?.some((pathPattern) => {
        const pattern = normalizePathPattern(pathPattern);
        const touched = !params.touchedPaths ||
            params.touchedPaths.some((parts) => pattern
                .slice(0, parts.length)
                .every((segment, index) => segment === "*" || segment === parts[index]));
        return (touched && collectPluginConfigContractMatches({ root: params.root, pathPattern }).length > 0);
    }) ?? false);
}
function parseCanonicalArrayIndex(segment, length) {
    const index = parseConfigPathArrayIndex(segment);
    return index !== undefined && index < length ? index : null;
}
/** Collect concrete config values that match a plugin contract path pattern. */
export function collectPluginConfigContractMatches(params) {
    const pattern = normalizePathPattern(params.pathPattern);
    if (pattern.length === 0) {
        return [];
    }
    let states = [{ segments: [], value: params.root }];
    for (const segment of pattern) {
        const nextStates = [];
        for (const state of states) {
            if (segment === "*") {
                // Wildcards fan out across arrays and records so contracts can cover account maps/lists.
                if (Array.isArray(state.value)) {
                    for (const [index, value] of state.value.entries()) {
                        nextStates.push({
                            segments: [...state.segments, index],
                            value,
                            parent: state.value,
                        });
                    }
                    continue;
                }
                if (isRecord(state.value)) {
                    for (const [key, value] of Object.entries(state.value)) {
                        nextStates.push({
                            segments: [...state.segments, key],
                            value,
                            parent: state.value,
                        });
                    }
                }
                continue;
            }
            if (Array.isArray(state.value)) {
                const index = parseCanonicalArrayIndex(segment, state.value.length);
                if (index !== null) {
                    nextStates.push({
                        segments: [...state.segments, index],
                        value: state.value[index],
                        parent: state.value,
                    });
                }
                continue;
            }
            if (!isRecord(state.value) || !Object.hasOwn(state.value, segment)) {
                continue;
            }
            nextStates.push({
                segments: [...state.segments, segment],
                value: state.value[segment],
                parent: state.value,
            });
        }
        states = nextStates;
        if (states.length === 0) {
            break;
        }
    }
    return states.map((state) => ({
        path: state.segments.reduce(appendConfigPathSegment, ""),
        value: state.value,
        parent: state.parent,
        key: String(state.segments.at(-1)),
    }));
}
