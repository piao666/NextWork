import { ErrorCodes, errorShape, } from "../../packages/gateway-protocol/src/index.js";
import { createSubsystemLogger } from "../logging/subsystem.js";
import { getUserProfileRole } from "../state/user-profiles.js";
import { gatewayClientSessionCreator } from "./server-methods/gateway-client-identity.js";
import { resolveOperatorSessionCreation, } from "./server-methods/session-creation-provenance.js";
const operatorRoleLog = createSubsystemLogger("gateway/operator-roles");
const MAX_OPERATOR_ROLE_ASSIGNMENTS = 1024;
const operatorRoleAssignments = new Map();
const reportedUnknownAssignments = new Set();
const deniedOperatorRole = {
    sessions: { others: "none" },
    agents: [],
    scopes: [],
};
function readOperatorRoleAssignment(profileId) {
    if (operatorRoleAssignments.has(profileId)) {
        return operatorRoleAssignments.get(profileId) ?? null;
    }
    const assignment = getUserProfileRole(profileId);
    if (operatorRoleAssignments.size >= MAX_OPERATOR_ROLE_ASSIGNMENTS) {
        const oldestProfileId = operatorRoleAssignments.keys().next().value;
        if (oldestProfileId !== undefined) {
            operatorRoleAssignments.delete(oldestProfileId);
            for (const reported of reportedUnknownAssignments) {
                if (reported.startsWith(`${oldestProfileId}:`)) {
                    reportedUnknownAssignments.delete(reported);
                }
            }
        }
    }
    operatorRoleAssignments.set(profileId, assignment);
    return assignment;
}
/** Drops a changed assignment so subsequent authorization reads the durable owner. */
export function invalidateOperatorRolePolicy(profileId) {
    operatorRoleAssignments.delete(profileId);
    for (const reported of reportedUnknownAssignments) {
        if (reported.startsWith(`${profileId}:`)) {
            reportedUnknownAssignments.delete(reported);
        }
    }
}
/** An enabled role boundary denies missing identity and unresolvable assignments. */
export function resolveOperatorRolePolicyForProfile(profileId, cfg) {
    const roles = cfg.gateway?.roles;
    if (!roles) {
        return undefined;
    }
    if (!profileId) {
        return deniedOperatorRole;
    }
    const assignedRole = readOperatorRoleAssignment(profileId);
    if (assignedRole && Object.hasOwn(roles.definitions, assignedRole)) {
        return roles.definitions[assignedRole];
    }
    if (assignedRole) {
        const reportKey = `${profileId}:${assignedRole}`;
        if (!reportedUnknownAssignments.has(reportKey)) {
            reportedUnknownAssignments.add(reportKey);
            operatorRoleLog.warn(`User profile ${profileId} references unknown Gateway role "${assignedRole}"; ${roles.default ? `applying default role "${roles.default}"` : "denying access"}. Update gateway.roles.definitions or clear the assignment with users.setRole.`);
        }
    }
    return (roles.default ? roles.definitions[roles.default] : undefined) ?? deniedOperatorRole;
}
/** Preserve human-derived restrictions, including ambiguous historical actors; this is not identity proof. */
export function resolveCreatorSandbox(cfg, creation) {
    const actor = creation?.actor;
    return actor?.type === "human" &&
        actor.id &&
        resolveOperatorRolePolicyForProfile(actor.id, cfg)?.sandbox === "required"
        ? "required"
        : undefined;
}
/** Resolves the current named policy from the connection's verified profile identity. */
export function resolveGatewayOperatorRoleActor(client) {
    const actor = client?.internal?.operatorRoleActor;
    if (actor) {
        return actor;
    }
    const profileId = gatewayClientSessionCreator(client ?? null)?.id;
    return profileId ? { kind: "operator", profileId } : undefined;
}
/** Resolves the current named policy from an authoritative operator or system actor. */
export function resolveOperatorRolePolicy(client, cfg) {
    const actor = resolveGatewayOperatorRoleActor(client);
    if (actor?.kind === "system") {
        return undefined;
    }
    return resolveOperatorRolePolicyForProfile(actor?.profileId, cfg);
}
export function operatorSessionCap(client, cfg) {
    return resolveOperatorRolePolicy(client, cfg)?.sessions.others;
}
export function hasOperatorBoundary(client, cfg) {
    return operatorSessionCap(client, cfg) !== undefined;
}
/** Enforces the owning agent ceiling for session creation and run-start targets. */
export function authorizeGatewaySessionCreation(params) {
    const actor = params.actor ??
        ("client" in params ? resolveGatewayOperatorRoleActor(params.client) : undefined);
    if (actor?.kind === "system") {
        return undefined;
    }
    const profileId = actor?.profileId ?? params.profileId;
    const role = resolveOperatorRolePolicyForProfile(profileId, params.cfg);
    if (!role || role.agents === "*" || role.agents.includes(params.agentId)) {
        return undefined;
    }
    return errorShape(ErrorCodes.FORBIDDEN, `Your operator role cannot create sessions for agent "${params.agentId}"; choose an allowed agent or ask a gateway administrator to update your role.`);
}
/** Leave ordinary creation attribution unchanged unless the authenticated person requires isolation. */
export function resolveSandboxedSessionCreation(client, cfg) {
    const creation = resolveOperatorSessionCreation(client);
    return resolveCreatorSandbox(cfg, creation) === "required"
        ? { ...creation, sandbox: "required" }
        : undefined;
}
