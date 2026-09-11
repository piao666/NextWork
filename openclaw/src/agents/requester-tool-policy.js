import { normalizeInputProvenance } from "../sessions/input-provenance.js";
import { resolveGroupToolPolicy, resolveInheritedToolPolicyForSession, resolveSubagentToolPolicyForSession, } from "./agent-tools.policy.js";
import { resolveSenderToolPolicy } from "./sender-tool-policy.js";
import { isTrustedSubagentCompletionHandoffForRun, } from "./subagents/announce/subagent-announce-handoff.js";
import { resolveRequesterStoreKey } from "./subagents/announce/subagent-requester-store-key.js";
import { isSubagentEnvelopeSession, resolvePersistedSubagentToolPolicyEnvelope, resolveSubagentCapabilityStore, } from "./subagents/spawn/subagent-capabilities.js";
const MAX_DELEGATION_LINEAGE_DEPTH = 32;
function policyFromEnvelope(envelope) {
    if (!envelope) {
        return undefined;
    }
    return envelope.inheritedToolAllow.length > 0 || envelope.inheritedToolDeny.length > 0
        ? {
            ...(envelope.inheritedToolAllow.length > 0 ? { allow: envelope.inheritedToolAllow } : {}),
            ...(envelope.inheritedToolDeny.length > 0 ? { deny: envelope.inheritedToolDeny } : {}),
        }
        : undefined;
}
function resolveDelegatedPolicy(params, subagentStore) {
    const provenance = normalizeInputProvenance(params.inputProvenance);
    const hasExternalRequester = provenance?.kind === "external_user" ||
        Boolean(params.senderId || params.senderName || params.senderUsername || params.senderE164);
    const isTrustedCompletionHandoff = isTrustedSubagentCompletionHandoffForRun({
        handoff: params.trustedInternalHandoff,
        inputProvenance: provenance,
        sessionKey: params.sessionKey,
        sessionId: params.sessionId,
        provider: params.modelProvider,
        model: params.modelId,
    });
    if (isTrustedCompletionHandoff) {
        if (!provenance?.sourceSessionKey || !params.sessionKey) {
            return { delegated: false };
        }
        if (!params.config) {
            throw new Error("Trusted internal handoff policy resolution requires configuration.");
        }
        const targetSessionKey = resolveRequesterStoreKey(params.config, params.sessionKey);
        let currentSessionKey = resolveRequesterStoreKey(params.config, provenance.sourceSessionKey);
        const visited = new Set();
        for (let depth = 0; depth < MAX_DELEGATION_LINEAGE_DEPTH; depth += 1) {
            if (visited.has(currentSessionKey)) {
                return { delegated: false };
            }
            visited.add(currentSessionKey);
            // The signed handoff authorizes the one store lookup needed for dashboard
            // children; the persisted envelope still has to prove lineage and depth.
            const completionStore = resolveSubagentCapabilityStore(currentSessionKey, {
                cfg: params.config,
            });
            const envelope = resolvePersistedSubagentToolPolicyEnvelope(currentSessionKey, {
                cfg: params.config,
                store: completionStore,
            });
            if (!envelope) {
                return { delegated: false };
            }
            const parentSessionKey = resolveRequesterStoreKey(params.config, envelope.spawnedBy);
            const completionOwnerSessionKey = envelope.completionOwnerSessionKey
                ? resolveRequesterStoreKey(params.config, envelope.completionOwnerSessionKey)
                : undefined;
            if ((completionOwnerSessionKey ?? parentSessionKey) === targetSessionKey) {
                return {
                    delegated: true,
                    source: "completion-handoff",
                    policy: policyFromEnvelope(envelope),
                };
            }
            currentSessionKey = parentSessionKey;
        }
        return { delegated: false };
    }
    if (!hasExternalRequester) {
        const ownEnvelope = resolvePersistedSubagentToolPolicyEnvelope(params.subagentSessionKey, {
            cfg: params.config,
            store: subagentStore,
        });
        if (ownEnvelope) {
            // Senderless child and trusted-operator resumes keep the spawn-time requester snapshot.
            // Later toolsBySender edits are non-retroactive; current non-sender restrictions layer later.
            return {
                delegated: true,
                source: "persisted-child",
                policy: policyFromEnvelope(ownEnvelope),
            };
        }
    }
    return { delegated: false };
}
/** Confirms that an exact consumed completion capability also owns persisted requester lineage. */
export function hasVerifiedRequesterCompletionHandoff(params) {
    const delegatedPolicy = resolveDelegatedPolicy(params, undefined);
    return delegatedPolicy.delegated && delegatedPolicy.source === "completion-handoff";
}
/** Resolve sender/group policy or a verified inherited projection, never both. */
export function resolveRequesterToolPolicies(params) {
    const subagentSessionKey = params.subagentSessionKey ?? params.sessionKey;
    const subagentStore = resolveSubagentCapabilityStore(subagentSessionKey, {
        cfg: params.config,
    });
    const delegatedPolicy = resolveDelegatedPolicy({ ...params, subagentSessionKey }, subagentStore);
    const subagentPolicy = subagentSessionKey &&
        isSubagentEnvelopeSession(subagentSessionKey, {
            cfg: params.config,
            store: subagentStore,
        })
        ? resolveSubagentToolPolicyForSession(params.config, subagentSessionKey, {
            store: subagentStore,
        })
        : undefined;
    if (delegatedPolicy.delegated) {
        // The persisted projection already includes both global and group sender policy.
        // Re-resolving either without external identity would incorrectly select its wildcard.
        return {
            delegated: true,
            requesterPolicySource: delegatedPolicy.source,
            subagentPolicy,
            inheritedToolPolicy: delegatedPolicy.policy,
            subagentStore,
        };
    }
    const senderPolicyMode = params.senderPolicyMode ?? "always";
    const shouldResolveSenderPolicy = senderPolicyMode === "always" ||
        (senderPolicyMode === "when-sender-id" && Boolean(params.senderId));
    return {
        delegated: false,
        requesterPolicySource: "current-request",
        groupPolicy: params.conversationPolicy ??
            resolveGroupToolPolicy({
                config: params.config,
                sessionKey: params.groupPolicySessionKey ?? params.sessionKey,
                spawnedBy: params.spawnedBy,
                messageProvider: params.messageProvider ?? undefined,
                groupId: params.groupId,
                groupChannel: params.groupChannel,
                groupSpace: params.groupSpace,
                accountId: params.accountId,
                requireConfiguredAccount: params.requireConfiguredGroupAccount,
                senderId: params.senderId,
                senderName: params.senderName,
                senderUsername: params.senderUsername,
                senderE164: params.senderE164,
                senderPolicyMode: senderPolicyMode === "never" ? "never" : "always",
            }),
        senderPolicy: shouldResolveSenderPolicy
            ? resolveSenderToolPolicy({
                config: params.config,
                agentId: params.agentId,
                sessionKey: params.sessionKey,
                messageProvider: params.messageProvider,
                senderId: params.senderId,
                senderName: params.senderName,
                senderUsername: params.senderUsername,
                senderE164: params.senderE164,
            })
            : undefined,
        subagentPolicy,
        inheritedToolPolicy: resolveInheritedToolPolicyForSession(params.config, subagentSessionKey, {
            store: subagentStore,
        }),
        subagentStore,
    };
}
