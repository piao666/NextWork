// Plugin state store exposes persisted per-plugin state operations.
import { closeOpenClawStateDatabaseForTest } from "../state/openclaw-state-db.js";
import { clearPluginStateDatabaseForTests, closePluginStateDatabase, MAX_PLUGIN_STATE_VALUE_BYTES, pluginStateClear, pluginStateConsume, pluginStateDelete, pluginStateDeleteIf, pluginStateEntries, pluginStateLookup, pluginStateRegister, pluginStateRegisterIfAbsent, pluginStateRegisterSequencedJournalEntry, pluginStateUpdate, } from "./plugin-state-store.sqlite.js";
import { PluginStateStoreError } from "./plugin-state-store.types.js";
import { serializePluginStoreJson, validateOptionalPluginStoreTtlMs, validatePluginStoreKey, validatePluginStoreNamespace, } from "./plugin-store-validation.js";
export { closePluginStateDatabase, countPluginStateLiveEntries, getPluginStateCapacity, MAX_PLUGIN_STATE_ENTRIES_PER_PLUGIN, MAX_PLUGIN_STATE_BULK_DELETE_ENTRIES, pluginStateDeleteEntriesIfUnchanged, pluginStateDoctorEntriesInKeyRange, pluginStateEntriesInKeyRange, resolveMaxPluginStateEntriesPerPlugin, sweepExpiredPluginStateEntries, } from "./plugin-state-store.sqlite.js";
const namespaceOptionSignatures = new Map();
function invalidInput(message, operation = "register") {
    return new PluginStateStoreError(message, {
        code: "PLUGIN_STATE_INVALID_INPUT",
        operation,
    });
}
function validateNamespace(value, operation = "open") {
    return validatePluginStoreNamespace({
        value,
        label: "plugin state",
        errors: {
            invalid: (message) => invalidInput(message, operation),
            limit: (message) => invalidInput(message, operation),
        },
    });
}
function validateKey(value, operation = "register") {
    return validatePluginStoreKey({
        value,
        label: "plugin state",
        errors: {
            invalid: (message) => invalidInput(message, operation),
            limit: (message) => invalidInput(message, operation),
        },
    });
}
function validateMaxEntries(value) {
    if (!Number.isInteger(value) || value < 1) {
        throw invalidInput("plugin state maxEntries must be an integer >= 1", "open");
    }
    return value;
}
function validateOverflowPolicy(value) {
    if (value === undefined || value === "evict-oldest") {
        return "evict-oldest";
    }
    if (value === "reject-new") {
        return value;
    }
    throw invalidInput("plugin state overflowPolicy must be evict-oldest or reject-new", "open");
}
function validateOptionalTtlMs(value, operation = "register") {
    return validateOptionalPluginStoreTtlMs({
        value,
        label: "plugin state ttlMs",
        errors: {
            invalid: (message) => invalidInput(message, operation),
            limit: (message) => invalidInput(message, operation),
        },
    });
}
function prepareRegisterParams(key, value, defaultTtlMs, opts) {
    const normalizedKey = validateKey(key, "register");
    const json = serializePluginStoreJson({
        value,
        label: "plugin state value",
        maxBytes: MAX_PLUGIN_STATE_VALUE_BYTES,
        errors: {
            invalid: (message) => invalidInput(message, "register"),
            limit: (message) => new PluginStateStoreError(message, {
                code: "PLUGIN_STATE_LIMIT_EXCEEDED",
                operation: "register",
            }),
        },
    });
    const ttlMs = validateOptionalTtlMs(opts?.ttlMs, "register") ?? defaultTtlMs;
    return {
        key: normalizedKey,
        valueJson: json,
        ...(ttlMs != null ? { ttlMs } : {}),
    };
}
function assertConsistentOptions(pluginId, namespace, signature) {
    const key = `${pluginId}\0${namespace}`;
    const existing = namespaceOptionSignatures.get(key);
    if (!existing) {
        namespaceOptionSignatures.set(key, signature);
        return;
    }
    if (existing.maxEntries !== signature.maxEntries ||
        existing.overflowPolicy !== signature.overflowPolicy ||
        existing.defaultTtlMs !== signature.defaultTtlMs) {
        // A namespace is a shared storage contract. Reopening it with different
        // limits would make eviction/TTL behavior depend on call order.
        throw invalidInput(`plugin state namespace ${namespace} for ${pluginId} was reopened with incompatible options`, "open");
    }
}
function createKeyedStoreForPluginId(pluginId, options) {
    const store = createSyncKeyedStoreForPluginId(pluginId, options);
    return {
        register: async (...args) => store.register(...args),
        registerIfAbsent: async (...args) => store.registerIfAbsent(...args),
        update: async (...args) => store.update(...args),
        deleteIf: async (...args) => store.deleteIf(...args),
        lookup: async (...args) => store.lookup(...args),
        consume: async (...args) => store.consume(...args),
        delete: async (...args) => store.delete(...args),
        entries: async () => store.entries(),
        clear: async () => store.clear(),
    };
}
function createSyncKeyedStoreForPluginId(pluginId, options) {
    const namespace = validateNamespace(options.namespace);
    const maxEntries = validateMaxEntries(options.maxEntries);
    const overflowPolicy = validateOverflowPolicy(options.overflowPolicy);
    const defaultTtlMs = validateOptionalTtlMs(options.defaultTtlMs);
    const env = options.env;
    assertConsistentOptions(pluginId, namespace, { maxEntries, overflowPolicy, defaultTtlMs });
    return {
        register(key, value, opts) {
            const params = prepareRegisterParams(key, value, defaultTtlMs, opts);
            pluginStateRegister({
                pluginId,
                namespace,
                key: params.key,
                valueJson: params.valueJson,
                maxEntries,
                overflowPolicy,
                ...(env ? { env } : {}),
                ...(params.ttlMs != null ? { ttlMs: params.ttlMs } : {}),
            });
        },
        registerIfAbsent(key, value, opts) {
            const params = prepareRegisterParams(key, value, defaultTtlMs, opts);
            return pluginStateRegisterIfAbsent({
                pluginId,
                namespace,
                key: params.key,
                valueJson: params.valueJson,
                maxEntries,
                overflowPolicy,
                ...(env ? { env } : {}),
                ...(params.ttlMs != null ? { ttlMs: params.ttlMs } : {}),
            });
        },
        update(key, updateValue, opts) {
            const normalizedKey = validateKey(key, "register");
            return pluginStateUpdate({
                pluginId,
                namespace,
                key: normalizedKey,
                maxEntries,
                overflowPolicy,
                updateValueJson: (current) => {
                    const next = updateValue(current);
                    if (next === undefined) {
                        return undefined;
                    }
                    const params = prepareRegisterParams(normalizedKey, next, defaultTtlMs, opts);
                    return {
                        valueJson: params.valueJson,
                        ...(params.ttlMs != null ? { ttlMs: params.ttlMs } : {}),
                    };
                },
                ...(env ? { env } : {}),
            });
        },
        deleteIf(key, predicate) {
            const normalizedKey = validateKey(key, "delete");
            return pluginStateDeleteIf({
                pluginId,
                namespace,
                key: normalizedKey,
                predicate: (current) => predicate(current),
                ...(env ? { env } : {}),
            });
        },
        lookup(key) {
            const normalizedKey = validateKey(key, "lookup");
            return pluginStateLookup({
                pluginId,
                namespace,
                key: normalizedKey,
                ...(env ? { env } : {}),
            });
        },
        consume(key) {
            const normalizedKey = validateKey(key, "consume");
            return pluginStateConsume({
                pluginId,
                namespace,
                key: normalizedKey,
                ...(env ? { env } : {}),
            });
        },
        delete(key) {
            const normalizedKey = validateKey(key, "delete");
            return pluginStateDelete({
                pluginId,
                namespace,
                key: normalizedKey,
                ...(env ? { env } : {}),
            });
        },
        entries() {
            return pluginStateEntries({
                pluginId,
                namespace,
                ...(env ? { env } : {}),
            });
        },
        clear() {
            pluginStateClear({ pluginId, namespace, ...(env ? { env } : {}) });
        },
    };
}
/**
 * Migration-only write path that preserves a legacy entry's original creation
 * timestamp. Cap eviction removes the oldest `created_at` first, so imported
 * rows must keep their real age instead of being stamped with the import time
 * (which would let later live writes evict fresher pre-existing rows first).
 * Not part of the plugin-facing store API.
 */
