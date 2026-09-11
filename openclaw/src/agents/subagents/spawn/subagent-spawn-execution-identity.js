import { createHash } from "node:crypto";
import { withAgentRuntimeExecutionLineage } from "../../../gateway/agent-runtime-execution-lineage.js";
const subagentGatewayExecutionIdentities = new WeakMap();
function spawnInputRef(kind, value) {
    return `${kind}:${createHash("sha256").update(JSON.stringify(value)).digest("base64url")}`;
}
export function buildSubagentExecutionSessionSpawnContext(params) {
    if (!params.enabled) {
        return undefined;
    }
    const allow = params.inheritedToolAllowlist ?? [];
    const deny = params.inheritedToolDenylist ?? [];
    return withAgentRuntimeExecutionLineage({
        inheritedToolPolicy: { version: 1, allow, deny },
    }, {
        relation: "sessions_spawn",
        requesterRef: params.requesterRef,
        controllerRef: params.controllerRef,
        depth: params.depth,
        applicableGrantRefs: ["tool:sessions_spawn"],
        localPolicyRefs: [
            spawnInputRef("spawn-depth-policy", [params.depth, params.maxDepth]),
            spawnInputRef("sandbox-policy", [params.backend, params.sandbox]),
            spawnInputRef("inherited-tool-policy", {
                allow: allow.toSorted(),
                deny: deny.toSorted(),
            }),
        ],
        runtimeAssuranceRefs: [`spawn-runtime:${params.backend}`],
        targetPolicyRefs: [
            spawnInputRef("target-policy", [params.parentAgentId, params.targetAgentId]),
        ],
        externalNativeActions: params.backend === "acp" ? "unsupported" : "observable",
    });
}
export function withSubagentGatewayExecutionIdentity(params, facts) {
    const carried = { ...params };
    subagentGatewayExecutionIdentities.set(carried, facts);
    return carried;
}
export function readSubagentGatewayExecutionIdentity(params) {
    return subagentGatewayExecutionIdentities.get(params);
}
