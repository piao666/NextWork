// Binds plugin conversations to stable channel and agent identifiers.
import crypto from "node:crypto";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { createConversationBindingRecord, resolveConversationBindingRecord, unbindConversationBindingRecord, } from "../bindings/records.js";
import { getChannelPlugin, normalizeChannelId } from "../channels/plugins/index.js";
import { formatErrorMessage } from "../infra/errors.js";
import { executeSqliteQuerySync, getNodeSqliteKysely } from "../infra/kysely-sync.js";
import { createSubsystemLogger } from "../logging/subsystem.js";
import { resolveGlobalMap, resolveGlobalSingleton } from "../shared/global-singleton.js";
import { openOpenClawStateDatabase, runOpenClawStateWriteTransaction, } from "../state/openclaw-state-db.js";
import { buildPluginBindingSessionKey, normalizeChannel, PLUGIN_BINDING_SESSION_PREFIX, } from "./conversation-binding-session-key.js";
import { getActivePluginRegistry } from "./runtime.js";
const log = createSubsystemLogger("plugins/binding");
const PLUGIN_BINDING_CUSTOM_ID_PREFIX = "pluginbind";
const PLUGIN_BINDING_OWNER = "plugin";
const LEGACY_CODEX_PLUGIN_SESSION_PREFIXES = [
    "openclaw-app-server:thread:",
    "openclaw-codex-app-server:thread:",
];
// Chat approvals get the exec-style 30-minute decision window, with abandoned payloads capped.
const PENDING_PLUGIN_BINDING_REQUEST_TTL_MS = 30 * 60000;
const MAX_PENDING_PLUGIN_BINDING_REQUESTS = 512;
const pendingRequests = resolveGlobalMap(Symbol.for("openclaw.pluginBindingPendingRequests"), (requests) => {
    for (const entry of requests.values()) {
        clearTimeout(entry.timeoutId);
    }
    requests.clear();
});
function takePendingPluginBindingRequest(approvalId, expected) {
    const entry = pendingRequests.get(approvalId);
    if (!entry || (expected && entry !== expected)) {
        return undefined;
    }
    pendingRequests.delete(approvalId);
    clearTimeout(entry.timeoutId);
    return entry.request;
}
function addPendingPluginBindingRequest(request) {
    const expiresAtMs = Date.now() + PENDING_PLUGIN_BINDING_REQUEST_TTL_MS;
    const entry = {
        request,
        expiresAtMs,
        timeoutId: setTimeout(() => {
            takePendingPluginBindingRequest(request.id, entry);
        }, PENDING_PLUGIN_BINDING_REQUEST_TTL_MS),
    };
    entry.timeoutId.unref?.();
    pendingRequests.set(request.id, entry);
    // Oldest-first eviction keeps abandoned approval payloads bounded and fail-closed.
    while (pendingRequests.size > MAX_PENDING_PLUGIN_BINDING_REQUESTS) {
        const oldestId = pendingRequests.keys().next().value;
        if (oldestId === undefined) {
            break;
        }
        takePendingPluginBindingRequest(oldestId);
    }
}
const pluginBindingGlobalStateKey = Symbol.for("openclaw.plugins.binding.global-state");
const pluginBindingGlobalState = resolveGlobalSingleton(pluginBindingGlobalStateKey, () => ({
    fallbackNoticeBindingIds: new Set(),
    approvalsCache: null,
    approvalsLoaded: false,
    approvalsSaveChain: Promise.resolve(),
}), (state) => {
    state.fallbackNoticeBindingIds.clear();
    state.approvalsCache = null;
    state.approvalsLoaded = false;
});
function getPluginBindingGlobalState() {
    return pluginBindingGlobalState;
}
function normalizeConversation(params) {
    return {
        channel: normalizeChannel(params.channel),
        accountId: params.accountId.trim() || "default",
        conversationId: params.conversationId.trim(),
        parentConversationId: normalizeOptionalString(params.parentConversationId),
        threadId: typeof params.threadId === "number"
            ? Math.trunc(params.threadId)
            : normalizeOptionalString(params.threadId?.toString()),
    };
}
function normalizeBindingData(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) {
        return undefined;
    }
    return { ...data };
}
function toConversationRef(params) {
    const normalized = normalizeConversation(params);
    const channelId = normalizeChannelId(normalized.channel);
    const resolvedConversationRef = channelId
        ? getChannelPlugin(channelId)?.conversationBindings?.resolveConversationRef?.({
            accountId: normalized.accountId,
            conversationId: normalized.conversationId,
            parentConversationId: normalized.parentConversationId,
            threadId: normalized.threadId,
        })
        : null;
    if (resolvedConversationRef?.conversationId?.trim()) {
        return {
            channel: normalized.channel,
            accountId: normalized.accountId,
            conversationId: resolvedConversationRef.conversationId.trim(),
            ...(resolvedConversationRef.parentConversationId?.trim()
                ? { parentConversationId: resolvedConversationRef.parentConversationId.trim() }
                : {}),
        };
    }
    return {
        channel: normalized.channel,
        accountId: normalized.accountId,
        conversationId: normalized.conversationId,
        ...(normalized.parentConversationId
            ? { parentConversationId: normalized.parentConversationId }
            : {}),
    };
}
function buildApprovalScopeKey(params) {
    return [
        params.pluginRoot,
        normalizeChannel(params.channel),
        params.accountId.trim() || "default",
    ].join("::");
}
export function buildPluginBindingIdentity(params) {
    return {
        pluginId: params.pluginId,
        pluginName: params.pluginName,
        pluginRoot: params.pluginRoot,
    };
}
function logPluginBindingLifecycleEvent(params) {
    const parts = [
        `plugin binding ${params.event}`,
        `plugin=${params.pluginId}`,
        `root=${params.pluginRoot}`,
        ...(params.decision ? [`decision=${params.decision}`] : []),
        `channel=${params.channel}`,
        `account=${params.accountId}`,
        `conversation=${params.conversationId}`,
    ];
    log.info(parts.join(" "));
}
function isLegacyPluginBindingRecord(params) {
    if (!params.record || isPluginOwnedBindingMetadata(params.record.metadata)) {
        return false;
    }
    const targetSessionKey = params.record.targetSessionKey.trim();
    return (targetSessionKey.startsWith(`${PLUGIN_BINDING_SESSION_PREFIX}:`) ||
        LEGACY_CODEX_PLUGIN_SESSION_PREFIXES.some((prefix) => targetSessionKey.startsWith(prefix)));
}
function buildApprovalInteractiveReply(approvalId) {
    return {
        blocks: [
            {
                type: "buttons",
                buttons: [
                    {
                        label: "Allow once",
                        value: buildPluginBindingApprovalCustomId(approvalId, "allow-once"),
                        style: "success",
                    },
                    {
                        label: "Always allow",
                        value: buildPluginBindingApprovalCustomId(approvalId, "allow-always"),
                        style: "primary",
                    },
                    {
                        label: "Deny",
                        value: buildPluginBindingApprovalCustomId(approvalId, "deny"),
                        style: "danger",
                    },
                ],
            },
        ],
    };
}
function createApprovalRequestId() {
    // Keep approval ids compact so Telegram callback_data stays under its 64-byte limit.
    return crypto.randomBytes(9).toString("base64url");
}
function openApprovalsDatabase() {
    return openOpenClawStateDatabase();
}
function loadApprovalsFromDatabase() {
    try {
        const database = openApprovalsDatabase();
        const approvalsDb = getNodeSqliteKysely(database.db);
        const rows = executeSqliteQuerySync(database.db, approvalsDb
            .selectFrom("plugin_binding_approvals")
            .select(["plugin_root", "plugin_id", "plugin_name", "channel", "account_id", "approved_at"])
            .orderBy("plugin_root", "asc")
            .orderBy("channel", "asc")
            .orderBy("account_id", "asc")).rows;
        return {
            approvals: rows.map((row) => ({
                pluginRoot: row.plugin_root,
                pluginId: row.plugin_id,
                pluginName: row.plugin_name ?? undefined,
                channel: normalizeChannel(row.channel),
                accountId: normalizeOptionalString(row.account_id) ?? "default",
                approvedAt: row.approved_at,
            })),
        };
    }
    catch (error) {
        log.warn(`plugin binding approvals load failed: ${String(error)}`);
        return { approvals: [] };
    }
}
async function persistApprovalEntry(entry) {
    const state = getPluginBindingGlobalState();
    const row = {
        plugin_root: entry.pluginRoot,
        channel: normalizeChannel(entry.channel),
        account_id: entry.accountId.trim() || "default",
        plugin_id: entry.pluginId,
        plugin_name: entry.pluginName ?? null,
        approved_at: entry.approvedAt,
    };
    const writeApprovals = state.approvalsSaveChain
        .catch(() => undefined)
        .then(() => {
        runOpenClawStateWriteTransaction(({ db }) => {
            const approvalsDb = getNodeSqliteKysely(db);
            executeSqliteQuerySync(db, approvalsDb
                .insertInto("plugin_binding_approvals")
                .values(row)
                .onConflict((conflict) => conflict.columns(["plugin_root", "channel", "account_id"]).doUpdateSet({
                plugin_id: (eb) => eb.ref("excluded.plugin_id"),
                plugin_name: (eb) => eb.ref("excluded.plugin_name"),
                approved_at: (eb) => eb.ref("excluded.approved_at"),
            })));
        });
    });
    state.approvalsSaveChain = writeApprovals.catch(() => undefined);
    await writeApprovals;
}
function getApprovals() {
    const state = getPluginBindingGlobalState();
    if (!state.approvalsLoaded || !state.approvalsCache) {
        state.approvalsCache = loadApprovalsFromDatabase();
        state.approvalsLoaded = true;
    }
    return state.approvalsCache;
}
function hasPersistentApproval(params) {
    const key = buildApprovalScopeKey(params);
    return getApprovals().approvals.some((entry) => buildApprovalScopeKey({
        pluginRoot: entry.pluginRoot,
        channel: entry.channel,
        accountId: entry.accountId,
    }) === key);
}
async function addPersistentApproval(entry) {
    // Persist before publishing the grant into the in-memory cache. hasPersistentApproval
    // auto-approves later binds from this cache, so a failed SQLite write must not leave the
    // runtime more permissive than disk: on throw the cache stays untouched and the user is
    // re-prompted, instead of silently auto-approving a grant that never persisted.
    await persistApprovalEntry(entry);
    // Recompute from the current cache after the await so a concurrent allow-always persisted
    // during the write is not dropped by a stale pre-await snapshot.
    const key = buildApprovalScopeKey(entry);
    const approvals = getApprovals().approvals.filter((existing) => buildApprovalScopeKey({
        pluginRoot: existing.pluginRoot,
        channel: existing.channel,
        accountId: existing.accountId,
    }) !== key);
    approvals.push(entry);
    const state = getPluginBindingGlobalState();
    state.approvalsCache = { approvals };
    state.approvalsLoaded = true;
}
function buildBindingMetadata(params) {
    return {
        pluginBindingOwner: PLUGIN_BINDING_OWNER,
        pluginId: params.pluginId,
        pluginName: params.pluginName,
        pluginRoot: params.pluginRoot,
        summary: normalizeOptionalString(params.summary),
        detachHint: normalizeOptionalString(params.detachHint),
        data: normalizeBindingData(params.data),
        bindingAttemptId: normalizeOptionalString(params.bindingAttemptId),
    };
}
function isPluginOwnedBindingMetadata(metadata) {
    if (!metadata || typeof metadata !== "object") {
        return false;
    }
    const record = metadata;
    return (record.pluginBindingOwner === PLUGIN_BINDING_OWNER &&
        typeof record.pluginId === "string" &&
        typeof record.pluginRoot === "string");
}
export function isPluginOwnedSessionBindingRecord(record) {
    return isPluginOwnedBindingMetadata(record?.metadata);
}
export function toPluginConversationBinding(record) {
    if (!record || !isPluginOwnedBindingMetadata(record.metadata)) {
        return null;
    }
    const metadata = record.metadata;
    return {
        bindingId: record.bindingId,
        pluginId: metadata.pluginId,
        pluginName: metadata.pluginName,
        pluginRoot: metadata.pluginRoot,
        channel: record.conversation.channel,
        accountId: record.conversation.accountId,
        conversationId: record.conversation.conversationId,
        parentConversationId: record.conversation.parentConversationId,
        boundAt: record.boundAt,
        summary: metadata.summary,
        detachHint: metadata.detachHint,
        data: metadata.data,
    };
}
function withConversationBindingContext(binding, conversation) {
    return {
        ...binding,
        parentConversationId: conversation.parentConversationId,
        threadId: conversation.threadId,
    };
}
function resolvePluginConversationBindingState(params) {
    const ref = toConversationRef(params.conversation);
    const record = resolveConversationBindingRecord(ref);
    const binding = toPluginConversationBinding(record);
    return {
        ref,
        record,
        binding,
        isLegacyForeignBinding: isLegacyPluginBindingRecord({ record }),
    };
}
function resolveOwnedPluginConversationBinding(params) {
    const state = resolvePluginConversationBindingState({
        conversation: params.conversation,
    });
    if (!state.binding || state.binding.pluginRoot !== params.pluginRoot) {
        return null;
    }
    return withConversationBindingContext(state.binding, params.conversation);
}
function bindConversationFromIdentity(params) {
    return bindConversationNow({
        identity: buildPluginBindingIdentity(params.identity),
        conversation: params.conversation,
        summary: params.summary,
        detachHint: params.detachHint,
        data: params.data,
    });
}
function bindConversationFromRequest(request) {
    return bindConversationFromIdentity({
        identity: buildPluginBindingIdentity(request),
        conversation: request.conversation,
        summary: request.summary,
        detachHint: request.detachHint,
        data: request.data,
    });
}
function buildApprovalEntryFromRequest(request, approvedAt = Date.now()) {
    return {
        pluginRoot: request.pluginRoot,
        pluginId: request.pluginId,
        pluginName: request.pluginName,
        channel: request.conversation.channel,
        accountId: request.conversation.accountId,
        approvedAt,
    };
}
export async function bindConversationNow(params) {
    const ref = toConversationRef(params.conversation);
    const targetSessionKey = normalizeOptionalString(params.targetSessionKey) ??
        buildPluginBindingSessionKey({
            pluginId: params.identity.pluginId,
            channel: ref.channel,
            accountId: ref.accountId,
            conversationId: ref.conversationId,
        });
    const record = await createConversationBindingRecord({
        targetSessionKey,
        targetKind: "session",
        conversation: ref,
        placement: "current",
        metadata: buildBindingMetadata({
            pluginId: params.identity.pluginId,
            pluginName: params.identity.pluginName,
            pluginRoot: params.identity.pluginRoot,
            summary: params.summary,
            detachHint: params.detachHint,
            data: params.data,
            bindingAttemptId: params.bindingAttemptId,
        }),
    });
    const binding = toPluginConversationBinding(record);
    if (!binding) {
        throw new Error("plugin binding was created without plugin metadata");
    }
    return withConversationBindingContext(binding, params.conversation);
}
function buildApprovalMessage(request) {
    const lines = [
        `Plugin bind approval required`,
        `Plugin: ${request.pluginName ?? request.pluginId}`,
        `Channel: ${request.conversation.channel}`,
        `Account: ${request.conversation.accountId}`,
    ];
    if (request.summary?.trim()) {
        lines.push(`Request: ${request.summary.trim()}`);
    }
    else {
        lines.push("Request: Bind this conversation so future plain messages route to the plugin.");
    }
    lines.push("Choose whether to allow this plugin to bind the current conversation.");
    return lines.join("\n");
}
function resolvePluginBindingDisplayName(binding) {
    return normalizeOptionalString(binding.pluginName) || binding.pluginId;
}
function buildDetachHintSuffix(detachHint) {
    const trimmed = detachHint?.trim();
    return trimmed ? ` To detach this conversation, use ${trimmed}.` : "";
}
export function buildPluginBindingUnavailableText(binding) {
    return `The bound plugin ${resolvePluginBindingDisplayName(binding)} is not currently loaded. Routing this message to OpenClaw instead. If this started after an update, run "openclaw doctor --fix"; otherwise reinstall or enable the plugin.${buildDetachHintSuffix(binding.detachHint)}`;
}
export function buildPluginBindingDeclinedText(binding) {
    return `The bound plugin ${resolvePluginBindingDisplayName(binding)} did not handle this message. This conversation is still bound to that plugin.${buildDetachHintSuffix(binding.detachHint)}`;
}
export function buildPluginBindingErrorText(binding) {
    return `The bound plugin ${resolvePluginBindingDisplayName(binding)} hit an error handling this message. This conversation is still bound to that plugin.${buildDetachHintSuffix(binding.detachHint)}`;
}
export function hasShownPluginBindingFallbackNotice(bindingId) {
    const normalized = bindingId.trim();
    if (!normalized) {
        return false;
    }
    return getPluginBindingGlobalState().fallbackNoticeBindingIds.has(normalized);
}
export function markPluginBindingFallbackNoticeShown(bindingId) {
    const normalized = bindingId.trim();
    if (!normalized) {
        return;
    }
    getPluginBindingGlobalState().fallbackNoticeBindingIds.add(normalized);
}
function buildPendingReply(request) {
    return {
        text: buildApprovalMessage(request),
        interactive: buildApprovalInteractiveReply(request.id),
    };
}
function encodeCustomIdValue(value) {
    return encodeURIComponent(value);
}
function decodeCustomIdValue(value) {
    try {
        return decodeURIComponent(value);
    }
    catch {
        return value;
    }
}
export function buildPluginBindingApprovalCustomId(approvalId, decision) {
    const decisionCode = decision === "allow-once" ? "o" : decision === "allow-always" ? "a" : "d";
    return `${PLUGIN_BINDING_CUSTOM_ID_PREFIX}:${encodeCustomIdValue(approvalId)}:${decisionCode}`;
}
export function parsePluginBindingApprovalCustomId(value) {
    const trimmed = value.trim();
    if (!trimmed.startsWith(`${PLUGIN_BINDING_CUSTOM_ID_PREFIX}:`)) {
        return null;
    }
    const body = trimmed.slice(`${PLUGIN_BINDING_CUSTOM_ID_PREFIX}:`.length);
    const separator = body.lastIndexOf(":");
    if (separator <= 0 || separator === body.length - 1) {
        return null;
    }
    const rawId = body.slice(0, separator).trim();
    const rawDecisionCode = body.slice(separator + 1).trim();
    if (!rawId) {
        return null;
    }
    const rawDecision = rawDecisionCode === "o"
        ? "allow-once"
        : rawDecisionCode === "a"
            ? "allow-always"
            : rawDecisionCode === "d"
                ? "deny"
                : null;
    if (!rawDecision) {
        return null;
    }
    return {
        approvalId: decodeCustomIdValue(rawId),
        decision: rawDecision,
    };
}
export async function requestPluginConversationBinding(params) {
    const conversation = normalizeConversation(params.conversation);
    const state = resolvePluginConversationBindingState({
        conversation,
    });
    if (state.record && !state.binding) {
        if (state.isLegacyForeignBinding) {
            logPluginBindingLifecycleEvent({
                event: "migrating legacy record",
                pluginId: params.pluginId,
                pluginRoot: params.pluginRoot,
                channel: state.ref.channel,
                accountId: state.ref.accountId,
                conversationId: state.ref.conversationId,
            });
        }
        else {
            return {
                status: "error",
                message: "This conversation is already bound by core routing and cannot be claimed by a plugin.",
            };
        }
    }
    if (state.binding && state.binding.pluginRoot !== params.pluginRoot) {
        return {
            status: "error",
            message: `This conversation is already bound by plugin "${state.binding.pluginName ?? state.binding.pluginId}".`,
        };
    }
    if (state.binding && state.binding.pluginRoot === params.pluginRoot) {
        const rebound = await bindConversationFromIdentity({
            identity: buildPluginBindingIdentity(params),
            conversation,
            summary: params.binding?.summary,
            detachHint: params.binding?.detachHint,
            data: params.binding?.data,
        });
        logPluginBindingLifecycleEvent({
            event: "auto-refresh",
            pluginId: params.pluginId,
            pluginRoot: params.pluginRoot,
            channel: state.ref.channel,
            accountId: state.ref.accountId,
            conversationId: state.ref.conversationId,
        });
        return { status: "bound", binding: rebound };
    }
    if (hasPersistentApproval({
        pluginRoot: params.pluginRoot,
        channel: state.ref.channel,
        accountId: state.ref.accountId,
    })) {
        const bound = await bindConversationFromIdentity({
            identity: buildPluginBindingIdentity(params),
            conversation,
            summary: params.binding?.summary,
            detachHint: params.binding?.detachHint,
            data: params.binding?.data,
        });
        logPluginBindingLifecycleEvent({
            event: "auto-approved",
            pluginId: params.pluginId,
            pluginRoot: params.pluginRoot,
            channel: state.ref.channel,
            accountId: state.ref.accountId,
            conversationId: state.ref.conversationId,
        });
        return { status: "bound", binding: bound };
    }
    const request = {
        id: createApprovalRequestId(),
        pluginId: params.pluginId,
        pluginName: params.pluginName,
        pluginRoot: params.pluginRoot,
        conversation,
        requestedBySenderId: normalizeOptionalString(params.requestedBySenderId),
        summary: normalizeOptionalString(params.binding?.summary),
        detachHint: normalizeOptionalString(params.binding?.detachHint),
        data: normalizeBindingData(params.binding?.data),
    };
    addPendingPluginBindingRequest(request);
    logPluginBindingLifecycleEvent({
        event: "requested",
        pluginId: params.pluginId,
        pluginRoot: params.pluginRoot,
        channel: state.ref.channel,
        accountId: state.ref.accountId,
        conversationId: state.ref.conversationId,
    });
    return {
        status: "pending",
        approvalId: request.id,
        reply: buildPendingReply(request),
    };
}
export async function getCurrentPluginConversationBinding(params) {
    return resolveOwnedPluginConversationBinding(params);
}
export async function detachPluginConversationBinding(params) {
    const binding = resolveOwnedPluginConversationBinding(params);
    if (!binding) {
        return { removed: false };
    }
    await unbindConversationBindingRecord({
        bindingId: binding.bindingId,
        reason: "plugin-detach",
    });
    logPluginBindingLifecycleEvent({
        event: "detached",
        pluginId: binding.pluginId,
        pluginRoot: binding.pluginRoot,
        channel: binding.channel,
        accountId: binding.accountId,
        conversationId: binding.conversationId,
    });
    return { removed: true };
}
export async function resolvePluginConversationBindingApproval(params) {
    const entry = pendingRequests.get(params.approvalId);
    if (!entry || Date.now() >= entry.expiresAtMs) {
        if (entry) {
            takePendingPluginBindingRequest(params.approvalId, entry);
        }
        return { status: "expired" };
    }
    const request = entry.request;
    if (request.requestedBySenderId &&
        params.senderId?.trim() &&
        request.requestedBySenderId !== params.senderId.trim()) {
        return { status: "expired" };
    }
    takePendingPluginBindingRequest(params.approvalId, entry);
    if (params.decision === "deny") {
        dispatchPluginConversationBindingResolved({
            status: "denied",
            decision: "deny",
            request,
        });
        logPluginBindingLifecycleEvent({
            event: "denied",
            pluginId: request.pluginId,
            pluginRoot: request.pluginRoot,
            channel: request.conversation.channel,
            accountId: request.conversation.accountId,
            conversationId: request.conversation.conversationId,
        });
        return { status: "denied", request };
    }
    if (params.decision === "allow-always") {
        await addPersistentApproval(buildApprovalEntryFromRequest(request));
    }
    const binding = await bindConversationFromRequest(request);
    logPluginBindingLifecycleEvent({
        event: "approved",
        pluginId: request.pluginId,
        pluginRoot: request.pluginRoot,
        decision: params.decision,
        channel: request.conversation.channel,
        accountId: request.conversation.accountId,
        conversationId: request.conversation.conversationId,
    });
    dispatchPluginConversationBindingResolved({
        status: "approved",
        binding,
        decision: params.decision,
        request,
    });
    return {
        status: "approved",
        binding,
        request,
        decision: params.decision,
    };
}
function dispatchPluginConversationBindingResolved(params) {
    // Keep platform interaction acks fast even if the plugin does slow post-bind work.
    queueMicrotask(() => {
        void notifyPluginConversationBindingResolved(params).catch((error) => {
            log.warn(`plugin binding resolved dispatch failed: ${String(error)}`);
        });
    });
}
async function notifyPluginConversationBindingResolved(params) {
    const registrations = getActivePluginRegistry()?.conversationBindingResolvedHandlers ?? [];
    for (const registration of registrations) {
        if (registration.pluginId !== params.request.pluginId) {
            continue;
        }
        const registeredRoot = registration.pluginRoot?.trim();
        if (registeredRoot && registeredRoot !== params.request.pluginRoot) {
            continue;
        }
        try {
            const event = {
                status: params.status,
                binding: params.binding,
                decision: params.decision,
                request: {
                    summary: params.request.summary,
                    detachHint: params.request.detachHint,
                    data: params.request.data,
                    requestedBySenderId: params.request.requestedBySenderId,
                    conversation: params.request.conversation,
                },
            };
            await registration.handler(event);
        }
        catch (error) {
            log.warn(`plugin binding resolved callback failed plugin=${registration.pluginId} root=${registration.pluginRoot ?? "<none>"}: ${formatErrorMessage(error)}`);
        }
    }
}
export function buildPluginBindingResolvedText(params) {
    if (params.status === "expired") {
        return "That plugin bind approval expired. Retry the bind command.";
    }
    if (params.status === "denied") {
        return `Denied plugin bind request for ${params.request.pluginName ?? params.request.pluginId}.`;
    }
    const summarySuffix = params.request.summary?.trim() ? ` ${params.request.summary.trim()}` : "";
    if (params.decision === "allow-always") {
        return `Allowed ${params.request.pluginName ?? params.request.pluginId} to bind this conversation.${summarySuffix}`;
    }
    return `Allowed ${params.request.pluginName ?? params.request.pluginId} to bind this conversation once.${summarySuffix}`;
}
/* oxlint-disable max-lines -- TODO: split this grandfathered oversized file. */