export function registerMigratedPluginStateEntry(params) {
    if (!Number.isFinite(params.createdAtMs) || params.createdAtMs < 0) {
        throw invalidInput("plugin state migration createdAtMs must be a non-negative finite number");
    }
    const namespace = validateNamespace(params.namespace, "register");
    const maxEntries = validateMaxEntries(params.maxEntries);
    const overflowPolicy = validateOverflowPolicy(params.overflowPolicy);
    const defaultTtlMs = validateOptionalTtlMs(params.defaultTtlMs);
    const prepared = prepareRegisterParams(params.key, params.value, defaultTtlMs, params.ttlMs != null ? { ttlMs: params.ttlMs } : undefined);
    pluginStateRegister({
        pluginId: params.pluginId,
        namespace,
        key: prepared.key,
        valueJson: prepared.valueJson,
        maxEntries,
        overflowPolicy,
        createdAtMs: Math.floor(params.createdAtMs),
        ...(params.env ? { env: params.env } : {}),
        ...(prepared.ttlMs != null ? { ttlMs: prepared.ttlMs } : {}),
    });
}
/** Opens an async plugin-state namespace for a non-core plugin id. */
export function createPluginStateKeyedStore(pluginId, options) {
    if (pluginId.startsWith("core:")) {
        throw invalidInput("Plugin ids starting with 'core:' are reserved for core consumers.", "open");
    }
    return createKeyedStoreForPluginId(pluginId, options);
}
/** Opens a sync plugin-state namespace for a non-core plugin id. */
export function createPluginStateSyncKeyedStore(pluginId, options) {
    if (pluginId.startsWith("core:")) {
        throw invalidInput("Plugin ids starting with 'core:' are reserved for core consumers.", "open");
    }
    return createSyncKeyedStoreForPluginId(pluginId, options);
}
/** Atomically allocates a workspace sequence and appends one journal entry. */
export function registerPluginStateSyncSequencedJournalEntry(params) {
    if (params.pluginId.startsWith("core:")) {
        throw invalidInput("Plugin ids starting with 'core:' are reserved for core consumers.", "open");
    }
    if (!Number.isSafeInteger(params.initialSequence) || params.initialSequence < 0) {
        throw invalidInput("plugin state initial journal sequence must be a safe non-negative integer");
    }
    const cursorNamespace = validateNamespace(params.cursorOptions.namespace);
    const cursorMaxEntries = validateMaxEntries(params.cursorOptions.maxEntries);
    const cursorOverflowPolicy = validateOverflowPolicy(params.cursorOptions.overflowPolicy);
    const cursorDefaultTtlMs = validateOptionalTtlMs(params.cursorOptions.defaultTtlMs);
    const journalNamespace = validateNamespace(params.journalOptions.namespace);
    const journalMaxEntries = validateMaxEntries(params.journalOptions.maxEntries);
    const journalOverflowPolicy = validateOverflowPolicy(params.journalOptions.overflowPolicy);
    const journalDefaultTtlMs = validateOptionalTtlMs(params.journalOptions.defaultTtlMs);
    if (cursorOverflowPolicy !== "evict-oldest" ||
        journalOverflowPolicy !== "evict-oldest" ||
        cursorDefaultTtlMs !== undefined ||
        journalDefaultTtlMs !== undefined) {
        throw invalidInput("sequenced plugin state journals require non-expiring evict-oldest stores");
    }
    if (params.cursorOptions.env !== params.journalOptions.env) {
        throw invalidInput("sequenced plugin state journal stores must share one environment");
    }
    const cursorKey = validateKey(params.cursorKey);
    assertConsistentOptions(params.pluginId, cursorNamespace, {
        maxEntries: cursorMaxEntries,
        overflowPolicy: cursorOverflowPolicy,
        defaultTtlMs: cursorDefaultTtlMs,
    });
    assertConsistentOptions(params.pluginId, journalNamespace, {
        maxEntries: journalMaxEntries,
        overflowPolicy: journalOverflowPolicy,
        defaultTtlMs: journalDefaultTtlMs,
    });
    return pluginStateRegisterSequencedJournalEntry({
        pluginId: params.pluginId,
        cursorNamespace,
        cursorKey,
        cursorMaxEntries,
        journalNamespace,
        journalMaxEntries,
        initialSequence: params.initialSequence,
        readCursorSequence(valueJson) {
            try {
                const value = JSON.parse(valueJson);
                return value.kind === "cursor" && Number.isSafeInteger(value.lastSequence)
                    ? value.lastSequence
                    : undefined;
            }
            catch {
                return undefined;
            }
        },
        prepareEntry(sequence) {
            const cursor = prepareRegisterParams(cursorKey, { kind: "cursor", lastSequence: sequence });
            const journal = prepareRegisterParams(params.journalKey(sequence), params.journalValue(sequence));
            return {
                cursorValueJson: cursor.valueJson,
                journalKey: journal.key,
                journalValueJson: journal.valueJson,
            };
        },
        ...(params.cursorOptions.env ? { env: params.cursorOptions.env } : {}),
    });
}
/** Doctor-only import that preserves source age and remaining retention. */
export function importPluginStateEntriesForDoctor(pluginId, options, entries) {
    if (pluginId.startsWith("core:")) {
        throw invalidInput("Plugin ids starting with 'core:' are reserved for core consumers.", "open");
    }
    const namespace = validateNamespace(options.namespace);
    const maxEntries = validateMaxEntries(options.maxEntries);
    const overflowPolicy = validateOverflowPolicy(options.overflowPolicy);
    const defaultTtlMs = validateOptionalTtlMs(options.defaultTtlMs);
    const env = options.env;
    assertConsistentOptions(pluginId, namespace, { maxEntries, overflowPolicy, defaultTtlMs });
    for (const entry of entries) {
        if (!Number.isSafeInteger(entry.createdAt)) {
            throw invalidInput("plugin state import createdAt must be a safe integer", "register");
        }
        const prepared = prepareRegisterParams(entry.key, entry.value, defaultTtlMs, entry.ttlMs != null ? { ttlMs: entry.ttlMs } : undefined);
        pluginStateRegister({
            pluginId,
            namespace,
            key: prepared.key,
            valueJson: prepared.valueJson,
            maxEntries,
            overflowPolicy,
            createdAtMs: entry.createdAt,
            ...(env ? { env } : {}),
            ...(prepared.ttlMs != null ? { ttlMs: prepared.ttlMs } : {}),
        });
    }
}
/** Opens a sync plugin-state namespace for a trusted core owner id. */
export function createCorePluginStateSyncKeyedStore(options) {
    return createSyncKeyedStoreForPluginId(options.ownerId, options);
}
/** Clears plugin-state rows and option signatures for tests. */
function clearPluginStateStoreForTests() {
    clearPluginStateDatabaseForTests();
    namespaceOptionSignatures.clear();
}
/** Resets plugin-state module/database state for isolated tests. */
export function resetPluginStateStoreForTests(options = {}) {
    if (options.closeDatabase !== false) {
        closePluginStateDatabase();
        closeOpenClawStateDatabaseForTest();
    }
    namespaceOptionSignatures.clear();
}
if (process.env.VITEST || process.env.NODE_ENV === "test") {
    globalThis[Symbol.for("openclaw.pluginStateStoreTestApi")] = {
        clearPluginStateStoreForTests,
    };
}
