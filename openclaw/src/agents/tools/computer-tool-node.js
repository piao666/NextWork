import crypto from "node:crypto";
import { imageMimeFromFormat } from "@openclaw/media-core/mime";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { parseScreenSnapshotPayload } from "../../cli/nodes-screen.js";
import { formatErrorMessage } from "../../infra/errors.js";
import { COMPUTER_CONTRACT_MISMATCH, parseComputerActResult, } from "../../plugins/computer-use-contract.js";
import { resolveEligibleNodeFromList, } from "../../shared/node-resolve.js";
import { computerActionNeedsFrame, validateCapabilityBoundInput } from "./computer-tool-request.js";
import { COMPUTER_ACT_COMMAND, SCREENSHOT_QUALITY, SCREEN_SNAPSHOT_COMMAND, } from "./computer-tool-shared.js";
import { callGatewayTool } from "./gateway.js";
import { listNodes } from "./nodes-utils.js";
const NOT_COMPUTER_CAPABLE_HINT = "enable Computer Control in the OpenClaw app and approve the pairing update";
const DANGEROUS_DENY_HINT = "blocked by gateway.nodes.commands.deny";
const PLATFORM_ALLOWLIST_HINT = "is not in the allowlist for platform";
const BUTTON_NOT_HELD_HINT = "left button is not held by computer control";
const DEFINITIVE_NODE_COMMAND_REASONS = new Set([
    "command required",
    "command not allowlisted",
    "command not declared by node",
    "node did not declare commands",
]);
function isEligibleComputerNode(node) {
    const commands = Array.isArray(node.commands) ? node.commands : [];
    // The tool loop authorizes coordinates against captured frames, so screenshot
    // support is a functional requirement rather than gating by platform name.
    return (node.connected === true &&
        commands.includes(COMPUTER_ACT_COMMAND) &&
        commands.includes(SCREEN_SNAPSHOT_COMMAND));
}
const COMPUTER_NODE_MESSAGES = {
    ineligibleExact: (query, eligibleIds) => `node "${query}" is not computer-capable (needs a connected node advertising ${COMPUTER_ACT_COMMAND} and ${SCREEN_SNAPSHOT_COMMAND}; ${NOT_COMPUTER_CAPABLE_HINT}; ` +
        `eligible node ids: ${eligibleIds})`,
    nameResolveFailed: (reason, eligibleIds) => `${reason} (eligible computer-capable node ids: ${eligibleIds})`,
    noneEligible: () => `no connected computer-capable node (a node must advertise ${COMPUTER_ACT_COMMAND} and ${SCREEN_SNAPSHOT_COMMAND}; ${NOT_COMPUTER_CAPABLE_HINT})`,
    multipleEligible: (eligible) => `multiple computer-capable nodes connected; pass node explicitly: ${eligible
        .map((node) => node.nodeId)
        .join(", ")}`,
};
async function resolveComputerNode(gatewayOpts, query, signal) {
    const nodes = await listNodes(gatewayOpts, signal);
    return resolveEligibleNodeFromList(nodes, query, isEligibleComputerNode, COMPUTER_NODE_MESSAGES);
}
async function invokeNodeCommand(params) {
    const raw = await callGatewayTool("node.invoke", params.gatewayOpts, {
        nodeId: params.nodeId,
        command: params.command,
        params: params.commandParams,
        timeoutMs: params.timeoutMs,
        idempotencyKey: params.idempotencyKey ?? crypto.randomUUID(),
    }, { signal: params.signal });
    return raw && typeof raw === "object" && Object.hasOwn(raw, "payload")
        ? raw.payload
        : raw;
}
function createGatewayComputerTransport(gatewayOpts) {
    return {
        resolveNode: (query, signal) => resolveComputerNode(gatewayOpts, query, signal),
        invoke: (params) => invokeNodeCommand({ ...params, gatewayOpts }),
    };
}
function parseComputerActPayload(value) {
    if (typeof value !== "string") {
        return parseComputerActResult(value);
    }
    try {
        return parseComputerActResult(JSON.parse(value));
    }
    catch (error) {
        if (error instanceof Error && error.message.startsWith(COMPUTER_CONTRACT_MISMATCH)) {
            throw error;
        }
        throw new Error(`${COMPUTER_CONTRACT_MISMATCH}: computer.act returned invalid JSON`, {
            cause: error,
        });
    }
}
function computerActIdempotencyKey(params) {
    const stableScope = params.scope?.trim();
    const stableCallId = params.toolCallId.trim();
    if (!stableScope || !stableCallId) {
        // A call id is only unique inside its model response. Without a stable run
        // scope and provider/fallback id, avoid collapsing unrelated actions.
        return crypto.randomUUID();
    }
    const digest = crypto
        .createHash("sha256")
        .update(JSON.stringify([stableScope, stableCallId, COMPUTER_ACT_COMMAND]))
        .digest("hex");
    // `v1` versions this key's composition (scope + call id + command), not the
    // `computer.act` wire contract. Changing what goes into the digest needs a
    // new prefix so in-flight keys from an older node cannot collide.
    return `computer.act:v1:${digest}`;
}
function gatewayRequestDetails(err) {
    if (!(err instanceof Error) || err.name !== "GatewayClientRequestError") {
        return undefined;
    }
    const details = err.details;
    return isRecord(details) ? details : undefined;
}
function withComputerEnablementHint(err) {
    const message = formatErrorMessage(err);
    const reason = gatewayRequestDetails(err)?.reason;
    if (message.includes(DANGEROUS_DENY_HINT)) {
        return new Error(`${message} — remove ${COMPUTER_ACT_COMMAND} from gateway.nodes.commands.deny, then retry.`, { cause: err });
    }
    if (reason === "command not allowlisted" ||
        reason === "command not declared by node" ||
        reason === "node did not declare commands" ||
        message.includes(PLATFORM_ALLOWLIST_HINT)) {
        return new Error(`${message} — ${NOT_COMPUTER_CAPABLE_HINT}, then retry.`, { cause: err });
    }
    return err instanceof Error ? err : new Error(message);
}
function isDefinitiveComputerActRejection(err) {
    const details = gatewayRequestDetails(err);
    return (details?.nodeCommandDispatched === false ||
        (typeof details?.reason === "string" && DEFINITIVE_NODE_COMMAND_REASONS.has(details.reason)));
}
function isButtonAlreadyReleasedError(err) {
    return (err instanceof Error &&
        err.name === "GatewayClientRequestError" &&
        err.message.includes(BUTTON_NOT_HELD_HINT));
}
export class ComputerToolSession {
    options;
    selectedCapabilities;
    selectedCapabilityNodeId;
    observationState;
    computerState = { kind: "unbound" };
    heldButtonTarget;
    executionNodes = new Map();
    disposePromise;
    constructor(options) {
        this.options = options;
        options.registerRunCleanup?.((reason) => this.dispose(reason));
    }
    assertOpen() {
        if (this.disposePromise) {
            throw new Error("computer: execution is closed");
        }
    }
    bindNodeCapabilities(node) {
        const next = this.options.transport?.computerUse ?? node.computerUse;
        const changed = this.selectedCapabilityNodeId !== node.nodeId ||
            this.selectedCapabilities?.provider.generation !== next?.provider.generation;
        this.selectedCapabilityNodeId = node.nodeId;
        this.selectedCapabilities = next;
        this.options.onCapabilitiesChanged(next);
        if (changed) {
            this.observationState = undefined;
        }
    }
    setComputerState(next) {
        this.computerState = next;
        if (!this.options.contextEpoch) {
            return;
        }
        if (next.kind !== "frame") {
            delete this.options.contextEpoch.frameToolCallId;
            delete this.options.contextEpoch.frameImageIdentity;
        }
    }
    setTarget(target) {
        this.setComputerState({ kind: "target", target });
    }
    prepareScreenshotTarget(target) {
        const frame = this.computerState;
        const contextEpoch = this.options.contextEpoch;
        // Retain the visible frame only until replacement pixels are verified; failures clear it.
        if (contextEpoch?.frameImageIdentity &&
            frame.kind === "frame" &&
            frame.target.nodeId === target.nodeId &&
            frame.target.screenIndex === target.screenIndex &&
            frame.contextEpoch === contextEpoch.value) {
            return;
        }
        this.setTarget(target);
    }
    refreshUnchangedFrame(params) {
        const frame = this.computerState;
        const contextEpoch = this.options.contextEpoch;
        // Without context tracking, the earlier screenshot may already have been pruned.
        if (params.modelHasVision === false ||
            !contextEpoch?.frameImageIdentity ||
            contextEpoch.frameImageIdentity !== params.imageIdentity ||
            frame.kind !== "frame" ||
            frame.target.nodeId !== params.target.nodeId ||
            frame.target.screenIndex !== params.target.screenIndex ||
            frame.contextEpoch !== contextEpoch.value) {
            return undefined;
        }
        // Keep the model's original image/frame binding while refreshing the node's capture token.
        frame.displayFrameId = params.capture.displayFrameId;
        return frame;
    }
    bindDeliveredFrame(params) {
        if (params.modelHasVision === false || !params.imageIdentity) {
            this.setTarget(params.resolved.target);
            return;
        }
        this.computerState = {
            kind: "frame",
            target: params.resolved.target,
            id: params.frameId,
            displayFrameId: params.capture.displayFrameId,
            contextEpoch: this.options.contextEpoch?.value ?? 0,
        };
        if (this.options.contextEpoch) {
            this.options.contextEpoch.frameToolCallId = params.toolCallId;
            this.options.contextEpoch.frameImageIdentity = params.imageIdentity;
        }
    }
    recordObservation(resolved, result) {
        const observationId = result.observation?.observationId;
        if (observationId && resolved.capabilities) {
            this.observationState = {
                nodeId: resolved.target.nodeId,
                providerGeneration: resolved.capabilities.provider.generation,
                observationId,
            };
        }
    }
    async resolveTarget(params) {
        this.assertOpen();
        const transport = this.options.transport ?? createGatewayComputerTransport(params.gatewayOpts);
        const explicitNode = typeof params.input.node === "string" ? params.input.node : undefined;
        const explicitScreenIndex = (() => {
            if (params.input.screenIndex === undefined) {
                return undefined;
            }
            if (typeof params.input.screenIndex !== "number" ||
                !Number.isInteger(params.input.screenIndex) ||
                params.input.screenIndex < 0) {
                throw new Error("screenIndex must be a non-negative integer");
            }
            return params.input.screenIndex;
        })();
        const needsFrame = computerActionNeedsFrame(params.action, params.input);
        const priorTarget = this.computerState.kind === "unbound" ? undefined : this.computerState.target;
        const implicitTarget = this.heldButtonTarget ?? priorTarget;
        let nodeId;
        if (explicitNode === undefined && implicitTarget) {
            nodeId = implicitTarget.nodeId;
        }
        else {
            const node = await transport.resolveNode(explicitNode, params.signal);
            this.assertOpen();
            nodeId = node.nodeId;
            this.bindNodeCapabilities(node);
        }
        const capabilities = this.selectedCapabilityNodeId === nodeId ? this.selectedCapabilities : undefined;
        this.executionNodes.set(nodeId, transport);
        const advertisedActions = this.options.availableActions(capabilities?.actions ?? this.options.defaultActions);
        if (!advertisedActions.includes(params.action)) {
            throw new Error(`${COMPUTER_CONTRACT_MISMATCH}: node ${nodeId} does not advertise action ${params.action}`);
        }
        validateCapabilityBoundInput({
            action: params.action,
            input: params.input,
            nodeId,
            capabilities,
            observationState: this.observationState,
        });
        if (this.heldButtonTarget && nodeId !== this.heldButtonTarget.nodeId) {
            throw new Error(`computer: left button may still be held on node ${this.heldButtonTarget.nodeId}; ` +
                "release it before targeting another node");
        }
        if (this.heldButtonTarget &&
            explicitScreenIndex !== undefined &&
            explicitScreenIndex !== this.heldButtonTarget.screenIndex) {
            throw new Error(`computer: left button may still be held on screen ${this.heldButtonTarget.screenIndex}; ` +
                "release it before targeting another screen");
        }
        const targetForNode = priorTarget?.nodeId === nodeId ? priorTarget : undefined;
        const frame = this.computerState.kind === "frame" &&
            this.computerState.target.nodeId === nodeId &&
            this.computerState.contextEpoch === (this.options.contextEpoch?.value ?? 0)
            ? this.computerState
            : undefined;
        if (needsFrame && !frame) {
            throw new Error("computer: no screenshot of this node has been taken yet, so there is no display frame to " +
                "target. Take a `screenshot` first (of this node) before issuing coordinate actions.");
        }
        if (needsFrame &&
            explicitScreenIndex !== undefined &&
            explicitScreenIndex !== frame?.target.screenIndex) {
            throw new Error("computer: screenIndex does not match the most recent screenshot frame");
        }
        if (needsFrame && params.input.frameId !== frame?.id) {
            throw new Error("computer: frameId does not match the most recent screenshot result; take a new screenshot");
        }
        const screenIndex = explicitScreenIndex ??
            frame?.target.screenIndex ??
            this.heldButtonTarget?.screenIndex ??
            targetForNode?.screenIndex ??
            0;
        return { target: { nodeId, screenIndex }, frame, capabilities };
    }
    async captureScreenshot(resolved, refWidth, signal) {
        this.assertOpen();
        this.prepareScreenshotTarget(resolved.target);
        const commandParams = {
            executionId: this.options.executionId,
            screenIndex: resolved.target.screenIndex,
            maxWidth: refWidth,
            quality: SCREENSHOT_QUALITY,
            format: "jpeg",
        };
        try {
            const payload = await this.executionNodes.get(resolved.target.nodeId).invoke({
                nodeId: resolved.target.nodeId,
                command: SCREEN_SNAPSHOT_COMMAND,
                commandParams,
                signal,
            });
            const parsed = parseScreenSnapshotPayload(payload);
            if (!parsed.displayFrameId) {
                throw new Error("screen.snapshot response missing displayFrameId; update the node app before computer use");
            }
            return {
                base64: parsed.base64,
                displayFrameId: parsed.displayFrameId,
                mimeType: imageMimeFromFormat(parsed.format) ?? "image/jpeg",
                width: parsed.width,
                height: parsed.height,
            };
        }
        catch (error) {
            this.setTarget(resolved.target);
            throw error;
        }
    }
    async invokeComputerAct(params) {
        this.assertOpen();
        const durationMs = "durationMs" in params.wireParams && typeof params.wireParams.durationMs === "number"
            ? params.wireParams.durationMs
            : undefined;
        const invokeTimeoutMs = durationMs ? durationMs + 10000 : undefined;
        params.signal?.throwIfAborted();
        this.prepareScreenshotTarget(params.resolved.target);
        if (params.wireParams.action === "left_mouse_down") {
            this.heldButtonTarget = params.resolved.target;
        }
        let actResult;
        try {
            actResult = parseComputerActPayload(await this.executionNodes.get(params.resolved.target.nodeId).invoke({
                nodeId: params.resolved.target.nodeId,
                command: COMPUTER_ACT_COMMAND,
                commandParams: { ...params.wireParams },
                timeoutMs: invokeTimeoutMs,
                idempotencyKey: computerActIdempotencyKey({
                    scope: this.options.idempotencyScope,
                    toolCallId: params.toolCallId,
                }),
                signal: params.signal,
            }));
        }
        catch (err) {
            if (params.wireParams.action === "left_mouse_down" && isDefinitiveComputerActRejection(err)) {
                this.heldButtonTarget = undefined;
            }
            if (params.wireParams.action === "left_mouse_up" && isButtonAlreadyReleasedError(err)) {
                this.heldButtonTarget = undefined;
                actResult = { ok: true };
            }
            else {
                this.setTarget(params.resolved.target);
                throw withComputerEnablementHint(err);
            }
        }
        if (params.wireParams.action === "left_mouse_up") {
            this.heldButtonTarget = undefined;
        }
        return actResult;
    }
    async dispose(reason) {
        if (this.disposePromise) {
            return await this.disposePromise;
        }
        this.disposePromise = this.options
            .getOperationQueue()
            .catch(() => { })
            .then(async () => {
            const nodes = [...this.executionNodes.entries()];
            this.executionNodes.clear();
            const results = await Promise.allSettled(nodes.map(async ([nodeId, transport]) => {
                await transport.invoke({
                    nodeId,
                    command: COMPUTER_ACT_COMMAND,
                    commandParams: {
                        action: "__close_execution",
                        executionId: this.options.executionId,
                        reason,
                    },
                    idempotencyKey: `computer.close:${this.options.executionId}:${nodeId}`,
                });
            }));
            // Ordinary paired nodes can disconnect during best-effort cleanup.
            // A bound session owner must observe cleanup failure before acknowledging its turn.
            if (this.options.transport) {
                const failures = results.flatMap((result) => result.status === "rejected" ? [result.reason] : []);
                if (failures.length > 0) {
                    throw new AggregateError(failures, "computer: session desktop cleanup failed");
                }
            }
        });
        return await this.disposePromise;
    }
}
