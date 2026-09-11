/** Shared predicates and mutations for plugin host-owned session-state cleanup. */
import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";
import { normalizeOptionalAgentRuntimeId } from "../../agents/agent-runtime-id.js";
import { normalizeSessionEntrySlotKey } from "../../plugins/session-entry-slot-keys.js";
function collectStoredSessionEntrySlotKeys(entry, pluginId) {
    const slotKeys = new Set();
    const storedSlotKeys = entry.pluginExtensionSlotKeys;
    if (!storedSlotKeys) {
        return slotKeys;
    }
    const records = pluginId === undefined
        ? Object.values(storedSlotKeys)
        : storedSlotKeys[pluginId]
            ? [storedSlotKeys[pluginId]]
            : [];
    for (const record of records) {
        for (const slotKey of Object.values(record)) {
            const normalized = normalizeSessionEntrySlotKey(slotKey);
            if (normalized.ok) {
                slotKeys.add(normalized.key);
            }
        }
    }
    return slotKeys;
}
function collectPromotedSessionEntrySlotKeys(entry, pluginId, sessionEntrySlotKeys) {
    const slotKeys = collectStoredSessionEntrySlotKeys(entry, pluginId);
    for (const slotKey of sessionEntrySlotKeys ?? []) {
        slotKeys.add(slotKey);
    }
    return slotKeys;
}
function clearPromotedSessionEntrySlots(entry, pluginId, sessionEntrySlotKeys, options = {}) {
    const slotKeys = options.includeStoredSlotKeys === false && sessionEntrySlotKeys
        ? new Set(sessionEntrySlotKeys)
        : collectPromotedSessionEntrySlotKeys(entry, pluginId, sessionEntrySlotKeys);
    for (const slotKey of slotKeys) {
        Reflect.deleteProperty(entry, slotKey);
    }
    if (!options.pruneSlotOwnership || !entry.pluginExtensionSlotKeys) {
        return;
    }
    // Restart cleanup prunes only ownership for slot keys that disappeared from the new registry.
    const pruneRecord = (record) => {
        for (const [namespace, slotKey] of Object.entries(record)) {
            const normalized = normalizeSessionEntrySlotKey(slotKey);
            if (normalized.ok && slotKeys.has(normalized.key)) {
                delete record[namespace];
            }
        }
    };
    if (pluginId) {
        const record = entry.pluginExtensionSlotKeys[pluginId];
        if (record) {
            pruneRecord(record);
            if (Object.keys(record).length === 0) {
                delete entry.pluginExtensionSlotKeys[pluginId];
            }
        }
    }
    else {
        for (const record of Object.values(entry.pluginExtensionSlotKeys)) {
            pruneRecord(record);
        }
        for (const [ownerPluginId, record] of Object.entries(entry.pluginExtensionSlotKeys)) {
            if (Object.keys(record).length === 0) {
                delete entry.pluginExtensionSlotKeys[ownerPluginId];
            }
        }
    }
    if (Object.keys(entry.pluginExtensionSlotKeys).length === 0) {
        delete entry.pluginExtensionSlotKeys;
    }
}
/** Clears plugin-owned extension state from one session entry. */
export function clearPluginOwnedSessionState(entry, pluginId, sessionEntrySlotKeys) {
    clearPromotedSessionEntrySlots(entry, pluginId, sessionEntrySlotKeys);
    if (!pluginId) {
        delete entry.pluginExtensions;
        delete entry.pluginExtensionSlotKeys;
        delete entry.pluginNextTurnInjections;
        return;
    }
    if (entry.pluginExtensions) {
        delete entry.pluginExtensions[pluginId];
        if (Object.keys(entry.pluginExtensions).length === 0) {
            delete entry.pluginExtensions;
        }
    }
    if (entry.pluginExtensionSlotKeys) {
        delete entry.pluginExtensionSlotKeys[pluginId];
        if (Object.keys(entry.pluginExtensionSlotKeys).length === 0) {
            delete entry.pluginExtensionSlotKeys;
        }
    }
    if (entry.pluginNextTurnInjections) {
        delete entry.pluginNextTurnInjections[pluginId];
        if (Object.keys(entry.pluginNextTurnInjections).length === 0) {
            delete entry.pluginNextTurnInjections;
        }
    }
}
function hasPromotedSessionEntrySlot(entry, pluginId, sessionEntrySlotKeys) {
    const slotKeys = collectPromotedSessionEntrySlotKeys(entry, pluginId, sessionEntrySlotKeys);
    if (slotKeys.size === 0) {
        return false;
    }
    for (const slotKey of slotKeys) {
        if (Object.hasOwn(entry, slotKey)) {
            return true;
        }
    }
    return false;
}
function hasPluginOwnedSessionState(entry, pluginId, sessionEntrySlotKeys) {
    if (hasPromotedSessionEntrySlot(entry, pluginId, sessionEntrySlotKeys)) {
        return true;
    }
    if (!pluginId) {
        return Boolean(entry.pluginExtensions || entry.pluginExtensionSlotKeys || entry.pluginNextTurnInjections);
    }
    return Boolean(entry.pluginExtensions?.[pluginId] ||
        entry.pluginExtensionSlotKeys?.[pluginId] ||
        entry.pluginNextTurnInjections?.[pluginId]);
}
export function matchesPluginHostCleanupSession(entryKey, entry, sessionKey) {
    const normalizedSessionKey = normalizeLowercaseStringOrEmpty(sessionKey);
    if (!normalizedSessionKey) {
        return true;
    }
    return (normalizeLowercaseStringOrEmpty(entryKey) === normalizedSessionKey ||
        normalizeLowercaseStringOrEmpty(entry.sessionId) === normalizedSessionKey);
}
export function shouldSkipPluginHostCleanupStore(params) {
    if (!params.pluginId && !params.sessionKey) {
        return true;
    }
    return params.mode === "promoted-slots" && (params.sessionEntrySlotKeys?.size ?? 0) === 0;
}
export function hasPluginHostCleanupTarget(entry, params) {
    if (params.mode === "promoted-slots") {
        return hasPromotedSessionEntrySlot(entry, params.pluginId, params.sessionEntrySlotKeys);
    }
    return hasPluginOwnedSessionState(entry, params.pluginId, params.sessionEntrySlotKeys);
}
export function isLockedHarnessSessionOwnedByPlugin(entry, preserveLockedHarnessIds) {
    if (entry.modelSelectionLocked !== true || !preserveLockedHarnessIds?.size) {
        return false;
    }
    const harnessId = normalizeOptionalAgentRuntimeId(entry.agentHarnessId);
    return harnessId !== undefined && preserveLockedHarnessIds.has(harnessId);
}
export function clearPluginHostCleanupTarget(entry, params) {
    if (params.mode === "promoted-slots") {
        clearPromotedSessionEntrySlots(entry, params.pluginId, params.sessionEntrySlotKeys, {
            includeStoredSlotKeys: false,
            pruneSlotOwnership: true,
        });
        return;
    }
    clearPluginOwnedSessionState(entry, params.pluginId, params.sessionEntrySlotKeys);
}
