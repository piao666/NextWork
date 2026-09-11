import { normalizeLowercaseStringOrEmpty, normalizeOptionalString, } from "@openclaw/normalization-core/string-coerce";
import { resolveSessionModelIdentityRef } from "../agents/session-model-ref.js";
import { getSessionDisplaySubagentRunByChildSessionKey } from "../agents/subagents/registry/subagent-registry-read.js";
import { buildGroupDisplayName, } from "../config/sessions.js";
import { normalizeAgentId, parseAgentSessionKey } from "../routing/session-key.js";
import { sessionDeliveryChannel, sessionDeliveryOrigin } from "../utils/delivery-context.shared.js";
import { resolveSessionStoreAgentId } from "./session-store-key.js";
import { resolveSessionDisplayModelIdentityRefCached } from "./session-utils-model.js";
import { buildSingleRowStoreChildSessionsByKey, resolveSessionSelectedModelRef, } from "./session-utils-projection.js";
import { buildGatewaySessionRow } from "./session-utils-row.js";
import { isGroupOrChannelDisplaySession, loadGatewaySessionEntryReadOnly, parseGroupKey, } from "./session-utils-store.js";
export function resolveSessionListSearchDisplayName(key, entry) {
    if (entry?.displayName) {
        return entry.displayName;
    }
    const parsed = parseGroupKey(key);
    const channel = sessionDeliveryChannel(entry) ?? parsed?.channel;
    if (isGroupOrChannelDisplaySession(entry, parsed) && channel) {
        return buildGroupDisplayName({
            provider: channel,
            subject: entry?.subject,
            groupChannel: entry?.groupChannel,
            space: entry?.space,
            id: parsed?.id,
            key,
        });
    }
    return entry?.label ?? sessionDeliveryOrigin(entry)?.label;
}
function addSessionListSearchModelFields(fields, identity) {
    const provider = normalizeOptionalString(identity.provider);
    const model = normalizeOptionalString(identity.model);
    fields.push(provider, model);
    if (provider && model) {
        fields.push(`${provider}/${model}`);
    }
}
export function matchesSessionListSearch(fields, search) {
    return fields.some((field) => typeof field === "string" && normalizeLowercaseStringOrEmpty(field).includes(search));
}
export function appendStoredSessionModelSearchFields(fields, entry) {
    const provider = normalizeOptionalString(entry?.modelProvider);
    const model = normalizeOptionalString(entry?.model);
    fields.push(provider, model);
    if (provider && model) {
        fields.push(`${provider}/${model}`);
    }
}
export function shouldResolveDerivedSessionModelSearchFields(search) {
    // Agent session-key searches are already covered by cheap key fields; do not
    // hydrate model metadata for every non-matching row on hot TUI lookups.
    return !search.startsWith("agent:");
}
export function resolveSessionListRowContext(params) {
    return params.rowContext ?? params.getRowContext?.();
}
export function resolveSessionListSearchModelFields(params) {
    const parsedAgent = parseAgentSessionKey(params.key);
    const agentId = normalizeAgentId(parsedAgent?.agentId ?? params.agentId ?? resolveSessionStoreAgentId(params.cfg, params.key));
    const subagentRun = params.rowContext
        ? params.rowContext.subagentRuns.getDisplaySubagentRun(params.key)
        : getSessionDisplaySubagentRunByChildSessionKey(params.key);
    const selectedModel = resolveSessionSelectedModelRef({
        cfg: params.cfg,
        entry: params.entry,
        agentId,
        rowContext: params.rowContext,
        allowPluginNormalization: false,
    });
    const resolvedModel = resolveSessionModelIdentityRef(params.cfg, params.entry, agentId, subagentRun?.model, { allowPluginNormalization: false });
    const displayModelIdentity = resolveSessionDisplayModelIdentityRefCached({
        cfg: params.cfg,
        agentId,
        provider: selectedModel.provider,
        model: selectedModel.model,
        rowContext: params.rowContext,
    });
    const fields = [];
    addSessionListSearchModelFields(fields, {
        provider: params.entry?.modelProvider,
        model: params.entry?.model,
    });
    addSessionListSearchModelFields(fields, resolvedModel);
    addSessionListSearchModelFields(fields, selectedModel);
    addSessionListSearchModelFields(fields, displayModelIdentity);
    return fields;
}
function loadGatewaySessionSnapshot(sessionKey, options, lightweight = false) {
    const now = options?.now ?? Date.now();
    const { cfg, storePath, store, entry, canonicalKey } = loadGatewaySessionEntryReadOnly(sessionKey, {
        clone: false,
        includeStoreChildEntries: true,
        ...(options?.agentId ? { agentId: options.agentId } : {}),
    });
    if (!entry) {
        return { row: null };
    }
    const storeChildSessionsByKey = buildSingleRowStoreChildSessionsByKey({
        storePath,
        store,
        key: canonicalKey,
        now,
    });
    const lifecycleRunId = entry.lifecycleRunId;
    return {
        ...(lifecycleRunId === undefined ? {} : { lifecycleRunId }),
        row: buildGatewaySessionRow({
            cfg,
            storePath,
            store,
            key: canonicalKey,
            entry,
            now,
            includeDerivedTitles: options?.includeDerivedTitles,
            includeLastMessage: options?.includeLastMessage,
            transcriptUsageMaxBytes: options?.transcriptUsageMaxBytes,
            storeChildSessionsByKey,
            skipTranscriptUsageFallback: lightweight,
            lightweightListRow: lightweight,
            ...(options?.agentId ? { agentId: options.agentId } : {}),
        }),
    };
}
export function loadGatewaySessionLifecycleSnapshot(sessionKey, options) {
    return loadGatewaySessionSnapshot(sessionKey, options, true);
}
export function loadGatewaySessionRow(sessionKey, options) {
    return loadGatewaySessionSnapshot(sessionKey, options).row;
}
export function buildGatewaySessionInfo(params) {
    const now = params.now ?? Date.now();
    const storeChildSessionsByKey = buildSingleRowStoreChildSessionsByKey({
        storePath: params.storePath,
        store: params.store,
        key: params.key,
        now,
    });
    return buildGatewaySessionRow({
        cfg: params.cfg,
        storePath: params.storePath,
        store: params.store,
        key: params.key,
        entry: params.entry,
        agentId: params.agentId,
        modelCatalog: params.modelCatalog,
        now,
        storeChildSessionsByKey,
        skipTranscriptUsageFallback: true,
        lightweightListRow: true,
    });
}
