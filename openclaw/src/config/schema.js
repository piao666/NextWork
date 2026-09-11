// Builds and validates the canonical OpenClaw configuration schema.
import crypto from "node:crypto";
import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";
import { CHANNEL_IDS } from "../channels/ids.js";
import { pruneMapToMaxSize } from "../infra/map-size.js";
import { parseConfigPathArrayIndex } from "../shared/path-array-index.js";
import { GENERATED_BUNDLED_CHANNEL_CONFIG_METADATA } from "./bundled-channel-config-metadata.generated.js";
import { computeBaseConfigSchemaResponse } from "./schema-base.js";
import { applySharedChannelFieldHelp } from "./schema.channel-field-help.js";
import { applySensitiveHints, applySensitiveUrlHints } from "./schema.hints.js";
import { asSchemaObject, cloneSchema, findWildcardHintMatch, schemaHasChildren, } from "./schema.shared.js";
import { applyDerivedTags } from "./schema.tags.js";
import { applyConfigTierHints, applyResolvedConfigTierHints } from "./schema.tiers.js";
const FORBIDDEN_LOOKUP_SEGMENTS = new Set(["__proto__", "prototype", "constructor"]);
const LOOKUP_SCHEMA_STRING_KEYS = new Set([
    "$id",
    "$schema",
    "title",
    "description",
    "format",
    "pattern",
    "contentEncoding",
    "contentMediaType",
]);
const LOOKUP_SCHEMA_NUMBER_KEYS = new Set([
    "minimum",
    "maximum",
    "exclusiveMinimum",
    "exclusiveMaximum",
    "multipleOf",
    "minLength",
    "maxLength",
    "minItems",
    "maxItems",
    "minProperties",
    "maxProperties",
]);
const LOOKUP_SCHEMA_BOOLEAN_KEYS = new Set([
    "additionalProperties",
    "uniqueItems",
    "deprecated",
    "readOnly",
    "writeOnly",
]);
const MAX_LOOKUP_PATH_SEGMENTS = 32;
const LOOKUP_SCHEMA_COMPOSITION_KEYS = ["anyOf", "oneOf", "allOf"];
const LOOKUP_SCHEMA_NESTED_FORM_DEPTH = 4;
function isObjectSchema(schema) {
    const type = schema.type;
    if (type === "object") {
        return true;
    }
    if (Array.isArray(type) && type.includes("object")) {
        return true;
    }
    return Boolean(schema.properties || schema.additionalProperties);
}
function mergeObjectSchema(base, extension) {
    const mergedRequired = new Set([...(base.required ?? []), ...(extension.required ?? [])]);
    const merged = {
        ...base,
        ...extension,
        properties: {
            ...base.properties,
            ...extension.properties,
        },
    };
    if (mergedRequired.size > 0) {
        merged.required = Array.from(mergedRequired);
    }
    const additional = extension.additionalProperties ?? base.additionalProperties;
    if (additional !== undefined) {
        merged.additionalProperties = additional;
    }
    return merged;
}
const EXTENSION_SCHEMA_MAX_BYTES = 256 * 1024;
const EXTENSION_SCHEMA_TOTAL_MAX_BYTES = 2 * 1024 * 1024;
const EXTENSION_SCHEMA_MAX_ITEMS = 256;
function schemaJsonBytes(schema) {
    try {
        return Buffer.byteLength(JSON.stringify(schema), "utf-8");
    }
    catch {
        return Number.POSITIVE_INFINITY;
    }
}
function buildOmittedExtensionConfigSchema(kind, id) {
    return {
        type: "object",
        additionalProperties: true,
        description: `${kind} config schema for ${id} was omitted from the full config.schema response because installed extension schemas exceeded the Gateway response budget.`,
    };
}
function limitExtensionSchemas(params) {
    let totalBytes = 0;
    let includedItems = 0;
    const keepSchema = (schema) => {
        const bytes = schemaJsonBytes(schema);
        if (!Number.isFinite(bytes) ||
            bytes > EXTENSION_SCHEMA_MAX_BYTES ||
            totalBytes + bytes > EXTENSION_SCHEMA_TOTAL_MAX_BYTES ||
            includedItems >= EXTENSION_SCHEMA_MAX_ITEMS) {
            return false;
        }
        totalBytes += bytes;
        includedItems += 1;
        return true;
    };
    const plugins = params.plugins.map((plugin) => {
        if (!plugin.configSchema || keepSchema(plugin.configSchema)) {
            return plugin;
        }
        return {
            ...plugin,
            configSchema: buildOmittedExtensionConfigSchema("plugin", plugin.id),
        };
    });
    const channels = params.channels.map((channel) => {
        if (!channel.configSchema || keepSchema(channel.configSchema)) {
            return channel;
        }
        return {
            ...channel,
            configSchema: buildOmittedExtensionConfigSchema("channel", channel.id),
        };
    });
    return { plugins, channels };
}
function collectExtensionHintKeys(hints, plugins, channels) {
    const keys = new Set();
    const collectPrefixedHintKeys = (prefix) => {
        for (const key of Object.keys(hints)) {
            if (key === prefix || key.startsWith(`${prefix}.`)) {
                keys.add(key);
            }
        }
    };
    const collectSchemaKeys = (schema, basePath) => {
        const node = asSchemaObject(schema);
        if (!node) {
            return;
        }
        keys.add(basePath);
        for (const [propertyKey, propertySchema] of Object.entries(node.properties ?? {})) {
            collectSchemaKeys(propertySchema, `${basePath}.${propertyKey}`);
        }
        if (node.additionalProperties && typeof node.additionalProperties === "object") {
            collectSchemaKeys(node.additionalProperties, `${basePath}.*`);
        }
        if (Array.isArray(node.items)) {
            for (const item of node.items) {
                if (item && typeof item === "object") {
                    collectSchemaKeys(item, `${basePath}[]`);
                }
            }
            return;
        }
        if (node.items && typeof node.items === "object") {
            collectSchemaKeys(node.items, `${basePath}[]`);
        }
    };
    for (const plugin of plugins) {
        const id = plugin.id.trim();
        if (!id) {
            continue;
        }
        const prefix = `plugins.entries.${id}`;
        collectPrefixedHintKeys(prefix);
        collectSchemaKeys(plugin.configSchema, `${prefix}.config`);
    }
    for (const channel of channels) {
        const id = channel.id.trim();
        if (!id) {
            continue;
        }
        const prefix = `channels.${id}`;
        collectPrefixedHintKeys(prefix);
        collectSchemaKeys(channel.configSchema, prefix);
    }
    return keys;
}
function applyPluginHints(hints, plugins) {
    const next = { ...hints };
    for (const plugin of plugins) {
        const id = plugin.id.trim();
        if (!id) {
            continue;
        }
        const name = (plugin.name ?? id).trim() || id;
        const basePath = `plugins.entries.${id}`;
        next[basePath] = {
            ...next[basePath],
            label: name,
            help: plugin.description
                ? `${plugin.description} (plugin: ${id})`
                : `Plugin entry for ${id}.`,
        };
        next[`${basePath}.enabled`] = {
            ...next[`${basePath}.enabled`],
            label: `Enable ${name}`,
        };
        next[`${basePath}.config`] = {
            ...next[`${basePath}.config`],
            label: `${name} Config`,
            help: `Plugin-defined config payload for ${id}.`,
        };
        const uiHints = plugin.configUiHints ?? {};
        for (const [relPathRaw, hint] of Object.entries(uiHints)) {
            const relPath = relPathRaw.trim().replace(/^\./, "");
            if (!relPath) {
                continue;
            }
            const key = `${basePath}.config.${relPath}`;
            next[key] = {
                ...next[key],
                ...hint,
            };
        }
    }
    return next;
}
function applyChannelHints(hints, channels) {
    const next = { ...hints };
    for (const channel of channels) {
        const id = channel.id.trim();
        if (!id) {
            continue;
        }
        const basePath = `channels.${id}`;
        const current = next[basePath] ?? {};
        const label = channel.label?.trim();
        const help = channel.description?.trim();
        next[basePath] = {
            ...current,
            ...(label ? { label } : {}),
            ...(help ? { help } : {}),
        };
        const uiHints = channel.configUiHints ?? {};
        for (const [relPathRaw, hint] of Object.entries(uiHints)) {
            const relPath = relPathRaw.trim().replace(/^\./, "");
            if (!relPath) {
                continue;
            }
            const key = `${basePath}.${relPath}`;
            next[key] = {
                ...next[key],
                ...hint,
            };
        }
    }
    return next;
}
function listHeartbeatTargetChannels(channels) {
    const seen = new Set();
    const ordered = [];
    for (const id of CHANNEL_IDS) {
        const normalized = normalizeLowercaseStringOrEmpty(id);
        if (!normalized || seen.has(normalized)) {
            continue;
        }
        seen.add(normalized);
        ordered.push(normalized);
    }
    for (const channel of channels) {
        const normalized = normalizeLowercaseStringOrEmpty(channel.id);
        if (!normalized || seen.has(normalized)) {
            continue;
        }
        seen.add(normalized);
        ordered.push(normalized);
    }
    return ordered;
}
function applyHeartbeatTargetHints(hints, channels) {
    const next = { ...hints };
    const channelList = listHeartbeatTargetChannels(channels);
    const channelHelp = channelList.length ? ` Known channels: ${channelList.join(", ")}.` : "";
    const help = `Delivery target ("owner", "last", "none", or a channel id).${channelHelp}`;
    const paths = ["agents.defaults.heartbeat.target", "agents.entries.*.heartbeat.target"];
    for (const path of paths) {
        const current = next[path] ?? {};
        next[path] = {
            ...current,
            help: current.help ?? help,
            placeholder: current.placeholder ?? "owner",
        };
    }
    return next;
}
function applyPluginSchemas(schema, plugins) {
    const next = cloneSchema(schema);
    const root = asSchemaObject(next);
    const pluginsNode = asSchemaObject(root?.properties?.plugins);
    const entriesNode = asSchemaObject(pluginsNode?.properties?.entries);
    if (!entriesNode) {
        return next;
    }
    const entryBase = asSchemaObject(entriesNode.additionalProperties);
    const entryProperties = entriesNode.properties ?? {};
    entriesNode.properties = entryProperties;
    for (const plugin of plugins) {
        if (!plugin.configSchema) {
            continue;
        }
        const entrySchema = entryBase
            ? cloneSchema(entryBase)
            : { type: "object" };
        const entryObject = asSchemaObject(entrySchema) ?? { type: "object" };
        const baseConfigSchema = asSchemaObject(entryObject.properties?.config);
        const pluginSchema = asSchemaObject(plugin.configSchema);
        const nextConfigSchema = baseConfigSchema &&
            pluginSchema &&
            isObjectSchema(baseConfigSchema) &&
            isObjectSchema(pluginSchema)
            ? mergeObjectSchema(baseConfigSchema, pluginSchema)
            : cloneSchema(plugin.configSchema);
        entryObject.properties = {
            ...entryObject.properties,
            config: nextConfigSchema,
        };
        entryProperties[plugin.id] = entryObject;
    }
    return next;
}
function applyChannelSchemas(schema, channels) {
    const next = cloneSchema(schema);
    const root = asSchemaObject(next);
    const channelsNode = asSchemaObject(root?.properties?.channels);
    if (!channelsNode) {
        return next;
    }
    const channelProps = channelsNode.properties ?? {};
    channelsNode.properties = channelProps;
    for (const channel of channels) {
        if (!channel.configSchema) {
            continue;
        }
        const existing = asSchemaObject(channelProps[channel.id]);
        const incoming = asSchemaObject(channel.configSchema);
        if (existing && incoming && isObjectSchema(existing) && isObjectSchema(incoming)) {
            channelProps[channel.id] = mergeObjectSchema(existing, incoming);
        }
        else {
            channelProps[channel.id] = cloneSchema(channel.configSchema);
        }
    }
    return next;
}
let cachedBase = null;
const mergedSchemaCache = new Map();
const MERGED_SCHEMA_CACHE_MAX = 64;
function buildMergedSchemaCacheKey(params) {
    const plugins = params.plugins
        .map((plugin) => ({
        id: plugin.id,
        name: plugin.name,
        description: plugin.description,
        configSchema: plugin.configSchema ?? null,
        configUiHints: plugin.configUiHints ?? null,
    }))
        .toSorted((a, b) => a.id.localeCompare(b.id));
    const channels = params.channels
        .map((channel) => ({
        id: channel.id,
        label: channel.label,
        description: channel.description,
        configSchema: channel.configSchema ?? null,
        configUiHints: channel.configUiHints ?? null,
    }))
        .toSorted((a, b) => a.id.localeCompare(b.id));
    // Build the hash incrementally so we never materialize one giant JSON string.
    const hash = crypto.createHash("sha256");
    hash.update('{"plugins":[');
    plugins.forEach((plugin, index) => {
        if (index > 0) {
            hash.update(",");
        }
        hash.update(JSON.stringify(plugin));
    });
    hash.update('],"channels":[');
    channels.forEach((channel, index) => {
        if (index > 0) {
            hash.update(",");
        }
        hash.update(JSON.stringify(channel));
    });
    hash.update("]}");
    return hash.digest("hex");
}
function setMergedSchemaCache(key, value) {
    pruneMapToMaxSize(mergedSchemaCache, MERGED_SCHEMA_CACHE_MAX - 1);
    mergedSchemaCache.set(key, value);
}
function getBundledChannelSchemaMetadata() {
    return GENERATED_BUNDLED_CHANNEL_CONFIG_METADATA.map((entry) => {
        const metadata = Object.assign({ id: entry.channelId }, entry.label ? { label: entry.label } : {}, entry.description ? { description: entry.description } : {}, { configSchema: entry.schema });
        if ("uiHints" in entry) {
            metadata.configUiHints = entry.uiHints;
        }
        return metadata;
    });
}
/**
 * Materialize the presentation hints that need the merged schema: tiers resolve
 * per path, then shared channel leaves get their help, then tags derive.
 */
