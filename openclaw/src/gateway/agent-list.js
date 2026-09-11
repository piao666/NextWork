// Gateway agent list projection.
// Combines configured agents and existing on-disk agent state for lightweight UI use.
import fs from "node:fs";
import path from "node:path";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { listAgentEntries, tryResolveDefaultAgentId } from "../agents/agent-scope.js";
import { tryResolveLegacyCompatibilityAgentId } from "../config/legacy.default-agent-owner.js";
import { resolveStateDir } from "../config/paths.js";
import { normalizeAgentId, normalizeMainKey } from "../routing/session-key.js";
import { SYSTEM_AGENT_ROSTER_ENTRIES } from "../system-agent/agent-id.js";
const OWNER_ROSTER_ENTRIES = SYSTEM_AGENT_ROSTER_ENTRIES;
function listExistingAgentIdsFromDisk() {
    const agentsDir = path.join(resolveStateDir(), "agents");
    try {
        return fs
            .readdirSync(agentsDir, { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => normalizeAgentId(entry.name))
            .filter(Boolean);
    }
    catch {
        return [];
    }
}
export function resolveGatewayAgentSelectionState(cfg) {
    const configuredIds = listAgentEntries(cfg).map((entry) => normalizeAgentId(entry.id));
    const soleAgentId = tryResolveDefaultAgentId(cfg);
    if (soleAgentId) {
        return {
            defaultId: normalizeAgentId(soleAgentId),
            ownership: "sole",
            selectionRequired: false,
        };
    }
    const legacyAgentId = tryResolveLegacyCompatibilityAgentId(cfg);
    const legacyCompatibleId = legacyAgentId ?? configuredIds[0];
    if (!legacyCompatibleId) {
        throw new Error("Cannot project gateway agent ownership without a configured agent.");
    }
    const defaultId = normalizeAgentId(legacyCompatibleId);
    return {
        defaultId,
        ownership: legacyAgentId ? "legacy" : "explicit",
        selectionRequired: !legacyAgentId,
    };
}
/** Lists gateway-visible agents with canonical membership, ordering, and semantic kind. */
export function listGatewayAgentsBasic(cfg) {
    const ownerEntries = new Map(OWNER_ROSTER_ENTRIES.map((entry) => [normalizeAgentId(entry.id), entry]));
    const selection = resolveGatewayAgentSelectionState(cfg);
    const defaultId = selection.defaultId;
    const mainKey = normalizeMainKey(cfg.session?.mainKey);
    const scope = cfg.session?.scope ?? "per-sender";
    const configuredById = new Map();
    const explicitIds = new Set();
    const diskIds = new Set();
    const agentIds = new Set();
    agentIds.add(normalizeAgentId(defaultId));
    for (const entry of listAgentEntries(cfg)) {
        if (!entry?.id) {
            continue;
        }
        const id = normalizeAgentId(entry.id);
        const configuredName = normalizeOptionalString(entry.name);
        const identityName = normalizeOptionalString(entry.identity?.name);
        configuredById.set(id, { name: configuredName ?? identityName });
        explicitIds.add(id);
        agentIds.add(id);
    }
    for (const id of listExistingAgentIdsFromDisk()) {
        diskIds.add(id);
        agentIds.add(id);
    }
    const allowedIds = explicitIds.size > 0 ? new Set(explicitIds) : null;
    const visibleIds = [...agentIds].filter((id) => !allowedIds ||
        allowedIds.has(id) ||
        // System agents are a separate negotiated surface, not authored roster members.
        (diskIds.has(id) && ownerEntries.has(id)));
    visibleIds.sort((a, b) => a.localeCompare(b));
    const orderedIds = defaultId && visibleIds.includes(defaultId)
        ? [defaultId, ...visibleIds.filter((id) => id !== defaultId)]
        : visibleIds;
    if (mainKey && !orderedIds.includes(mainKey) && (!allowedIds || allowedIds.has(mainKey))) {
        orderedIds.push(mainKey);
    }
    const agents = orderedIds.map((id) => ({
        id,
        kind: !explicitIds.has(id) && diskIds.has(id) ? (ownerEntries.get(id)?.kind ?? "agent") : "agent",
        name: configuredById.get(id)?.name,
    }));
    return { ...selection, mainKey, scope, agents };
}
