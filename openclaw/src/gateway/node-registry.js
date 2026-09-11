// Gateway node registry.
// Tracks connected node clients, invoke requests, broadcasts, and system.run approvals.
import { addTimerTimeoutGraceMs, isFutureDateTimestampMs, resolveExpiresAtMsFromDurationMs, } from "@openclaw/normalization-core/number-coercion";
import { setActiveNodeContext } from "../infra/active-node-context.js";
import { NODE_MCP_TOOLS_CALL_COMMAND } from "../infra/node-commands.js";
import { logRejectedLargePayload } from "../logging/diagnostic-payload.js";
import { createSubsystemLogger } from "../logging/subsystem.js";
import { parseComputerUseCapabilityDescriptor, } from "../plugins/computer-use-contract.js";
import { resolveEffectiveComputerUseDescriptor } from "./node-computer-use-descriptor.js";
import { serializeNodeEvent } from "./node-invoke-request.js";
import { createRegisteredNodePluginToolDescriptorMap, normalizeNodePluginToolDescriptors, removeConnectedNodePluginTools, replaceConnectedNodePluginTools, } from "./node-plugin-tool-snapshot.js";
import { forgetNodeRunnerInventory, invokeLifecycleNodeRegistry, invokePublicNodeRegistry, isNodeRegistryPendingInvokeConnectionActive, reconcileNodeRunnerAvailability, registerNodeRegistryPrivateRuntime, settleNodeRegistryPairingGenerationChange, } from "./node-registry-private.js";
import { NodeInvokeStreamController, } from "./node-registry.invoke-stream.js";
import { isNodeWorkerHostClientId } from "./node-runner-inventory-runtime.js";
import { normalizeNodeSkillDescriptors } from "./node-skill-descriptors.js";
import { MAX_BUFFERED_BYTES, WEBSOCKET_OPEN_READY_STATE } from "./server-constants.js";
const SERIALIZED_EVENT_PAYLOAD = Symbol("openclaw.serializedEventPayload");
const AUTHORIZED_SYSTEM_RUN_EVENT_GRACE_MS = 5 * 60 * 1000;
const SLOW_CONSUMER_CLOSE_CODE = 1008;
const FAILED_EVENT_LOG_INTERVAL_MS = 30000;
const log = createSubsystemLogger("gateway/nodes");
const failedEventLogAtByNode = new WeakMap();
function pairingBindingForSession(node) {
    return {
        identity: node.pairingIdentity,
        ...(node.pairingGeneration ? { generation: node.pairingGeneration } : {}),
    };
}
function pairingStateMatchesBinding(binding, current) {
    if (!current) {
        return false;
    }
    if (binding.identity !== current.identity) {
        return false;
    }
    return !binding.generation || binding.generation === current.generation;
}
/** Serialize an event payload once so fanout can reuse the same JSON string. */
export function serializeEventPayload(payload) {
    if (payload === undefined) {
        return null;
    }
    const json = JSON.stringify(payload);
    return typeof json === "string" ? { json, [SERIALIZED_EVENT_PAYLOAD]: true } : null;
}
/** Narrow values created by serializeEventPayload. */
function isSerializedEventPayload(value) {
    return (typeof value === "object" &&
        value !== null &&
        value[SERIALIZED_EVENT_PAYLOAD] === true &&
        typeof value.json === "string");
}
/** Registry of currently connected Gateway nodes. */
export class NodeRegistry {
    options;
    nodesById = new Map();
    nodesByConn = new Map();
    eventTransportsByConn = new Map();
    pendingInvokes = new Map();
    invokeStreams = new NodeInvokeStreamController({
        pendingInvokes: this.pendingInvokes,
        sendCancel: (requestId, pending) => {
            const node = this.nodesById.get(pending.nodeId);
            // Older nodes only negotiated streamed cancellation. The authenticated
            // first-party host also aborts ordinary shell, MCP, and inference calls.
            if (!node ||
                node.connId !== pending.connId ||
                (!pending.onProgress &&
                    (!isNodeWorkerHostClientId(node.clientId) || node.clientMode !== "node"))) {
                return;
            }
            this.sendEventToSession(node, "node.invoke.cancel", {
                invokeId: requestId,
                nodeId: pending.nodeId,
            });
        },
        isConnectionActive: (pending) => {
            const node = this.nodesById.get(pending.nodeId);
            return isNodeRegistryPendingInvokeConnectionActive({
                registry: this,
                pending,
                currentNode: node,
            });
        },
        sendInput: (invokeId, pending, seq, payloadJSON) => {
            const node = this.nodesById.get(pending.nodeId);
            return node
                ? this.sendEventToSession(node, "node.invoke.input", {
                    id: invokeId,
                    nodeId: pending.nodeId,
                    seq,
                    payloadJSON,
                })
                : false;
        },
        onFailedResult: (pending) => {
            if (pending.systemRunEvent) {
                this.forgetAuthorizedSystemRunEvent({
                    nodeId: pending.nodeId,
                    connId: pending.connId,
                    ...pending.systemRunEvent,
                });
            }
        },
        disconnectPending: (pending) => {
            if (pending.command === NODE_MCP_TOOLS_CALL_COMMAND) {
                pending.resolve({
                    ok: false,
                    error: {
                        code: "MCP_SERVER_UNAVAILABLE",
                        message: "node host disconnected during MCP tool call",
                    },
                });
            }
            else {
                pending.resolve({
                    ok: false,
                    error: {
                        code: "DISCONNECTED",
                        message: `node disconnected (${pending.command})`,
                    },
                });
            }
        },
    });
    authorizedSystemRunEvents = new Map();
    pairingGenerationEventChains = new Map();
    constructor(options = {}) {
        this.options = options;
        registerNodeRegistryPrivateRuntime(this, {
            getNode: (nodeId) => this.nodesById.get(nodeId),
            listCurrentConnected: () => this.listCurrentConnected(),
            hasCurrentPairingStateResolver: Boolean(this.options.resolveCurrentPairingState),
            resolvePairingLease: async (node) => {
                const current = this.nodesById.get(node.nodeId);
                if (!current ||
                    current.connId !== node.connId ||
                    current.pairingIdentity !== node.pairingIdentity ||
                    current.pairingGeneration !== node.pairingGeneration) {
                    return { status: "stale", presenceInvalidated: false };
                }
                return await this.resolvePairingLease(this.capturePairingLease(current), {
                    invalidateStale: false,
                });
            },
            pendingInvokes: this.pendingInvokes,
            invokeStreams: this.invokeStreams,
            sendEventToSession: (node, event, payload) => {
                const current = this.nodesById.get(node.nodeId);
                return current?.connId === node.connId
                    ? this.sendEventToSession(current, event, payload)
                    : false;
            },
            rememberAuthorizedSystemRunEvent: (event) => this.rememberAuthorizedSystemRunEvent(event),
            publishActiveNodeContext: () => this.publishActiveNodeContext(),
        });
    }
    listConnectedSessions() {
        return [...this.nodesById.values()].filter((node) => node.client.invalidated !== true);
    }
    capturePairingLease(node) {
        return {
            session: node,
            nodeId: node.nodeId,
            connId: node.connId,
            binding: pairingBindingForSession(node),
        };
    }
    currentSessionForLease(lease) {
        const current = this.nodesById.get(lease.nodeId);
        return current === lease.session &&
            current.connId === lease.connId &&
            current.pairingIdentity === lease.binding.identity &&
            current.pairingGeneration === lease.binding.generation &&
            current.client.invalidated !== true
            ? current
            : undefined;
    }
    settlePairingLease(params) {
        const current = this.currentSessionForLease(params.lease);
        if (!current) {
            return { status: "stale", presenceInvalidated: false };
        }
        if (params.isCurrent) {
            return { status: "current", session: current };
        }
        const presenceInvalidated = params.invalidateStale
            ? this.invalidateSessionForPairingChange(current)
            : false;
        return { status: "stale", presenceInvalidated };
    }
    async resolvePairingLease(lease, options) {
        const resolveCurrentPairingState = this.options.resolveCurrentPairingState;
        if (!resolveCurrentPairingState) {
            const current = this.currentSessionForLease(lease);
            return current
                ? { status: "current", session: current }
                : { status: "stale", presenceInvalidated: false };
        }
        let currentPairingState;
        try {
            currentPairingState = await resolveCurrentPairingState(lease.nodeId);
        }
        catch {
            return { status: "unavailable" };
        }
        return this.settlePairingLease({
            lease,
            isCurrent: pairingStateMatchesBinding(lease.binding, currentPairingState),
            invalidateStale: options.invalidateStale,
        });
    }
    normalizePluginToolDescriptors(params) {
        return normalizeNodePluginToolDescriptors({
            ...params,
            enabled: this.options.nodePluginToolsEnabled,
            registeredDescriptors: createRegisteredNodePluginToolDescriptorMap(this.options.listRegisteredNodePluginToolCommands?.()),
        });
    }
    replaceEffectiveNodePluginTools(node) {
        const normalized = this.normalizePluginToolDescriptors({
            nodeId: node.nodeId,
            tools: node.declaredNodePluginTools,
            allowedCommands: node.commands,
        });
        node.nodePluginTools = normalized.map((entry) => entry.descriptor);
        replaceConnectedNodePluginTools({
            nodeId: node.nodeId,
            displayName: node.displayName,
            platform: node.platform,
            remoteIp: node.remoteIp,
            tools: normalized,
        });
    }
    refreshNodePluginTools() {
        for (const node of this.nodesById.values()) {
            this.replaceEffectiveNodePluginTools(node);
        }
    }
    /** Register a websocket client as the current connection for its node id. */
    register(client, opts) {
        return this.registerSession(client, opts);
    }
    /** Register a node whose events are delivered by an HTTP polling transport. */
    registerTransport(client, opts, transport) {
        return this.registerSession(client, opts, transport);
    }
    registerSession(client, opts, transport) {
        if (!opts.pairingIdentity) {
            throw new Error("node session registration requires pairing identity");
        }
        const connect = client.connect;
        const nodeId = connect.device?.id ?? connect.client.id;
        const previousSession = this.nodesById.get(nodeId);
        const previousPairingGeneration = previousSession?.pairingGeneration;
        const caps = Array.isArray(connect.caps) ? connect.caps : [];
        const declaredCaps = Array.isArray(connect.declaredCaps)
            ? (connect.declaredCaps ?? [])
            : caps;
        const commands = Array.isArray(connect.commands)
            ? (connect.commands ?? [])
            : [];
        const declaredCommands = Array.isArray(connect.declaredCommands)
            ? (connect.declaredCommands ?? [])
            : commands;
        const computerUse = connect.computerUse === undefined
            ? undefined
            : parseComputerUseCapabilityDescriptor(connect.computerUse);
        const declaredComputerUseValue = connect
            .declaredComputerUse;
        const declaredComputerUse = declaredComputerUseValue === undefined
            ? computerUse
            : parseComputerUseCapabilityDescriptor(declaredComputerUseValue);
        // Session ceilings preserve protocol compatibility across later pairing
        // approvals while declared* retains the durable approval surface.
        const sessionCapsCeiling = Array.isArray(connect.sessionCapsCeiling)
            ? (connect.sessionCapsCeiling ?? [])
            : declaredCaps;
        const sessionCommandsCeiling = Array.isArray(connect.sessionCommandsCeiling)
            ? (connect.sessionCommandsCeiling ?? [])
            : declaredCommands;
        const permissions = typeof connect.permissions === "object"
            ? (connect.permissions ?? undefined)
            : undefined;
        const declaredPermissions = typeof connect.declaredPermissions ===
            "object"
            ? (connect.declaredPermissions ??
                undefined)
            : permissions;
        const pathEnv = typeof connect.pathEnv === "string"
            ? connect.pathEnv
            : undefined;
        const declaredNodePluginTools = [];
        const nodePluginTools = [];
        const nodeSkills = [];
        const session = {
            nodeId,
            connId: client.connId,
            pairingIdentity: opts.pairingIdentity,
            ...(opts.pairingGeneration ? { pairingGeneration: opts.pairingGeneration } : {}),
            client,
            clientId: connect.client.id,
            clientMode: connect.client.mode,
            displayName: connect.client.displayName,
            platform: connect.client.platform,
            version: connect.client.version,
            coreVersion: connect.coreVersion,
            uiVersion: connect.uiVersion,
            deviceFamily: connect.client.deviceFamily,
            modelIdentifier: connect.client.modelIdentifier,
            remoteIp: opts.remoteIp,
            declaredCaps,
            sessionCapsCeiling,
            caps,
            declaredCommands,
            sessionCommandsCeiling,
            commands,
            ...(declaredComputerUse ? { declaredComputerUse } : {}),
            ...(computerUse ? { computerUse } : {}),
            declaredNodePluginTools,
            nodePluginTools,
            nodeSkills,
            declaredPermissions,
            permissions,
            pathEnv,
            connectedAtMs: Date.now(),
        };
        const replacesPresence = previousSession?.lastActiveAtMs !== undefined;
        forgetNodeRunnerInventory(this, client.connId);
        this.nodesById.set(nodeId, session);
        this.nodesByConn.set(client.connId, nodeId);
        if (previousSession && previousSession.connId !== client.connId) {
            // Install the replacement first so retiring its old invokes cannot
            // remove the new session or publish a false offline transition.
            this.unregister(previousSession.connId);
        }
        if (previousPairingGeneration &&
            session.pairingGeneration &&
            previousPairingGeneration !== session.pairingGeneration) {
            this.options.onPairingGenerationChanged?.({
                nodeId,
                previousPairingGeneration,
                nextPairingGeneration: session.pairingGeneration,
                preserveSessionState: false,
            });
        }
        if (transport) {
            this.eventTransportsByConn.set(client.connId, transport);
        }
        else {
            this.eventTransportsByConn.delete(client.connId);
        }
        replaceConnectedNodePluginTools({
            nodeId,
            displayName: session.displayName,
            platform: session.platform,
            remoteIp: session.remoteIp,
            tools: [],
        });
        if (replacesPresence) {
            this.publishActiveNodeContext();
        }
        reconcileNodeRunnerAvailability(this, nodeId);
        return session;
    }
    /** Unregister one connection and reject invokes tied to that connection. */
    unregister(connId) {
        const nodeId = this.nodesByConn.get(connId);
        if (!nodeId) {
            return null;
        }
        this.nodesByConn.delete(connId);
        this.eventTransportsByConn.delete(connId);
        forgetNodeRunnerInventory(this, connId);
        const unregistersCurrentNode = this.nodesById.get(nodeId)?.connId === connId;
        if (unregistersCurrentNode) {
            const hadPresence = this.nodesById.get(nodeId)?.lastActiveAtMs !== undefined;
            this.nodesById.delete(nodeId);
            removeConnectedNodePluginTools(nodeId);
            if (hadPresence) {
                this.publishActiveNodeContext();
            }
        }
        this.invokeStreams.handleDisconnect(connId);
        for (const [key, event] of this.authorizedSystemRunEvents) {
            if (event.connId === connId) {
                this.authorizedSystemRunEvents.delete(key);
            }
        }
        reconcileNodeRunnerAvailability(this, nodeId);
        return unregistersCurrentNode ? nodeId : null;
    }
    /** List connected node sessions. */
    listConnected() {
        return this.listConnectedSessions();
    }
    /** Filter connected sessions against an already-loaded pairing-state snapshot. */
    listConnectedForPairingStates(currentPairingStates) {
        return this.listConnectedSessions().filter((node) => {
            const current = currentPairingStates.get(node.nodeId);
            return pairingStateMatchesBinding(pairingBindingForSession(node), current);
        });
    }
    /** Reconcile connected sessions through the synchronous persistent-pairing owner. */
    listCurrentConnectedSync() {
        const isPairingStateCurrent = this.options.isPairingStateCurrent;
        if (!isPairingStateCurrent) {
            return this.listConnected();
        }
        const connected = [];
        let invalidatedPresence = false;
        for (const candidate of this.listConnectedSessions()) {
            const lease = this.capturePairingLease(candidate);
            let isCurrent;
            try {
                isCurrent = isPairingStateCurrent(candidate.nodeId, lease.binding);
            }
            catch {
                continue;
            }
            const resolution = this.settlePairingLease({
                lease,
                isCurrent,
                invalidateStale: true,
            });
            if (resolution.status === "current") {
                connected.push(resolution.session);
            }
            else if (resolution.status === "stale") {
                invalidatedPresence ||= resolution.presenceInvalidated;
            }
        }
        if (invalidatedPresence) {
            this.publishActiveNodeContext();
        }
        return connected;
    }
    /** Resolve persistent pairing state before projecting connected sessions. */
    async listCurrentConnected() {
        const resolved = await Promise.all(this.listConnectedSessions().map((node) => this.resolvePairingLease(this.capturePairingLease(node), { invalidateStale: true })));
        const connected = [];
        let invalidatedPresence = false;
        for (const result of resolved) {
            if (result.status === "current") {
                connected.push(result.session);
            }
            else if (result.status === "stale") {
                invalidatedPresence ||= result.presenceInvalidated;
            }
        }
        if (invalidatedPresence) {
            this.publishActiveNodeContext();
        }
        return connected;
    }
    invalidateSessionForPairingChange(node, reason = "device-pairing-changed") {
        if (this.nodesById.get(node.nodeId) !== node || node.client.invalidated === true) {
            return false;
        }
        node.client.invalidated = true;
        node.client.invalidatedReason ??= reason;
        forgetNodeRunnerInventory(this, node.connId);
        removeConnectedNodePluginTools(node.nodeId);
        this.invokeStreams.handleDisconnect(node.connId);
        for (const [key, event] of this.authorizedSystemRunEvents) {
            if (event.connId === node.connId) {
                this.authorizedSystemRunEvents.delete(key);
            }
        }
        reconcileNodeRunnerAvailability(this, node.nodeId);
        this.options.onPairingInvalidated?.({ nodeId: node.nodeId, connId: node.connId });
        return node.lastActiveAtMs !== undefined;
    }
    /** Immediately retires one exact transport after its persisted pairing authority changes. */
    invalidateConnectionForPairingChange(connId, reason = "device-pairing-changed") {
        const nodeId = this.nodesByConn.get(connId);
        const node = nodeId ? this.nodesById.get(nodeId) : undefined;
        if (!node || node.connId !== connId) {
            return false;
        }
        const invalidatedPresence = this.invalidateSessionForPairingChange(node, reason);
        if (invalidatedPresence) {
            this.publishActiveNodeContext();
        }
        return node.client.invalidated === true;
    }
    /** Return a connected node session by node id. */
    get(nodeId) {
        return this.getRegisteredSession(nodeId);
    }
    getRegisteredSession(nodeId) {
        const node = this.nodesById.get(nodeId);
        return node?.client.invalidated === true ? undefined : node;
    }
    /** Return only the session authenticated for the requested persistent pairing generation. */
    getForPairingGeneration(nodeId, pairingGeneration) {
        return this.getRegisteredSessionForPairingGeneration(nodeId, pairingGeneration);
    }
    getRegisteredSessionForPairingGeneration(nodeId, pairingGeneration) {
        const node = this.getRegisteredSession(nodeId);
        // A mismatch alone does not reveal whether the session or the requesting
        // operation is stale, so lookup must not revoke either generation.
        return node?.pairingGeneration === pairingGeneration ? node : undefined;
    }
    /** Revalidates that one inbound node connection still owns its persisted pairing state. */
    async isConnectionCurrentPairingState(connId) {
        const nodeId = this.nodesByConn.get(connId);
        const initial = nodeId ? this.nodesById.get(nodeId) : undefined;
        if (!nodeId ||
            !initial ||
            initial.connId !== connId ||
            initial.client.invalidated === true ||
            !this.options.resolveCurrentPairingState) {
            return false;
        }
        const resolution = await this.resolvePairingLease(this.capturePairingLease(initial), {
            invalidateStale: true,
        });
        if (resolution.status === "stale" && resolution.presenceInvalidated) {
            this.publishActiveNodeContext();
        }
        return resolution.status === "current";
    }
    /** Updates recent input activity for the exact authenticated node connection. */
    updatePresenceActivity(params) {
        const node = this.nodesById.get(params.nodeId);
        if (!node ||
            !params.connId ||
            node.connId !== params.connId ||
            node.permissions?.accessibility !== true) {
            return null;
        }
        const observedAtMs = params.observedAtMs ?? Date.now();
        const lastActiveAtMs = Math.max(0, observedAtMs - params.idleSeconds * 1000);
        if (params.saturated !== true || node.lastActiveAtMs === undefined) {
            node.lastActiveAtMs = Math.max(node.lastActiveAtMs ?? 0, lastActiveAtMs);
        }
        node.presenceUpdatedAtMs = observedAtMs;
        this.publishActiveNodeContext();
        return node;
    }
    /** Clears recent input activity for the exact authenticated node connection. */
    clearPresenceActivity(params) {
        const node = this.nodesById.get(params.nodeId);
        if (!node || !params.connId || node.connId !== params.connId) {
            return null;
        }
        if (node.lastActiveAtMs === undefined && node.presenceUpdatedAtMs === undefined) {
            return false;
        }
        node.lastActiveAtMs = undefined;
        node.presenceUpdatedAtMs = undefined;
        this.publishActiveNodeContext();
        return true;
    }
    /** Returns the connected node with the freshest reported local input. */
    getActiveNode(connectedNodes = this.listConnected()) {
        let active;
        for (const node of connectedNodes) {
            if (node.lastActiveAtMs === undefined) {
                continue;
            }
            if (!active ||
                node.lastActiveAtMs > (active.lastActiveAtMs ?? 0) ||
                (node.lastActiveAtMs === active.lastActiveAtMs &&
                    (node.presenceUpdatedAtMs ?? 0) > (active.presenceUpdatedAtMs ?? 0))) {
                active = node;
            }
        }
        return active;
    }
    publishActiveNodeContext() {
        const active = this.getActiveNode(this.listConnectedSessions());
        const lease = active ? this.capturePairingLease(active) : undefined;
        setActiveNodeContext(active
            ? {
                nodeId: active.nodeId,
                ...(active.pairingGeneration ? { pairingGeneration: active.pairingGeneration } : {}),
            }
            : null, lease
            ? {
                isCurrent: () => {
                    if (!this.currentSessionForLease(lease)) {
                        return false;
                    }
                    return this.options.isPairingStateCurrent
                        ? this.options.isPairingStateCurrent(lease.nodeId, lease.binding)
                        : true;
                },
            }
            : undefined);
    }
    /** Probe websocket liveness with ping/pong when the socket supports it. */
    async checkConnectivity(nodeId, timeoutMs = 2000) {
        const node = this.getRegisteredSession(nodeId);
        if (!node) {
            return {
                ok: false,
                error: { code: "NOT_CONNECTED", message: "node not connected" },
            };
        }
        // A successful old transport must never certify a replacement node.
        const currentConnectionResult = (result) => this.nodesById.get(nodeId) === node && node.client.invalidated !== true
            ? result
            : {
                ok: false,
                error: {
                    code: "NOT_CONNECTED",
                    message: "node connection changed during connectivity probe",
                },
            };
        const eventTransport = this.eventTransportsByConn.get(node.connId);
        if (eventTransport) {
            const result = eventTransport.checkConnectivity
                ? await eventTransport.checkConnectivity(timeoutMs)
                : { ok: true };
            return currentConnectionResult(result);
        }
        const socket = node.client.socket;
        if (!this.isNodeWebSocketOpen(node)) {
            return {
                ok: false,
                error: { code: "NOT_CONNECTED", message: "node socket not open" },
            };
        }
        if (typeof socket.ping !== "function" || typeof socket.once !== "function") {
            return { ok: true };
        }
        const timeout = Math.max(1, Math.trunc(timeoutMs));
        return await new Promise((resolve) => {
            let settled = false;
            const cleanup = () => {
                socket.off?.("pong", onPong);
                socket.off?.("close", onClose);
                socket.off?.("error", onError);
                socket.removeListener?.("pong", onPong);
                socket.removeListener?.("close", onClose);
                socket.removeListener?.("error", onError);
            };
            const finish = (result) => {
                if (settled) {
                    return;
                }
                settled = true;
                clearTimeout(timer);
                cleanup();
                resolve(currentConnectionResult(result));
            };
            const onPong = () => finish({ ok: true });
            const onClose = () => finish({
                ok: false,
                error: { code: "NOT_CONNECTED", message: "node socket closed during connectivity probe" },
            });
            const onError = (err) => finish({
                ok: false,
                error: {
                    code: "UNAVAILABLE",
                    message: err instanceof Error ? err.message : "node socket error during connectivity probe",
                },
            });
            const timer = setTimeout(() => finish({
                ok: false,
                error: { code: "TIMEOUT", message: "node connectivity probe timed out" },
            }), timeout);
            socket.once?.("pong", onPong);
            socket.once?.("close", onClose);
            socket.once?.("error", onError);
            try {
                socket.ping?.(undefined, false, (err) => {
                    if (err) {
                        finish({
                            ok: false,
                            error: { code: "UNAVAILABLE", message: err.message },
                        });
                    }
                });
            }
            catch (err) {
                finish({
                    ok: false,
                    error: {
                        code: "UNAVAILABLE",
                        message: err instanceof Error ? err.message : "node ping failed",
                    },
                });
            }
        });
    }
    updateNodePluginTools(nodeId, connId, tools) {
        const node = this.nodesById.get(nodeId);
        if (!node || node.connId !== connId) {
            return null;
        }
        node.declaredNodePluginTools = this.options.nodePluginToolsEnabled === false ? [] : [...tools];
        this.replaceEffectiveNodePluginTools(node);
        return node;
    }
    updateNodeSkills(nodeId, connId, skills) {
        const node = this.nodesById.get(nodeId);
        if (!node || node.connId !== connId) {
            return null;
        }
        node.nodeSkills = normalizeNodeSkillDescriptors({
            nodeId,
            skills,
            enabled: this.options.nodeSkillsEnabled,
        });
        return node;
    }
    updateSurface(nodeId, surface, generationTransition) {
        const node = this.nodesById.get(nodeId);
        if (!node ||
            node.client.invalidated === true ||
            (generationTransition !== undefined &&
                (node.connId !== generationTransition.expectedConnId ||
                    node.pairingIdentity !== generationTransition.expectedPairingIdentity ||
                    node.pairingGeneration !== generationTransition.expectedPairingGeneration))) {
            return null;
        }
        // Runtime approvals can only narrow capabilities/commands/permissions declared at connect.
        const sessionCommandsCeiling = new Set(node.sessionCommandsCeiling ?? node.declaredCommands);
        const nextCommands = surface.commands.filter((command) => sessionCommandsCeiling.has(command));
        node.commands = nextCommands;
        node.client.connect.commands = nextCommands;
        const nextComputerUse = resolveEffectiveComputerUseDescriptor({
            commands: nextCommands,
            declared: node.declaredComputerUse,
        });
        node.computerUse = nextComputerUse;
        node.client.connect.computerUse = nextComputerUse;
        this.replaceEffectiveNodePluginTools(node);
        if ("caps" in surface) {
            const sessionCapsCeiling = new Set(node.sessionCapsCeiling ?? node.declaredCaps);
            const nextCaps = (surface.caps ?? []).filter((capability) => sessionCapsCeiling.has(capability));
            node.caps = nextCaps;
            node.client.connect.caps = nextCaps;
        }
        if ("permissions" in surface) {
            if (surface.permissions === undefined) {
                node.permissions = undefined;
                node.client.connect.permissions = undefined;
                this.clearPresenceIfAccessibilityUnavailable(node);
            }
            else {
                const declared = node.declaredPermissions ?? {};
                const nextEntries = [];
                for (const [key, declaredValue] of Object.entries(declared)) {
                    if (!declaredValue) {
                        nextEntries.push([key, false]);
                        continue;
                    }
                    const approvedValue = surface.permissions?.[key];
                    if (approvedValue) {
                        nextEntries.push([key, true]);
                        continue;
                    }
                    if (approvedValue !== undefined) {
                        nextEntries.push([key, false]);
                    }
                }
                const nextPermissions = nextEntries.length > 0 ? Object.fromEntries(nextEntries) : undefined;
                node.permissions = nextPermissions;
                node.client.connect.permissions =
                    nextPermissions;
                this.clearPresenceIfAccessibilityUnavailable(node);
            }
        }
        if (generationTransition) {
            const previousPairingGeneration = node.pairingGeneration;
            node.pairingGeneration = generationTransition.nextPairingGeneration;
            // Runner declarations are pairing-generation facts. Retire the old
            // declaration so the live process must publish for its promoted generation.
            settleNodeRegistryPairingGenerationChange({
                registry: this,
                nodeId,
                connId: node.connId,
                nextPairingGeneration: generationTransition.nextPairingGeneration,
            });
            reconcileNodeRunnerAvailability(this, nodeId);
            if (previousPairingGeneration) {
                this.options.onPairingGenerationChanged?.({
                    nodeId,
                    previousPairingGeneration,
                    nextPairingGeneration: generationTransition.nextPairingGeneration,
                    preserveSessionState: true,
                });
            }
            // Active-node leases capture the pairing generation, so a promoted live
            // session must republish its lease even when its presence is unchanged.
            this.publishActiveNodeContext();
        }
        return node;
    }
    clearPresenceIfAccessibilityUnavailable(node) {
        if (node.permissions?.accessibility === true || node.lastActiveAtMs === undefined) {
            return;
        }
        node.lastActiveAtMs = undefined;
        node.presenceUpdatedAtMs = undefined;
        this.publishActiveNodeContext();
    }
    async invoke(params) {
        return await invokePublicNodeRegistry(this, params);
    }
    /** Internal cleanup retains its owner through replies without admitting new root work. */
    invokeLifecycle(params) {
        return invokeLifecycleNodeRegistry(this, params);
    }
    /** Send one ordered input frame to a pending streaming invoke. */
    sendInvokeInput(invokeId, payload) {
        this.invokeStreams.sendInput(invokeId, payload);
    }
    handleInvokeProgress(params) {
        return this.invokeStreams.handleProgress(params);
    }
    /** Continues only the exact live owner of a pending node invocation. */
    runPendingInvokeContinuation(params) {
        return this.invokeStreams.runPendingContinuation(params);
    }
    /** Authorize an inbound system.run event against a recently issued node invoke. */
    authorizeSystemRunEvent(params) {
        if (!params.connId || !params.sessionKey) {
            return false;
        }
        const connId = params.connId;
        this.pruneAuthorizedSystemRunEvents();
        let match;
        if (params.runId) {
            match = this.matchAuthorizedSystemRunEvent({
                nodeId: params.nodeId,
                connId,
                runId: params.runId,
                sessionKey: params.sessionKey,
            });
            if (!match && this.allowsLegacyMacRunIdFallback({ nodeId: params.nodeId, connId })) {
                match = this.matchSingleAuthorizedSystemRunEvent({
                    nodeId: params.nodeId,
                    connId,
                    sessionKey: params.sessionKey,
                });
            }
        }
        else {
            if (!this.allowsLegacyMacRunIdFallback({ nodeId: params.nodeId, connId })) {
                return false;
            }
            match = this.matchSingleAuthorizedSystemRunEvent({
                nodeId: params.nodeId,
                connId,
                sessionKey: params.sessionKey,
            });
        }
        if (!match) {
            return false;
        }
        if (params.terminal) {
            this.authorizedSystemRunEvents.delete(match.key);
        }
        return true;
    }
    rememberAuthorizedSystemRunEvent(event) {
        this.pruneAuthorizedSystemRunEvents();
        const authorized = {
            ...event,
            expiresAtMs: this.authorizedSystemRunEventExpiresAt(event.timeoutMs),
        };
        this.authorizedSystemRunEvents.set(this.authorizedSystemRunEventKey(authorized), authorized);
    }
    forgetAuthorizedSystemRunEvent(event) {
        this.authorizedSystemRunEvents.delete(this.authorizedSystemRunEventKey(event));
    }
    authorizedSystemRunEventExpiresAt(timeoutMs) {
        if (typeof timeoutMs !== "number") {
            return null;
        }
        const durationMs = addTimerTimeoutGraceMs(timeoutMs, AUTHORIZED_SYSTEM_RUN_EVENT_GRACE_MS);
        return resolveExpiresAtMsFromDurationMs(durationMs) ?? 0;
    }
    matchAuthorizedSystemRunEvent(params) {
        for (const [key, event] of this.authorizedSystemRunEvents) {
            if (event.nodeId === params.nodeId &&
                event.connId === params.connId &&
                event.runId === params.runId &&
                this.authorizedSystemRunSessionMatches(event, params.sessionKey)) {
                return { key, event };
            }
        }
        return null;
    }
    matchSingleAuthorizedSystemRunEvent(params) {
        let match = null;
        for (const [key, event] of this.authorizedSystemRunEvents) {
            if (event.nodeId !== params.nodeId ||
                event.connId !== params.connId ||
                !this.authorizedSystemRunSessionMatches(event, params.sessionKey)) {
                continue;
            }
            if (match) {
                return null;
            }
            match = { key, event };
        }
        return match;
    }
    authorizedSystemRunSessionMatches(event, sessionKey) {
        return !event.sessionKey || event.sessionKey === sessionKey;
    }
    allowsLegacyMacRunIdFallback(params) {
        const node = this.nodesById.get(params.nodeId);
        return (node?.connId === params.connId &&
            node.clientId === "openclaw-macos" &&
            node.platform === "darwin");
    }
    pruneAuthorizedSystemRunEvents(now = Date.now()) {
        for (const [key, event] of this.authorizedSystemRunEvents) {
            if (event.expiresAtMs !== null &&
                !isFutureDateTimestampMs(event.expiresAtMs, { nowMs: now })) {
                this.authorizedSystemRunEvents.delete(key);
            }
        }
    }
    authorizedSystemRunEventKey(params) {
        return `${params.nodeId}\0${params.connId}\0${params.sessionKey ?? ""}\0${params.runId}`;
    }
    handleInvokeResult(params) {
        return this.invokeStreams.handleResult(params);
    }
    sendEvent(nodeId, event, payload) {
        const node = this.nodesById.get(nodeId);
        if (!node) {
            return false;
        }
        return this.sendEventToSession(node, event, payload);
    }
    sendEventRaw(nodeId, event, payloadJSON) {
        const node = this.nodesById.get(nodeId);
        if (!node) {
            return false;
        }
        return this.observeEventSend(node, event, this.sendEventRawInternal(node, event, payloadJSON));
    }
    /** Sends command-free events only to the exact authenticated pairing connection. */
    async sendEventForPairingIdentity(params) {
        const initial = this.nodesById.get(params.nodeId);
        if (!initial ||
            initial.connId !== params.connId ||
            initial.pairingIdentity !== params.pairingIdentity ||
            initial.client.invalidated === true ||
            !this.options.resolveCurrentPairingState) {
            return false;
        }
        const resolution = await this.resolvePairingLease(this.capturePairingLease(initial), {
            invalidateStale: true,
        });
        if (resolution.status !== "current") {
            if (resolution.status === "stale" && resolution.presenceInvalidated) {
                this.publishActiveNodeContext();
            }
            return false;
        }
        return this.sendEventToSession(resolution.session, params.event, params.payload);
    }
    /** Sends only to a session that still owns the requested persistent pairing generation. */
    async sendEventRawForPairingGeneration(nodeId, pairingGeneration, event, payloadJSON) {
        const previous = this.pairingGenerationEventChains.get(nodeId) ?? Promise.resolve();
        const send = previous.then(() => this.sendEventRawForPairingGenerationNow(nodeId, pairingGeneration, event, payloadJSON));
        const tail = send.then(() => undefined, () => undefined);
        this.pairingGenerationEventChains.set(nodeId, tail);
        try {
            return await send;
        }
        finally {
            if (this.pairingGenerationEventChains.get(nodeId) === tail) {
                this.pairingGenerationEventChains.delete(nodeId);
            }
        }
    }
    async sendEventRawForPairingGenerationNow(nodeId, pairingGeneration, event, payloadJSON) {
        let node = this.getRegisteredSessionForPairingGeneration(nodeId, pairingGeneration);
        if (!node) {
            return false;
        }
        if (this.options.resolveCurrentPairingState) {
            const resolution = await this.resolvePairingLease(this.capturePairingLease(node), {
                invalidateStale: true,
            });
            if (resolution.status !== "current") {
                if (resolution.status === "stale" && resolution.presenceInvalidated) {
                    this.publishActiveNodeContext();
                }
                return false;
            }
            node = resolution.session;
        }
        return this.observeEventSend(node, event, this.sendEventRawInternal(node, event, payloadJSON));
    }
    sendEventInternal(node, event, payload) {
        if (node.client.invalidated === true) {
            return false;
        }
        const eventTransport = this.eventTransportsByConn.get(node.connId);
        if (eventTransport) {
            return eventTransport.send(event, payload);
        }
        if (!this.isNodeWebSocketOpen(node)) {
            return false;
        }
        if (this.rejectSlowNodeSocket(node)) {
            return false;
        }
        try {
            node.client.socket.send(serializeNodeEvent(event, payload));
            return true;
        }
        catch {
            return false;
        }
    }
    sendEventRawInternal(node, event, payloadJSON) {
        if (node.client.invalidated === true) {
            return false;
        }
        if (payloadJSON !== null &&
            payloadJSON !== undefined &&
            !isSerializedEventPayload(payloadJSON)) {
            return false;
        }
        const eventTransport = this.eventTransportsByConn.get(node.connId);
        if (eventTransport) {
            return eventTransport.sendRaw(event, payloadJSON);
        }
        if (!this.isNodeWebSocketOpen(node)) {
            return false;
        }
        if (this.rejectSlowNodeSocket(node)) {
            return false;
        }
        try {
            const payloadFragment = payloadJSON ? `,"payload":${payloadJSON.json}` : "";
            node.client.socket.send(`{"type":"event","event":${JSON.stringify(event)}${payloadFragment}}`);
            return true;
        }
        catch {
            return false;
        }
    }
    sendEventToSession(node, event, payload) {
        return this.observeEventSend(node, event, this.sendEventInternal(node, event, payload));
    }
    observeEventSend(node, event, sent) {
        if (sent || this.nodesById.get(node.nodeId) !== node || node.client.invalidated === true) {
            return sent;
        }
        const now = Date.now();
        const lastLoggedAt = failedEventLogAtByNode.get(node);
        if (lastLoggedAt === undefined || now - lastLoggedAt >= FAILED_EVENT_LOG_INTERVAL_MS) {
            failedEventLogAtByNode.set(node, now);
            log.warn("node event delivery failed", { nodeId: node.nodeId, event });
        }
        return sent;
    }
    isNodeWebSocketOpen(node) {
        // ws.send() does not throw after entering CLOSING; it only accounts the
        // unsent bytes. Keep the synchronous send-admission result truthful.
        return node.client.socket.readyState === WEBSOCKET_OPEN_READY_STATE;
    }
    rejectSlowNodeSocket(node) {
        if (!(node.client.socket.bufferedAmount > MAX_BUFFERED_BYTES)) {
            return false;
        }
        logRejectedLargePayload({
            surface: "gateway.ws.outbound_buffer",
            bytes: node.client.socket.bufferedAmount,
            limitBytes: MAX_BUFFERED_BYTES,
            reason: "ws_send_buffer_close",
        });
        try {
            node.client.socket.close(SLOW_CONSUMER_CLOSE_CODE, "slow consumer");
        }
        catch {
            /* ignore */
        }
        node.client.socket.terminate();
        return true;
    }
}
/* oxlint-disable max-lines -- TODO: split this grandfathered oversized file. */
