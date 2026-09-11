import path from "node:path";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { Value } from "typebox/value";
import { GATEWAY_CLIENT_IDS, GATEWAY_CLIENT_MODES, } from "../../packages/gateway-protocol/src/client-info.js";
import { SessionPermissionModeSchema, } from "../../packages/gateway-protocol/src/schema/sessions-row.js";
import { WorkerConnectRequestFrameSchema, WorkerTranscriptMessageSchema, WorkerTranscriptUserMessageSchema, WORKER_PROTOCOL_MAX_IDENTIFIER_LENGTH, } from "../../packages/gateway-protocol/src/schema/worker-admission.js";
import { WORKER_INFERENCE_MAX_CONTEXT_MESSAGES, WorkerInferenceModelRefSchema, WorkerInferenceOptionsSchema, } from "../../packages/gateway-protocol/src/schema/worker-inference.js";
import { PROTOCOL_VERSION } from "../../packages/gateway-protocol/src/version.js";
import { ComputerUseCapabilityDescriptorSchema, } from "../plugins/computer-use-contract.js";
import { hasExactOwnKeys } from "./protocol-record.js";
import { isWorkerToolName } from "./tool-authority.js";
import { isWorkerTranscriptMessageFrameSafe } from "./transcript-message.js";
import { parseWorkerConnectionEndpoint, } from "./worker-connection-endpoint.js";
const LAUNCH_VERSION = 4;
function isIdentifier(value) {
    return (typeof value === "string" &&
        value.trim() === value &&
        value.length > 0 &&
        value.length <= WORKER_PROTOCOL_MAX_IDENTIFIER_LENGTH);
}
function isSafeSequence(value, minimum) {
    return Number.isSafeInteger(value) && typeof value === "number" && value >= minimum;
}
function isAbsoluteHostPath(value) {
    return path.posix.isAbsolute(value) || path.win32.isAbsolute(value);
}
function isInferenceOptions(value) {
    return Value.Check(WorkerInferenceOptionsSchema, value);
}
function parseToolAuthority(value) {
    if (!isRecord(value) ||
        !hasExactOwnKeys(value, ["allowedToolNames"]) ||
        !Array.isArray(value.allowedToolNames) ||
        !value.allowedToolNames.every(isWorkerToolName) ||
        new Set(value.allowedToolNames).size !== value.allowedToolNames.length) {
        return undefined;
    }
    return { allowedToolNames: [...value.allowedToolNames] };
}
function parseBrowserLaunchDescriptor(value) {
    if (!isRecord(value) ||
        !hasExactOwnKeys(value, ["cdpUrl", "launcherPath"]) ||
        typeof value.cdpUrl !== "string" ||
        typeof value.launcherPath !== "string" ||
        !isAbsoluteHostPath(value.launcherPath)) {
        return undefined;
    }
    let cdpUrl;
    try {
        cdpUrl = new URL(value.cdpUrl);
    }
    catch {
        return undefined;
    }
    const port = Number(cdpUrl.port);
    if (cdpUrl.protocol !== "http:" ||
        cdpUrl.hostname !== "127.0.0.1" ||
        cdpUrl.username !== "" ||
        cdpUrl.password !== "" ||
        cdpUrl.port === "" ||
        !Number.isInteger(port) ||
        port < 1 ||
        port > 65535 ||
        cdpUrl.pathname !== "/" ||
        cdpUrl.search !== "" ||
        cdpUrl.hash !== "") {
        return undefined;
    }
    return {
        cdpUrl: value.cdpUrl,
        launcherPath: value.launcherPath,
    };
}
function parseAssignment(value) {
    if (!isRecord(value) ||
        !hasExactOwnKeys(value, [
            "agentId",
            "runId",
            "operationalRunInstance",
            "agentRuntimeIdentityToken",
            "turnId",
            "prompt",
            "suppressPromptTranscript",
            "workspaceDir",
            "modelRef",
            "inferenceOptions",
            "initialMessages",
            "transcript",
            "liveEvents",
            "toolAuthority",
        ], ["systemPrompt", "browser", "computer", "permissionMode", "workerContainmentRoot"])) {
        return undefined;
    }
    const hasPermissionMode = Object.hasOwn(value, "permissionMode");
    const hasContainmentRoot = Object.hasOwn(value, "workerContainmentRoot");
    if (hasPermissionMode !== hasContainmentRoot ||
        (hasPermissionMode &&
            (!Value.Check(SessionPermissionModeSchema, value.permissionMode) ||
                typeof value.workerContainmentRoot !== "string" ||
                !isIdentifier(value.workerContainmentRoot) ||
                !isAbsoluteHostPath(value.workerContainmentRoot)))) {
        return undefined;
    }
    if (!isIdentifier(value.agentId) ||
        !isIdentifier(value.runId) ||
        !isRecord(value.operationalRunInstance) ||
        !isIdentifier(value.operationalRunInstance.instanceId) ||
        value.operationalRunInstance.runId !== value.runId ||
        typeof value.agentRuntimeIdentityToken !== "string" ||
        value.agentRuntimeIdentityToken.length < 1 ||
        value.agentRuntimeIdentityToken.length > 16384 ||
        !isIdentifier(value.turnId) ||
        !(typeof value.prompt === "string" ||
            Value.Check(WorkerTranscriptUserMessageSchema, {
                role: "user",
                content: value.prompt,
                timestamp: 0,
            })) ||
        typeof value.suppressPromptTranscript !== "boolean" ||
        !isIdentifier(value.workspaceDir) ||
        !isAbsoluteHostPath(value.workspaceDir) ||
        (value.systemPrompt !== undefined && typeof value.systemPrompt !== "string") ||
        !Array.isArray(value.initialMessages) ||
        value.initialMessages.length > WORKER_INFERENCE_MAX_CONTEXT_MESSAGES ||
        !value.initialMessages.every((message) => Value.Check(WorkerTranscriptMessageSchema, message))) {
        return undefined;
    }
    const toolAuthority = parseToolAuthority(value.toolAuthority);
    if (!toolAuthority) {
        return undefined;
    }
    const browser = value.browser === undefined ? undefined : parseBrowserLaunchDescriptor(value.browser);
    if (value.browser !== undefined && !browser) {
        return undefined;
    }
    if (toolAuthority.allowedToolNames.includes("computer") !== (value.computer !== undefined) ||
        (value.computer !== undefined &&
            (!isRecord(value.computer) ||
                !hasExactOwnKeys(value.computer, ["nodeId", "computerUse"]) ||
                !isIdentifier(value.computer.nodeId) ||
                !Value.Check(ComputerUseCapabilityDescriptorSchema, value.computer.computerUse)))) {
        return undefined;
    }
    if (!Value.Check(WorkerInferenceModelRefSchema, value.modelRef) ||
        !isInferenceOptions(value.inferenceOptions)) {
        return undefined;
    }
    if (!isRecord(value.transcript) ||
        !hasExactOwnKeys(value.transcript, ["baseLeafId", "nextSeq"]) ||
        (value.transcript.baseLeafId !== null && !isIdentifier(value.transcript.baseLeafId)) ||
        !isSafeSequence(value.transcript.nextSeq, 1)) {
        return undefined;
    }
    if (!isRecord(value.liveEvents) ||
        !hasExactOwnKeys(value.liveEvents, ["ackedSeq", "nextSeq"]) ||
        !isSafeSequence(value.liveEvents.ackedSeq, 0) ||
        !isSafeSequence(value.liveEvents.nextSeq, 1) ||
        value.liveEvents.nextSeq !== value.liveEvents.ackedSeq + 1) {
        return undefined;
    }
    return {
        ...value,
        operationalRunInstance: Object.freeze({
            instanceId: value.operationalRunInstance.instanceId,
            runId: value.runId,
        }),
        toolAuthority,
        ...(browser ? { browser } : {}),
    };
}
export function buildWorkerConnectParams(descriptor) {
    return {
        minProtocol: PROTOCOL_VERSION,
        maxProtocol: PROTOCOL_VERSION,
        client: {
            id: GATEWAY_CLIENT_IDS.WORKER,
            version: descriptor.admission.handshake.openclawVersion,
            platform: process.platform,
            mode: GATEWAY_CLIENT_MODES.WORKER,
        },
        role: "worker",
        admission: {
            ...descriptor.admission,
            runId: descriptor.assignment.runId,
        },
    };
}
function validateWorkerLaunchPlan(candidate) {
    const frame = {
        type: "req",
        id: "launch-validation",
        method: "connect",
        params: buildWorkerConnectParams(candidate),
    };
    if (!Value.Check(WorkerConnectRequestFrameSchema, frame) ||
        candidate.admission.sessionId === null ||
        candidate.admission.ownerEpoch < 1 ||
        !isWorkerTranscriptMessageFrameSafe({
            role: "user",
            content: typeof candidate.assignment.prompt === "string"
                ? [{ type: "text", text: candidate.assignment.prompt }]
                : candidate.assignment.prompt,
            timestamp: Number.MAX_SAFE_INTEGER,
        })) {
        throw new Error("invalid worker launch descriptor");
    }
    return candidate;
}
export function parseWorkerLaunchPlan(value) {
    if (!isRecord(value) ||
        !hasExactOwnKeys(value, ["version", "admission", "assignment"]) ||
        value.version !== LAUNCH_VERSION) {
        throw new Error("invalid worker launch descriptor");
    }
    const assignment = parseAssignment(value.assignment);
    if (!assignment || !isRecord(value.admission)) {
        throw new Error("invalid worker launch descriptor");
    }
    return validateWorkerLaunchPlan({
        version: LAUNCH_VERSION,
        admission: value.admission,
        assignment,
    });
}
export function completeWorkerLaunchDescriptor(plan, connectionEndpoint) {
    const parsedPlan = parseWorkerLaunchPlan(plan);
    const parsedEndpoint = parseWorkerConnectionEndpoint(connectionEndpoint);
    if (!parsedEndpoint) {
        throw new Error("invalid worker launch descriptor");
    }
    return { ...parsedPlan, connectionEndpoint: parsedEndpoint };
}
export function parseWorkerLaunchDescriptor(value) {
    if (!isRecord(value) ||
        !hasExactOwnKeys(value, ["version", "connectionEndpoint", "admission", "assignment"])) {
        throw new Error("invalid worker launch descriptor");
    }
    return completeWorkerLaunchDescriptor({
        version: value.version,
        admission: value.admission,
        assignment: value.assignment,
    }, value.connectionEndpoint);
}
