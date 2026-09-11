import { createHash } from "node:crypto";
import { listAgentIds, resolveSessionAgentIds } from "../agents/agent-scope.js";
export function normalizeUserText(text) {
    return text.trim().replace(/\s+/g, " ");
}
export function isExternalUserText(probe, text) {
    const normalized = text === undefined ? "" : normalizeUserText(text);
    return !probe.ownRecentUserTexts.includes(normalized);
}
export function listSessionCatalogEntries(params) {
    const requiresExplicitOwner = params.config.agents?.ownership === "explicit";
    const requestedAgentId = params.agentId || requiresExplicitOwner
        ? resolveSessionAgentIds({
            config: params.config,
            agentId: params.agentId,
        }).sessionAgentId
        : undefined;
    const requestEntries = params.sessionEntries?.entriesForCatalog?.();
    if (requestEntries) {
        // Keep the shipped SDK helper as the compatibility entry point while the
        // Gateway snapshot owns the one request-wide flatten.
        return requiresExplicitOwner && requestedAgentId
            ? requestEntries.filter((entry) => entry.agentId === requestedAgentId)
            : requestEntries;
    }
    const defaultAgentId = requestedAgentId ?? resolveSessionAgentIds({ config: params.config }).defaultAgentId;
    const agentIds = requiresExplicitOwner
        ? [defaultAgentId]
        : [
            defaultAgentId,
            ...listAgentIds(params.config).filter((agentId) => agentId !== defaultAgentId),
        ];
    return agentIds.flatMap((agentId) => {
        const entries = params.sessionEntries
            ? params.sessionEntries.entriesForAgent(agentId)
            : params.runtime.agent.session.listSessionEntries({ agentId, readOnly: true });
        return entries.map((entry) => Object.assign({}, entry, { agentId }));
    });
}
export function sessionCatalogAdoptedSourceKey(hostId, threadId) {
    return `${hostId}\0${threadId}`;
}
export function sessionCatalogAdoptedSessionKey(prefix, source) {
    return `${prefix}${createHash("sha256").update(source).digest("hex")}`;
}
export function listAdoptedSessionCatalogSessions(params) {
    const adopted = new Map();
    for (const { sessionKey, entry } of listSessionCatalogEntries(params)) {
        const source = params.sourceFromEntry(entry);
        if (source && entry.pluginOwnerId === params.pluginId && entry.initializationPending !== true) {
            adopted.set(sessionCatalogAdoptedSourceKey(source.hostId, source.threadId), sessionKey);
        }
    }
    return adopted;
}
// `complete` is intentionally required, not optional-with-fallback: adoption and its
// upstream baseline must share one single-flight operation, or concurrent continues
// race to baseline the same thread. This helper shipped in no release tag yet
// (added #113718), so no external plugin can depend on the older 3-field shape.
export function createSessionCatalogAdoptionCoordinator() {
    const operations = new Map();
    return async (params) => {
        const pending = operations.get(params.sourceKey);
        if (pending) {
            return await pending;
        }
        const operation = (async () => {
            const existing = await params.findExisting();
            if (existing) {
                // The gateway's same-source link upsert preserves its active marker. Re-running
                // completion only supplies a new baseline after that link was removed.
                return await params.complete({ sessionKey: existing });
            }
            const continued = await params.create().catch(async (error) => {
                const raced = await params.findExisting();
                if (raced) {
                    return { sessionKey: raced };
                }
                throw error;
            });
            return await params.complete(continued);
        })();
        operations.set(params.sourceKey, operation);
        try {
            return await operation;
        }
        finally {
            if (operations.get(params.sourceKey) === operation) {
                operations.delete(params.sourceKey);
            }
        }
    };
}
