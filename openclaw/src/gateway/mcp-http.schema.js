// MCP loopback tool schema projection.
// Converts gateway-scoped tools into MCP tools/list-compatible schemas.
import { isDeepStrictEqual } from "node:util";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { logWarn } from "../logger.js";
const MCP_LOOPBACK_LOG_PREFIX = "mcp-loopback";
function readLoopbackToolField(tool, key) {
    try {
        return tool[key];
    }
    catch {
        return undefined;
    }
}
/** Safely reads and normalizes a loopback tool name from plugin-provided tool objects. */
export function readMcpLoopbackToolName(tool) {
    const value = readLoopbackToolField(tool, "name");
    if (typeof value !== "string") {
        return undefined;
    }
    const name = value.trim();
    return name || undefined;
}
function readLoopbackToolDescription(tool) {
    const value = readLoopbackToolField(tool, "description");
    return typeof value === "string" ? value : undefined;
}
function readLoopbackToolParameters(tool) {
    let value;
    try {
        value = tool.parameters;
    }
    catch {
        return undefined;
    }
    if (!isRecord(value)) {
        return {};
    }
    try {
        return { ...value };
    }
    catch {
        return undefined;
    }
}
function readLiteralSchemaValues(schema) {
    const enumValues = Array.isArray(schema.enum) ? schema.enum : undefined;
    if (Object.hasOwn(schema, "const")) {
        if (!enumValues) {
            return [schema.const];
        }
        return enumValues.some((value) => isDeepStrictEqual(value, schema.const)) ? [schema.const] : [];
    }
    return enumValues;
}
function uniqueLiteralValues(values) {
    return values.filter((value, index) => values.findIndex((candidate) => isDeepStrictEqual(candidate, value)) === index);
}
const SCHEMA_ANNOTATION_KEYS = new Set([
    "$comment",
    "default",
    "deprecated",
    "description",
    "example",
    "examples",
    "readOnly",
    "title",
    "writeOnly",
]);
function readLiteralValidationConstraints(schema) {
    return Object.fromEntries(Object.entries(schema).filter(([key]) => key !== "const" && key !== "enum" && !SCHEMA_ANNOTATION_KEYS.has(key)));
}
function mergeLiteralSchemas(existing, incoming) {
    const existingValues = readLiteralSchemaValues(existing);
    const incomingValues = readLiteralSchemaValues(incoming);
    if (existingValues === undefined || incomingValues === undefined) {
        return undefined;
    }
    const existingConstraints = readLiteralValidationConstraints(existing);
    const incomingConstraints = readLiteralValidationConstraints(incoming);
    if (!isDeepStrictEqual(existingConstraints, incomingConstraints)) {
        return undefined;
    }
    const values = uniqueLiteralValues([...existingValues, ...incomingValues]);
    if (values.length === 0) {
        return undefined;
    }
    const merged = { ...existing, enum: values };
    delete merged.const;
    return merged;
}
function flattenUnionSchema(raw, toolName) {
    // MCP clients vary in union-schema support. Merge only safe object variants
    // and keep common required fields so generated forms remain usable.
    const variants = (raw.anyOf ?? raw.oneOf);
    if (!Array.isArray(variants) || variants.length === 0) {
        return raw;
    }
    const mergedProps = Object.create(null);
    const requiredSets = [];
    for (const variant of variants) {
        if (variant === true) {
            requiredSets.push(new Set());
            continue;
        }
        if (!isRecord(variant)) {
            continue;
        }
        const props = isRecord(variant.properties) ? variant.properties : undefined;
        if (props) {
            for (const [key, schema] of Object.entries(props)) {
                if (!isPropertySchema(schema)) {
                    warnSchemaOnce(`${MCP_LOOPBACK_LOG_PREFIX}: malformed schema definition for "${toolName}.${key}", ignoring that variant`);
                    continue;
                }
                if (!Object.hasOwn(mergedProps, key)) {
                    mergedProps[key] = schema;
                    continue;
                }
                const existing = mergedProps[key];
                const incoming = schema;
                if (existing === true || incoming === true) {
                    mergedProps[key] = true;
                    continue;
                }
                if (existing === false) {
                    mergedProps[key] = incoming;
                    continue;
                }
                if (incoming === false) {
                    continue;
                }
                if (areSchemaValuesEquivalent(existing, incoming)) {
                    continue;
                }
                if (!isRecord(existing) || !isRecord(incoming)) {
                    if (existing !== incoming) {
                        warnSchemaOnce(`${MCP_LOOPBACK_LOG_PREFIX}: conflicting schema definitions for "${toolName}.${key}", keeping the first variant`);
                    }
                    continue;
                }
                if (isDeepStrictEqual(existing, incoming)) {
                    continue;
                }
                // A prior const merge becomes an enum. Treat both as one literal family
                // so later union variants cannot silently disappear based on ordering.
                const mergedLiterals = mergeLiteralSchemas(existing, incoming);
                if (mergedLiterals) {
                    mergedProps[key] = mergedLiterals;
                    continue;
                }
                warnSchemaOnce(`${MCP_LOOPBACK_LOG_PREFIX}: conflicting schema definitions for "${toolName}.${key}", keeping the first variant`);
            }
        }
        requiredSets.push(new Set(Array.isArray(variant.required) ? variant.required : []));
    }
    const required = requiredSets.length > 0
        ? [...(requiredSets[0] ?? [])].filter((key) => Object.hasOwn(mergedProps, key) && requiredSets.every((set) => set.has(key)))
        : [];
    const { anyOf: _anyOf, oneOf: _oneOf, ...rest } = raw;
    return { ...rest, type: "object", properties: mergedProps, required };
}
function isPropertySchema(value) {
    return typeof value === "boolean" || isRecord(value);
}
function rememberSchemaPair(left, right, seen) {
    const existing = seen.get(left);
    if (existing?.has(right)) {
        return true;
    }
    const next = existing ?? new WeakSet();
    next.add(right);
    if (!existing) {
        seen.set(left, next);
    }
    return false;
}
function areSchemaValuesEquivalent(left, right, seen = new WeakMap()) {
    if (Object.is(left, right)) {
        return true;
    }
    if (Array.isArray(left) || Array.isArray(right)) {
        if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
            return false;
        }
        if (rememberSchemaPair(left, right, seen)) {
            return true;
        }
        return left.every((value, index) => areSchemaValuesEquivalent(value, right[index], seen));
    }
    if (!isRecord(left) || !isRecord(right)) {
        return false;
    }
    if (rememberSchemaPair(left, right, seen)) {
        return true;
    }
    const leftKeys = Object.keys(left).toSorted();
    const rightKeys = Object.keys(right).toSorted();
    if (leftKeys.length !== rightKeys.length) {
        return false;
    }
    return leftKeys.every((key, index) => key === rightKeys[index] && areSchemaValuesEquivalent(left[key], right[key], seen));
}
// Loopback schemas are rebuilt on every cache miss (per session/owner context and
// after TTL expiry), so raw logWarn would repeat the same field warning endlessly.
// Dedupe on the full message: distinct (tool, field, reason) still each warn once,
// but rebuilds collapse to one line. Named per tool.field so a conflict in one tool
// no longer suppresses a genuinely different conflict on the same field name in
// another tool. Bounded by the process-stable universe of loopback tool + field
// names (gateway tool metadata does not change without restart or explicit reload).
const emittedSchemaWarnings = new Set();
function warnSchemaOnce(message) {
    if (emittedSchemaWarnings.has(message)) {
        return;
    }
    emittedSchemaWarnings.add(message);
    logWarn(message);
}
/** Builds MCP-compatible tool schemas for loopback-visible gateway tools. */
export function buildMcpToolSchema(tools) {
    return tools.flatMap((tool) => {
        const name = readMcpLoopbackToolName(tool);
        if (!name) {
            return [];
        }
        let raw = readLoopbackToolParameters(tool);
        if (!raw) {
            return [];
        }
        if (raw.anyOf || raw.oneOf) {
            raw = flattenUnionSchema(raw, name);
        }
        if (raw.type !== "object") {
            raw.type = "object";
        }
        if (!raw.properties) {
            raw.properties = {};
        }
        return {
            name,
            description: readLoopbackToolDescription(tool),
            inputSchema: raw,
        };
    });
}
