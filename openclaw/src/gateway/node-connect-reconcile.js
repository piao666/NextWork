import { normalizeNodeApprovalSurfaceList } from "../infra/node-pairing-surface.js";
import { createSubsystemLogger } from "../logging/subsystem.js";
import { parseComputerUseCapabilityDescriptor, } from "../plugins/computer-use-contract.js";
import { normalizeDeclaredNodeCommands, resolveNodePairingCommandAllowlist, retainFulfilledNodeCapabilities, } from "./node-command-policy.js";
const log = createSubsystemLogger("gateway/node-connect");
function resolveApprovedReconnectCommands(params) {
    return normalizeDeclaredNodeCommands({
        declaredCommands: Array.isArray(params.pairedCommands) ? params.pairedCommands : [],
        allowlist: params.allowlist,
    });
}
// Permissions are sorted before comparison/results so reconnects are stable
// even when clients send JSON object keys in different orders.
function normalizePermissionMap(value) {
    if (!value) {
        return undefined;
    }
    const entries = Object.entries(value).toSorted(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey));
    return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}
function intersectApprovalSurfaceList(params) {
    const approved = new Set(normalizeNodeApprovalSurfaceList(params.approved));
    return normalizeNodeApprovalSurfaceList(params.declared).filter((entry) => approved.has(entry));
}
function intersectPermissionSurface(params) {
    const entries = [];
    for (const [key, declaredValue] of Object.entries(params.declared ?? {})) {
        const approvedValue = params.approved?.[key];
        if (!declaredValue) {
            entries.push([key, false]);
            continue;
        }
        if (approvedValue === true) {
            entries.push([key, true]);
            continue;
        }
        if (approvedValue === false) {
            entries.push([key, false]);
        }
    }
    return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}
function hasPermissionUpgrade(params) {
    return Object.entries(params.declared ?? {}).some(([key, declaredValue]) => declaredValue && params.approved?.[key] !== true);
}
function buildNodePairingRequestInput(params) {
    return {
        nodeId: params.nodeId,
        displayName: params.connectParams.client.displayName,
        platform: params.connectParams.client.platform,
        version: params.connectParams.client.version,
        deviceFamily: params.connectParams.client.deviceFamily,
        modelIdentifier: params.connectParams.client.modelIdentifier,
        caps: params.caps,
        commands: params.commands,
        permissions: params.permissions,
        remoteIp: params.remoteIp,
        ...(params.silent ? { silent: true } : {}),
    };
}
/** Reconciles a connecting node against stored approval and requests pairing when needed. */
export async function reconcileNodePairingOnConnect(params) {
    const nodeId = params.connectParams.device?.id ?? params.connectParams.client.id;
    const policyNode = {
        platform: params.connectParams.client.platform,
        deviceFamily: params.connectParams.client.deviceFamily,
        caps: params.connectParams.caps,
        commands: params.connectParams.commands,
    };
    const pairingAllowlist = resolveNodePairingCommandAllowlist(params.cfg, policyNode);
    const connectCommands = normalizeNodeApprovalSurfaceList(params.connectParams.commands);
    const declared = normalizeDeclaredNodeCommands({
        declaredCommands: connectCommands,
        allowlist: pairingAllowlist,
    });
    // Caps and commands arrive as one advertisement and must stay one after policy,
    // or the node reads as capable and rejects every invoke. Refusing a declared
    // command is an operator-visible decision, so it is recorded where it happens.
    const withheldCommands = connectCommands.filter((command) => !declared.includes(command));
    const declaredCaps = retainFulfilledNodeCapabilities({
        caps: normalizeNodeApprovalSurfaceList(params.connectParams.caps),
        admittedCommands: declared,
        withheldCommands,
    });
    if (withheldCommands.length > 0) {
        log.warn(`node command surface withheld node=${nodeId} commands=${withheldCommands.join(",")}`);
    }
    const declaredPermissions = normalizePermissionMap(params.connectParams.permissions);
    const declaredComputerUse = params.connectParams.computerUse === undefined
        ? undefined
        : parseComputerUseCapabilityDescriptor(params.connectParams.computerUse);
    if (!params.pairedNode) {
        const pendingPairing = await params.requestPairing(buildNodePairingRequestInput({
            nodeId,
            connectParams: params.connectParams,
            caps: declaredCaps,
            commands: declared,
            permissions: declaredPermissions,
            remoteIp: params.reportedClientIp,
            silent: params.initialSurfaceSilent,
        }));
        if (!pendingPairing) {
            throw new Error("node pairing request required");
        }
        return {
            nodeId,
            declaredCaps,
            effectiveCaps: [],
            declaredCommands: declared,
            effectiveCommands: [],
            withheldCommands,
            ...(declaredComputerUse ? { declaredComputerUse } : {}),
            declaredPermissions,
            effectivePermissions: undefined,
            pendingPairing,
        };
    }
    // Approved commands reconcile against the pairing allowlist. Dangerous
    // surfaces awaiting persistent enablement must not read as a pairing upgrade
    // on every reconnect; invoke-time policy still applies the runtime allowlist.
    const approvedCommands = resolveApprovedReconnectCommands({
        pairedCommands: params.pairedNode.commands,
        allowlist: pairingAllowlist,
    });
    const approvedCaps = normalizeNodeApprovalSurfaceList(params.pairedNode.caps);
    const approvedPermissions = normalizePermissionMap(params.pairedNode.permissions);
    const hasCommandUpgrade = declared.some((command) => !approvedCommands.includes(command));
    const hasCapabilityUpgrade = declaredCaps.some((capability) => !approvedCaps.includes(capability));
    const permissionUpgrade = hasPermissionUpgrade({
        approved: approvedPermissions,
        declared: declaredPermissions,
    });
    const effectiveApprovedDeclaredCaps = intersectApprovalSurfaceList({
        approved: approvedCaps,
        declared: declaredCaps,
    });
    const effectiveApprovedDeclaredCommands = intersectApprovalSurfaceList({
        approved: approvedCommands,
        declared,
    });
    const effectiveApprovedDeclaredPermissions = intersectPermissionSurface({
        approved: approvedPermissions,
        declared: declaredPermissions,
    });
    // Availability and permission loss only narrow the live surface. Reapproval
    // is required when a reconnect widens authority beyond the durable approval.
    if (hasCommandUpgrade || hasCapabilityUpgrade || permissionUpgrade) {
        const pendingPairing = await params.requestPairing(buildNodePairingRequestInput({
            nodeId,
            connectParams: params.connectParams,
            caps: declaredCaps,
            commands: declared,
            permissions: declaredPermissions ?? (permissionUpgrade ? {} : undefined),
            remoteIp: params.reportedClientIp,
        }));
        return {
            nodeId,
            declaredCaps,
            effectiveCaps: effectiveApprovedDeclaredCaps,
            declaredCommands: declared,
            effectiveCommands: effectiveApprovedDeclaredCommands,
            withheldCommands,
            ...(declaredComputerUse ? { declaredComputerUse } : {}),
            declaredPermissions,
            effectivePermissions: effectiveApprovedDeclaredPermissions,
            ...(pendingPairing ? { pendingPairing } : {}),
        };
    }
    return {
        nodeId,
        declaredCaps,
        effectiveCaps: declaredCaps,
        declaredCommands: declared,
        effectiveCommands: declared,
        withheldCommands,
        ...(declaredComputerUse ? { declaredComputerUse } : {}),
        declaredPermissions,
        effectivePermissions: declaredPermissions,
        shouldClearPendingPairings: true,
    };
}