function resolveMergedUiHints(schema, hints) {
    return applyDerivedTags(applySharedChannelFieldHelp(applyResolvedConfigTierHints(schema, applyConfigTierHints(hints, { includePluginOwnedChannels: true }))));
}
function buildBaseConfigSchema() {
    if (cachedBase) {
        return cachedBase;
    }
    const generated = computeBaseConfigSchemaResponse();
    const bundledChannels = getBundledChannelSchemaMetadata();
    const mergedWithoutSensitiveHints = applyHeartbeatTargetHints(applyChannelHints(generated.uiHints, bundledChannels), bundledChannels);
    const mergedHints = applyDerivedTags(applySensitiveHints(mergedWithoutSensitiveHints, collectExtensionHintKeys(mergedWithoutSensitiveHints, [], bundledChannels)));
    const mergedSchema = applyChannelSchemas(generated.schema, bundledChannels);
    const next = {
        ...generated,
        schema: mergedSchema,
        uiHints: resolveMergedUiHints(mergedSchema, mergedHints),
    };
    cachedBase = next;
    return next;
}
export function buildConfigSchemaCore(params) {
    const base = buildBaseConfigSchema();
    const { plugins, channels } = limitExtensionSchemas({
        plugins: params?.plugins ?? [],
        channels: params?.channels ?? [],
    });
    if (plugins.length === 0 && channels.length === 0) {
        return base;
    }
    const useCache = params?.cache !== false;
    const cacheKey = useCache ? buildMergedSchemaCacheKey({ plugins, channels }) : null;
    if (cacheKey) {
        const cached = mergedSchemaCache.get(cacheKey);
        if (cached) {
            return cached;
        }
    }
    const mergedWithoutSensitiveHints = applyHeartbeatTargetHints(applyChannelHints(applyPluginHints(base.uiHints, plugins), channels), channels);
    const extensionHintKeys = collectExtensionHintKeys(mergedWithoutSensitiveHints, plugins, channels);
    const mergedHints = applyDerivedTags(applySensitiveUrlHints(applySensitiveHints(mergedWithoutSensitiveHints, extensionHintKeys), extensionHintKeys));
    const mergedSchema = applyChannelSchemas(applyPluginSchemas(base.schema, plugins), channels);
    const merged = {
        ...base,
        schema: mergedSchema,
        uiHints: resolveMergedUiHints(mergedSchema, mergedHints),
    };
    if (cacheKey) {
        setMergedSchemaCache(cacheKey, merged);
    }
    return merged;
}
function normalizeLookupPath(path) {
    return path
        .trim()
        .replace(/\[(\*|\d*)\]/g, (_match, segment) => `.${segment || "*"}`)
        .replace(/^\.+|\.+$/g, "")
        .replace(/\.+/g, ".");
}
function splitLookupPath(path) {
    const normalized = normalizeLookupPath(path);
    return normalized ? normalized.split(".").filter(Boolean) : [];
}
function resolveUiHintMatch(uiHints, path) {
    return findWildcardHintMatch({
        uiHints,
        path,
        splitPath: splitLookupPath,
    });
}
function resolveItemsSchema(schema, index) {
    if (Array.isArray(schema.items)) {
        const entry = index === undefined
            ? schema.items.find((candidate) => typeof candidate === "object" && candidate !== null)
            : schema.items[index];
        return entry && typeof entry === "object" ? entry : null;
    }
    return schema.items && typeof schema.items === "object" ? schema.items : null;
}
function resolveLookupChildSchema(schema, segment) {
    if (FORBIDDEN_LOOKUP_SEGMENTS.has(segment)) {
        return null;
    }
    const properties = schema.properties;
    if (properties && Object.hasOwn(properties, segment)) {
        return asSchemaObject(properties[segment]);
    }
    const itemIndex = parseConfigPathArrayIndex(segment);
    const items = resolveItemsSchema(schema, itemIndex);
    if ((segment === "*" || itemIndex !== undefined) && items) {
        return items;
    }
    for (const key of LOOKUP_SCHEMA_COMPOSITION_KEYS) {
        const variants = schema[key];
        if (!Array.isArray(variants)) {
            continue;
        }
        for (const variant of variants) {
            const variantSchema = asSchemaObject(variant);
            const resolved = variantSchema ? resolveLookupChildSchema(variantSchema, segment) : null;
            if (resolved) {
                return resolved;
            }
        }
    }
    if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
        return schema.additionalProperties;
    }
    return null;
}
function classifyLookupChildSchema(schema, segment) {
    if (schema.properties && Object.hasOwn(schema.properties, segment)) {
        return "property";
    }
    if (parseConfigPathArrayIndex(segment) !== undefined && resolveItemsSchema(schema)) {
        return "array-index";
    }
    for (const key of LOOKUP_SCHEMA_COMPOSITION_KEYS) {
        const variants = schema[key];
        if (!Array.isArray(variants)) {
            continue;
        }
        for (const variant of variants) {
            const variantSchema = asSchemaObject(variant);
            const kind = variantSchema ? classifyLookupChildSchema(variantSchema, segment) : null;
            if (kind) {
                return kind;
            }
        }
    }
    if (schema.additionalProperties === true || typeof schema.additionalProperties === "object") {
        return propertyNameSchemaAllows(schema.propertyNames, segment)
            ? "record-key"
            : "invalid-record-key";
    }
    return null;
}
const PROPERTY_NAME_SCHEMA_KEYS = new Set([
    "$id",
    "$schema",
    "title",
    "description",
    "type",
    "const",
    "enum",
    "pattern",
    "minLength",
    "maxLength",
    "anyOf",
    "oneOf",
    "allOf",
]);
function propertyNameSchemaAllows(schema, value) {
    if (schema === undefined || schema === true) {
        return true;
    }
    if (schema === false) {
        return false;
    }
    const object = asSchemaObject(schema);
    if (!object || Object.keys(object).some((key) => !PROPERTY_NAME_SCHEMA_KEYS.has(key))) {
        return false;
    }
    const types = Array.isArray(object.type) ? object.type : [object.type];
    if (object.type !== undefined && !types.includes("string")) {
        return false;
    }
    if (object.const !== undefined && object.const !== value) {
        return false;
    }
    if (Array.isArray(object.enum) && !object.enum.includes(value)) {
        return false;
    }
    if (typeof object.minLength === "number" && value.length < object.minLength) {
        return false;
    }
    if (typeof object.maxLength === "number" && value.length > object.maxLength) {
        return false;
    }
    if (typeof object.pattern === "string") {
        try {
            if (!new RegExp(object.pattern).test(value)) {
                return false;
            }
        }
        catch {
            return false;
        }
    }
    if (object.allOf?.some((candidate) => !propertyNameSchemaAllows(candidate, value))) {
        return false;
    }
    if (object.anyOf &&
        !object.anyOf.some((candidate) => propertyNameSchemaAllows(candidate, value))) {
        return false;
    }
    if (object.oneOf &&
        object.oneOf.filter((candidate) => propertyNameSchemaAllows(candidate, value)).length !== 1) {
        return false;
    }
    return true;
}
/** Classify one already-parsed path segment without losing dots inside record keys. */
export function classifyConfigSchemaPathSegment(response, parentParts, segment) {
    let current = asSchemaObject(response.schema);
    if (!current) {
        return null;
    }
    for (const parentPart of parentParts) {
        const next = resolveLookupChildSchema(current, parentPart);
        if (!next) {
            return null;
        }
        current = next;
    }
    return classifyLookupChildSchema(current, segment);
}
function stripSchemaForLookup(schema, nestedFormDepth = 0) {
    const next = {};
    for (const [key, value] of Object.entries(schema)) {
        if (LOOKUP_SCHEMA_STRING_KEYS.has(key) && typeof value === "string") {
            next[key] = value;
            continue;
        }
        if (LOOKUP_SCHEMA_NUMBER_KEYS.has(key) && typeof value === "number") {
            next[key] = value;
            continue;
        }
        if (LOOKUP_SCHEMA_BOOLEAN_KEYS.has(key) && typeof value === "boolean") {
            next[key] = value;
            continue;
        }
        if (key === "type") {
            if (typeof value === "string") {
                next[key] = value;
            }
            else if (Array.isArray(value) && value.every((entry) => typeof entry === "string")) {
                next[key] = [...value];
            }
            continue;
        }
        if (key === "enum" && Array.isArray(value)) {
            const entries = value.filter((entry) => entry === null ||
                typeof entry === "string" ||
                typeof entry === "number" ||
                typeof entry === "boolean");
            if (entries.length === value.length) {
                next[key] = [...entries];
            }
            continue;
        }
        if (key === "const" &&
            (value === null ||
                typeof value === "string" ||
                typeof value === "number" ||
                typeof value === "boolean")) {
            next[key] = value;
        }
    }
    if (schema.properties &&
        ((nestedFormDepth > 0 && nestedFormDepth <= LOOKUP_SCHEMA_NESTED_FORM_DEPTH) ||
            (schema.additionalProperties && typeof schema.additionalProperties === "object"))) {
        next.properties = Object.fromEntries(Object.entries(schema.properties).map(([key, child]) => [
            key,
            stripSchemaForLookup(child, nestedFormDepth + 1),
        ]));
    }
    if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
        next.additionalProperties = stripSchemaForLookup(schema.additionalProperties, nestedFormDepth + 1);
    }
    if (Array.isArray(schema.items)) {
        next.items = schema.items.map((item) => stripSchemaForLookup(item, nestedFormDepth + 1));
    }
    else if (schema.items && typeof schema.items === "object") {
        next.items = stripSchemaForLookup(schema.items, nestedFormDepth + 1);
    }
    if (nestedFormDepth <= LOOKUP_SCHEMA_NESTED_FORM_DEPTH) {
        for (const key of LOOKUP_SCHEMA_COMPOSITION_KEYS) {
            const variants = schema[key];
            if (!Array.isArray(variants)) {
                continue;
            }
            next[key] = variants
                .filter((variant) => variant && typeof variant === "object")
                .map((variant) => stripSchemaForLookup(variant, nestedFormDepth + 1));
        }
    }
    return next;
}
function buildLookupChildren(schema, path, uiHints, resolveReloadMetadata) {
    const children = [];
    const required = new Set(schema.required ?? []);
    const pushChild = (key, childSchema, isRequired) => {
        const childPath = path ? `${path}.${key}` : key;
        const resolvedHint = resolveUiHintMatch(uiHints, childPath);
        const reloadMetadata = resolveReloadMetadata?.(childPath);
        children.push({
            key,
            path: childPath,
            type: childSchema.type,
            required: isRequired,
            hasChildren: schemaHasChildren(childSchema),
            reloadKind: reloadMetadata?.kind,
            hint: resolvedHint?.hint,
            hintPath: resolvedHint?.path,
        });
    };
    for (const [key, childSchema] of Object.entries(schema.properties ?? {})) {
        pushChild(key, childSchema, required.has(key));
    }
    const wildcardSchema = (schema.additionalProperties &&
        typeof schema.additionalProperties === "object" &&
        !Array.isArray(schema.additionalProperties)
        ? schema.additionalProperties
        : null) ?? resolveItemsSchema(schema);
    if (wildcardSchema) {
        pushChild("*", wildcardSchema, false);
    }
    return children;
}
export function lookupConfigSchema(response, path, resolveReloadMetadata) {
    const wantsRoot = path.trim() === ".";
    const normalizedPath = normalizeLookupPath(path);
    if (!normalizedPath && !wantsRoot) {
        return null;
    }
    const parts = splitLookupPath(normalizedPath);
    if ((!wantsRoot && parts.length === 0) || parts.length > MAX_LOOKUP_PATH_SEGMENTS) {
        return null;
    }
    let current = asSchemaObject(response.schema);
    if (!current) {
        return null;
    }
    for (const segment of parts) {
        const next = resolveLookupChildSchema(current, segment);
        if (!next) {
            return null;
        }
        current = next;
    }
    const resolvedHint = resolveUiHintMatch(response.uiHints, normalizedPath);
    const reloadMetadata = resolveReloadMetadata?.(normalizedPath);
    return {
        path: wantsRoot ? "." : normalizedPath,
        schema: stripSchemaForLookup(current),
        reloadKind: reloadMetadata?.kind,
        hint: resolvedHint?.hint,
        hintPath: resolvedHint?.path,
        children: buildLookupChildren(current, wantsRoot ? "" : normalizedPath, response.uiHints, resolveReloadMetadata),
    };
}
/* oxlint-disable max-lines -- TODO: split this grandfathered oversized file. */
