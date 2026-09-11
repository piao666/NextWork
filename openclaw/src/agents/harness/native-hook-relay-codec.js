import { stableStringify } from "@openclaw/normalization-core";
import { normalizeToolPolicyName } from "../tool-policy.js";
import { codexNativeHookRelayResponseCodec } from "./native-hook-relay-response-codec.js";
import { isJsonObject, readOptionalBoolean, readOptionalNonEmptyString, shellQuoteArgs, } from "./native-hook-relay-utils.js";
const CODEX_NATIVE_HOOK_TOOL_NAME_ALIASES = {
    exec_command: "exec",
    write: "apply_patch",
    edit: "apply_patch",
    agent: "spawn_agent",
};
const nativeHookRelayProviderAdapters = {
    codex: {
        normalizeMetadata: normalizeCodexHookMetadata,
        readToolInput: readCodexToolInput,
        readToolResponse: readCodexToolResponse,
        ...codexNativeHookRelayResponseCodec,
        renderBeforeAgentFinalizeReviseResponse: (reason) => ({
            stdout: `${JSON.stringify({
                decision: "block",
                reason,
            })}\n`,
            stderr: "",
            exitCode: 0,
        }),
        renderBeforeAgentFinalizeStopResponse: (reason) => ({
            stdout: `${JSON.stringify({
                continue: false,
                ...(reason?.trim() ? { stopReason: reason.trim() } : {}),
            })}\n`,
            stderr: "",
            exitCode: 0,
        }),
    },
};
export function getNativeHookRelayProviderAdapter(provider) {
    return nativeHookRelayProviderAdapters[provider];
}
export function normalizeNativeHookInvocation(params) {
    const metadata = getNativeHookRelayProviderAdapter(params.registration.provider).normalizeMetadata(params.rawPayload);
    return {
        provider: params.registration.provider,
        relayId: params.registration.relayId,
        event: params.event,
        ...metadata,
        ...(params.registration.agentId ? { agentId: params.registration.agentId } : {}),
        sessionId: params.registration.sessionId,
        ...(params.registration.sessionKey ? { sessionKey: params.registration.sessionKey } : {}),
        runId: params.registration.runId,
        rawPayload: params.rawPayload,
        receivedAt: new Date().toISOString(),
    };
}
function normalizeCodexHookMetadata(rawPayload) {
    const payload = isJsonObject(rawPayload) ? rawPayload : {};
    const metadata = {};
    const nativeEventName = readOptionalNonEmptyString(payload.hook_event_name);
    if (nativeEventName) {
        metadata.nativeEventName = nativeEventName;
    }
    const cwd = readOptionalNonEmptyString(payload.cwd);
    if (cwd) {
        metadata.cwd = cwd;
    }
    const model = readOptionalNonEmptyString(payload.model);
    if (model) {
        metadata.model = model;
    }
    const turnId = readOptionalNonEmptyString(payload.turn_id);
    if (turnId) {
        metadata.turnId = turnId;
    }
    const transcriptPath = readOptionalNonEmptyString(payload.transcript_path);
    if (transcriptPath) {
        metadata.transcriptPath = transcriptPath;
    }
    const permissionMode = readOptionalNonEmptyString(payload.permission_mode);
    if (permissionMode) {
        metadata.permissionMode = permissionMode;
    }
    const stopHookActive = readOptionalBoolean(payload.stop_hook_active);
    if (stopHookActive !== undefined) {
        metadata.stopHookActive = stopHookActive;
    }
    const lastAssistantMessage = readOptionalNonEmptyString(payload.last_assistant_message);
    if (lastAssistantMessage) {
        metadata.lastAssistantMessage = lastAssistantMessage;
    }
    const toolName = readOptionalNonEmptyString(payload.tool_name);
    if (toolName) {
        metadata.toolName = toolName;
    }
    const toolUseId = readOptionalNonEmptyString(payload.tool_use_id);
    if (toolUseId) {
        metadata.toolUseId = toolUseId;
    }
    return metadata;
}
function readCodexToolInput(rawPayload) {
    const payload = isJsonObject(rawPayload) ? rawPayload : {};
    const toolInput = payload.tool_input;
    if (isJsonObject(toolInput)) {
        const toolName = readOptionalNonEmptyString(payload.tool_name);
        return normalizeCodexToolInput(normalizeNativeHookToolName(toolName), toolInput);
    }
    if (toolInput === undefined) {
        return {};
    }
    return { value: toolInput };
}
function normalizeCodexToolInput(toolName, toolInput) {
    const command = normalizeCodexCommand(toolInput.cmd);
    if (toolName !== "exec" || command === undefined) {
        return toolInput;
    }
    return {
        ...toolInput,
        command,
    };
}
function normalizeCodexCommand(value) {
    if (typeof value === "string") {
        return value;
    }
    if (Array.isArray(value) && value.every((part) => typeof part === "string")) {
        return shellQuoteArgs(value);
    }
    return undefined;
}
export function nativeHookRelayParamsWereRewritten(originalFingerprint, candidate) {
    if (candidate === undefined) {
        return false;
    }
    return stableStringify(candidate) !== originalFingerprint;
}
function readCodexToolResponse(rawPayload) {
    const payload = isJsonObject(rawPayload) ? rawPayload : {};
    return payload.tool_response;
}
export function readNativeHookRelayApprovalMode(rawPayload) {
    const payload = isJsonObject(rawPayload) ? rawPayload : {};
    return payload.openclaw_approval_mode === "report" ? "report" : undefined;
}
export function normalizeNativeHookToolName(toolName) {
    const normalized = normalizeToolPolicyName(toolName ?? "tool");
    return CODEX_NATIVE_HOOK_TOOL_NAME_ALIASES[normalized] ?? normalized;
}
