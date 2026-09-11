import { randomUUID } from "node:crypto";
import { validateAgentRunDelegatedAuthority, } from "../infra/agent-run-registry.js";
import { resolveGlobalMap } from "../shared/global-singleton.js";
const AGENT_RUNTIME_EXECUTION_LINEAGE = Symbol("agentRuntimeExecutionLineage");
const AGENT_RUNTIME_EXECUTION_LINEAGE_REDEMPTION = Symbol("agentRuntimeExecutionLineageRedemption");
const EXECUTION_LINEAGE_HANDOFF_TTL_MS = 60000;
const MAX_EXECUTION_LINEAGE_HANDOFFS = 256;
function hasAgentRuntimeExecutionLineageRedemption(identity) {
    return AGENT_RUNTIME_EXECUTION_LINEAGE_REDEMPTION in identity;
}
const executionLineageHandoffs = resolveGlobalMap(Symbol.for("openclaw.agentRuntimeExecutionLineageHandoffs"), (handoffs) => handoffs.clear());
function sameOperationalRunInstance(left, right) {
    return left.instanceId === right.instanceId && left.runId === right.runId;
}
function pruneExecutionLineageHandoffs(nowMs) {
    for (const [id, handoff] of executionLineageHandoffs) {
        if (handoff.expiresAtMs <= nowMs ||
            !validateAgentRunDelegatedAuthority(handoff.delegatedAuthority)) {
            executionLineageHandoffs.delete(id);
        }
    }
    // A lost local connection must not leave an unbounded process-lifetime registry.
    // Oldest insertion wins because Map preserves insertion order.
    while (executionLineageHandoffs.size >= MAX_EXECUTION_LINEAGE_HANDOFFS) {
        const oldest = executionLineageHandoffs.keys().next().value;
        if (typeof oldest !== "string") {
            break;
        }
        executionLineageHandoffs.delete(oldest);
    }
}
/** Add process-local lineage without expanding or serializing the spawn context. */
export function withAgentRuntimeExecutionLineage(context, lineage) {
    return { ...context, [AGENT_RUNTIME_EXECUTION_LINEAGE]: lineage };
}
export function readAgentRuntimeExecutionLineage(context) {
    return context?.[AGENT_RUNTIME_EXECUTION_LINEAGE];
}
/** Register a local one-shot handoff; its opaque id is correlation, never authority. */
export function createAgentRuntimeExecutionLineageHandoff(params) {
    const lineage = readAgentRuntimeExecutionLineage(params.sessionSpawnContext);
    if (!lineage || !validateAgentRunDelegatedAuthority(params.delegatedAuthority)) {
        return undefined;
    }
    if (!sameOperationalRunInstance(params.operationalRunInstance, params.delegatedAuthority.operationalRunInstance) ||
        (params.executionIdentity !== undefined &&
            params.executionIdentity.runId !== params.operationalRunInstance.runId)) {
        throw new Error("execution lineage handoff disagrees with its parent admission");
    }
    const nowMs = Date.now();
    pruneExecutionLineageHandoffs(nowMs);
    const id = randomUUID();
    executionLineageHandoffs.set(id, Object.freeze({
        agentId: params.agentId,
        sessionKey: params.sessionKey,
        operationalRunInstance: params.operationalRunInstance,
        delegatedAuthority: params.delegatedAuthority,
        ...(params.executionIdentity ? { executionIdentity: params.executionIdentity } : {}),
        sessionSpawnContext: params.sessionSpawnContext,
        expiresAtMs: nowMs + EXECUTION_LINEAGE_HANDOFF_TTL_MS,
    }));
    return Object.freeze({
        id,
        revoke: () => {
            executionLineageHandoffs.delete(id);
        },
    });
}
/** Redeem the host-owned handoff while binding it to the exact signed parent owner. */
export function redeemAgentRuntimeExecutionLineageHandoff(params) {
    const handoff = executionLineageHandoffs.get(params.id);
    executionLineageHandoffs.delete(params.id);
    if (!handoff ||
        handoff.expiresAtMs <= Date.now() ||
        handoff.agentId !== params.agentId ||
        handoff.sessionKey !== params.sessionKey ||
        !sameOperationalRunInstance(handoff.operationalRunInstance, params.operationalRunInstance) ||
        handoff.delegatedAuthority.claimId !== params.delegatedAuthority.claimId ||
        handoff.delegatedAuthority.lifecycleGeneration !==
            params.delegatedAuthority.lifecycleGeneration ||
        !validateAgentRunDelegatedAuthority(handoff.delegatedAuthority)) {
        return undefined;
    }
    let consumed = false;
    return Object.freeze({
        ...(handoff.executionIdentity ? { executionIdentity: handoff.executionIdentity } : {}),
        sessionSpawnContext: handoff.sessionSpawnContext,
        redemption: Object.freeze({
            consume: () => {
                if (consumed || !validateAgentRunDelegatedAuthority(handoff.delegatedAuthority)) {
                    return false;
                }
                consumed = true;
                return true;
            },
        }),
    });
}
export function withAgentRuntimeExecutionLineageRedemption(identity, redemption) {
    return { ...identity, [AGENT_RUNTIME_EXECUTION_LINEAGE_REDEMPTION]: redemption };
}
/** Direct in-process lineage needs no redemption; handed-off lineage is one-shot. */
export function consumeAgentRuntimeExecutionLineage(identity) {
    return hasAgentRuntimeExecutionLineageRedemption(identity)
        ? identity[AGENT_RUNTIME_EXECUTION_LINEAGE_REDEMPTION].consume()
        : true;
}
