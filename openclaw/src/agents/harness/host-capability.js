import path from "node:path";
import { getActiveDiagnosticTraceContext } from "../../infra/diagnostic-trace-context.js";
import { prepareSystemRunMutableFileApproval } from "../../infra/system-run-approval-binding.js";
import { buildAgentHookContextChannelFields } from "../../plugins/hook-agent-context.js";
import { getPluginRuntimeGatewayRequestScope, withPluginRuntimeGatewayRequestScope, } from "../../plugins/runtime/gateway-request-scope.js";
import { getActiveSecretsRuntimeConfigSnapshot } from "../../secrets/runtime-state.js";
import { getAdmittedRunDelegatedAuthority, retainAdmittedRunBeforeToolCallRecovery, } from "../admitted-run-context.js";
import { copyAgentToolMetadata } from "../agent-tool-metadata.js";
import { bindAgentToolSourceExecutionGuard } from "../agent-tool-source-execution-guard.js";
import { wrapToolWithAbortSignal } from "../agent-tools.abort.js";
import { rewrapToolWithBeforeToolCallHook, runBeforeToolCallHook, } from "../agent-tools.before-tool-call.js";
import { createOpenClawCodingTools } from "../agent-tools.js";
import { createCronScheduledToolProjection } from "../exec-tool-target-pinning.js";
import { prepareGitHubToolEnvironment } from "../github-tool-identity.js";
import { attachInternalToolExecutionPreparer, getInternalToolExecutionPreparer, } from "../runtime/internal-hooks.js";
import { resolveToolLoopDetectionConfig } from "../tool-loop-detection-config.js";
import { createAdmittedGatewayToolCallerIdentity, withGatewayToolApprovalOwner, withGatewayToolCallerIdentity, wrapToolWithGatewayCallerIdentity, } from "../tools/gateway-caller-context.js";
import { callGatewayTool } from "../tools/gateway.js";
import { registerAgentHarnessScheduledToolProjectionCapability } from "./host-private-capabilities.js";
import { createSessionNodeInvocation } from "./node-execution-authority.js";
const MAX_NATIVE_OPERATION_CWD_BYTES = 4096;
const retainedBeforeToolCallRunners = new WeakMap();
/** Internal core-only lease for an already-created host policy callback. */
export function retainBeforeToolCallForNativeHookRelay(runBeforeToolCall) {
    return retainedBeforeToolCallRunners.get(runBeforeToolCall)?.();
}
function normalizeNativeOperationCwd(value, attemptCwd) {
    if (typeof value !== "string") {
        throw new Error("native operation cwd must be a string");
    }
    const normalized = value.trim();
    if (!normalized) {
        throw new Error("native operation cwd must not be empty");
    }
    if (Buffer.byteLength(normalized, "utf8") > MAX_NATIVE_OPERATION_CWD_BYTES) {
        throw new Error(`native operation cwd must not exceed ${MAX_NATIVE_OPERATION_CWD_BYTES} bytes`);
    }
    for (let index = 0; index < normalized.length; index += 1) {
        const code = normalized.charCodeAt(index);
        if (code < 32 || code === 127) {
            throw new Error("native operation cwd must not contain control characters");
        }
    }
    return path.resolve(attemptCwd ?? process.cwd(), normalized);
}
function freezeSnapshot(value, seen = new WeakSet()) {
    if (!value || typeof value !== "object" || seen.has(value)) {
        return value;
    }
    seen.add(value);
    for (const nested of Object.values(value)) {
        freezeSnapshot(nested, seen);
    }
    return Object.freeze(value);
}
function cloneSnapshot(value) {
    return freezeSnapshot(structuredClone(value));
}
function gateBoundTool(tool, assertActive) {
    const execute = tool.execute;
    const sourcePreparer = getInternalToolExecutionPreparer(tool);
    if (!execute && !sourcePreparer) {
        return tool;
    }
    const gated = {
        ...tool,
        ...(execute
            ? {
                execute: async (...args) => {
                    assertActive();
                    const result = await execute(...args);
                    assertActive();
                    return result;
                },
            }
            : {}),
    };
    copyAgentToolMetadata(tool, gated);
    if (sourcePreparer) {
        attachInternalToolExecutionPreparer(gated, async (preparationParams) => {
            assertActive();
            const prepared = await sourcePreparer(preparationParams);
            try {
                assertActive();
            }
            catch (error) {
                prepared.dispose();
                throw error;
            }
            if (prepared.kind === "immediate") {
                return prepared;
            }
            return {
                ...prepared,
                execute: async (onImplementationStart) => {
                    assertActive();
                    const result = await prepared.execute(onImplementationStart);
                    assertActive();
                    return result;
                },
            };
        });
    }
    return gated;
}
function createBoundCallerIdentity(params, receiptAuthority) {
    return createAdmittedGatewayToolCallerIdentity({
        admittedRunContext: params.admittedRunContext,
        receiptAuthority,
        agentId: params.agentId,
        sessionKey: params.sessionKey,
        turnSourceChannel: params.messageChannel ?? params.messageProvider,
        turnSourceTo: params.currentMessagingTarget ?? params.currentChannelId,
        turnSourceAccountId: params.agentAccountId,
        turnSourceThreadId: params.currentThreadTs,
    });
}
/** Creates a closure-bound capability before plugin invocation. */
export function createAgentHarnessHostCapabilities(params) {
    const attempt = params.attempt;
    // Capture the selected harness declaration before plugin code can mutate it.
    // Full must not cover other commands merely because the same plugin owns them.
    const requiredNodeCommands = new Set(params.requiredNodeCommands);
    const operationalRunInstance = attempt.admittedRunContext.operationalRunInstance;
    const delegatedAuthority = getAdmittedRunDelegatedAuthority(attempt.admittedRunContext);
    if (!delegatedAuthority) {
        throw new Error("agent harness host capability requires active admitted run authority");
    }
    let active = true;
    // Lexical closure must also fence work already past its entry guard. The
    // result guards below cover exact authority loss that does not use close().
    const capabilityAbortController = new AbortController();
    const callerIdentity = createBoundCallerIdentity(attempt, assertActive);
    function assertActive() {
        if (!active ||
            attempt.admittedRunContext.operationalRunInstance !== operationalRunInstance ||
            getAdmittedRunDelegatedAuthority(attempt.admittedRunContext) !== delegatedAuthority ||
            (callerIdentity?.gatewayContextResolver !== undefined &&
                callerIdentity.gatewayContextResolver() === undefined)) {
            throw new Error("agent harness host capability is no longer active");
        }
    }
    const requester = {
        ...((attempt.messageChannel ?? attempt.messageProvider)
            ? { channel: attempt.messageChannel ?? attempt.messageProvider ?? undefined }
            : {}),
        ...(attempt.agentAccountId ? { accountId: attempt.agentAccountId } : {}),
        ...(attempt.senderId ? { senderId: attempt.senderId } : {}),
        ...(attempt.senderIsOwner !== undefined ? { senderIsOwner: attempt.senderIsOwner } : {}),
        ...(attempt.memberRoleIds?.length
            ? { roleIds: Object.freeze([...attempt.memberRoleIds]) }
            : {}),
    };
    const config = attempt.config ? cloneSnapshot(attempt.config) : undefined;
    const skillsSnapshot = attempt.skillsSnapshot ? cloneSnapshot(attempt.skillsSnapshot) : undefined;
    const preparedRunEnvironment = prepareGitHubToolEnvironment({
        config: config ?? {},
        sourceConfig: getActiveSecretsRuntimeConfigSnapshot()?.sourceConfig,
        agentId: attempt.agentId ?? "main",
    });
    const skillUsagePaths = attempt.sandbox?.skillUsagePaths
        ? cloneSnapshot(attempt.sandbox.skillUsagePaths)
        : undefined;
    const hookContext = Object.freeze({
        ...(attempt.agentId ? { agentId: attempt.agentId } : {}),
        ...(config ? { config } : {}),
        ...(attempt.cwd ? { cwd: attempt.cwd } : {}),
        ...(attempt.workspaceDir ? { workspaceDir: attempt.workspaceDir } : {}),
        ...(attempt.sessionKey ? { sessionKey: attempt.sessionKey } : {}),
        ...(attempt.sessionId ? { sessionId: attempt.sessionId } : {}),
        runId: attempt.runId,
        ...buildAgentHookContextChannelFields(attempt),
        ...(Object.keys(requester).length > 0 ? { requester: Object.freeze(requester) } : {}),
        ...(getActiveDiagnosticTraceContext() ? { trace: getActiveDiagnosticTraceContext() } : {}),
        ...(skillsSnapshot ? { skillsSnapshot } : {}),
        ...(skillUsagePaths ? { skillUsagePaths } : {}),
        ...(attempt.onToolOutcome ? { onToolOutcome: attempt.onToolOutcome } : {}),
        ...(attempt.allocateToolOutcomeOrdinal
            ? { allocateToolOutcomeOrdinal: attempt.allocateToolOutcomeOrdinal }
            : {}),
        ...(attempt.sandbox?.enabled &&
            attempt.sandbox.workspaceAccess === "rw" &&
            attempt.sandbox.fsBridge
            ? {
                sandbox: Object.freeze({
                    root: attempt.sandbox.workspaceDir,
                    bridge: attempt.sandbox.fsBridge,
                }),
            }
            : {}),
        loopDetection: cloneSnapshot(resolveToolLoopDetectionConfig({
            cfg: config,
            agentId: attempt.agentId,
        })),
        trigger: attempt.trigger,
        approvalReviewerDeviceId: attempt.approvalReviewerDeviceId,
        turnSourceChannel: attempt.messageChannel ?? attempt.messageProvider,
        turnSourceTo: attempt.currentMessagingTarget ?? attempt.currentChannelId,
        turnSourceAccountId: attempt.agentAccountId,
        turnSourceThreadId: attempt.currentThreadTs,
    });
    const withCaller = async (run) => await withGatewayToolCallerIdentity(callerIdentity, run);
    const runBeforeToolCallWithAssertion = async (assertCurrent, { nativeOperation, approvalMode, ...request }) => {
        assertCurrent();
        const hostApprovalMode = approvalMode === "defer" ? "defer" : "request";
        const actionCwd = nativeOperation?.cwd !== undefined
            ? normalizeNativeOperationCwd(nativeOperation.cwd, hookContext.cwd)
            : undefined;
        const actionHookContext = actionCwd
            ? Object.freeze({ ...hookContext, cwd: actionCwd })
            : hookContext;
        const result = await runBeforeToolCallHook({
            ...request,
            approvalMode: hostApprovalMode,
            ctx: actionHookContext,
        });
        assertCurrent();
        return result;
    };
    const runBeforeToolCall = async (request) => await withCaller(async () => await runBeforeToolCallWithAssertion(assertActive, request));
    retainedBeforeToolCallRunners.set(runBeforeToolCall, () => {
        const recovery = retainAdmittedRunBeforeToolCallRecovery(attempt.admittedRunContext);
        if (!recovery) {
            return undefined;
        }
        const assertRecoveryActive = () => {
            if (attempt.abortSignal?.aborted ||
                attempt.admittedRunContext.operationalRunInstance !== operationalRunInstance ||
                (callerIdentity?.gatewayContextResolver !== undefined &&
                    callerIdentity.gatewayContextResolver() === undefined)) {
                throw new Error("agent harness retained host policy is no longer active");
            }
            recovery.assertActive();
        };
        return Object.freeze({
            assertActive: assertRecoveryActive,
            release: recovery.release,
            runBeforeToolCall: async (request) => await runBeforeToolCallWithAssertion(assertRecoveryActive, request),
        });
    });
    const trajectoryRecorder = attempt.trajectoryRecorder;
    const scheduledToolSources = new WeakMap();
    const bindToolSurface = (tools, options) => {
        assertActive();
        const boundAbortSignal = attempt.abortSignal
            ? AbortSignal.any([attempt.abortSignal, capabilityAbortController.signal])
            : capabilityAbortController.signal;
        const bindingCwd = options?.cwd !== undefined
            ? normalizeNativeOperationCwd(options.cwd, hookContext.cwd)
            : undefined;
        const bindingHookContext = bindingCwd
            ? Object.freeze({ ...hookContext, cwd: bindingCwd })
            : hookContext;
        return tools
            .map((tool) => bindAgentToolSourceExecutionGuard(tool, assertActive))
            .map((tool) => rewrapToolWithBeforeToolCallHook(tool, bindingHookContext))
            .map((tool) => callerIdentity ? wrapToolWithGatewayCallerIdentity(tool, callerIdentity) : tool)
            .map((tool) => wrapToolWithAbortSignal(tool, boundAbortSignal))
            .map((tool) => gateBoundTool(tool, assertActive));
    };
    const capabilities = Object.freeze({
        kind: "agent-harness-host-capability",
        version: 1,
        assertActive,
        ...(trajectoryRecorder
            ? {
                trajectory: Object.freeze({
                    recordEvent: (type, data) => {
                        assertActive();
                        trajectoryRecorder.recordEvent(type, data);
                    },
                    flush: async () => {
                        assertActive();
                        await trajectoryRecorder.flush();
                        assertActive();
                    },
                }),
            }
            : {}),
        preparedEnvironment: () => {
            assertActive();
            return Object.freeze({
                credentialScrubEnv: Object.freeze({ ...preparedRunEnvironment.credentialScrubEnv }),
                localIdentityEnv: Object.freeze({ ...preparedRunEnvironment.localIdentityEnv }),
                managedLocalIdentity: preparedRunEnvironment.managedLocalIdentity,
            });
        },
        bindToolSurface,
        createToolSurface: (options, bindingOptions) => {
            assertActive();
            const tools = bindToolSurface(createOpenClawCodingTools({ ...options, operationalRunInstance }), bindingOptions);
            for (const tool of tools) {
                if (tool.name === "exec" || tool.name === "process") {
                    scheduledToolSources.set(tool, Object.freeze({ targetTool: tool.name, execute: tool.execute }));
                }
            }
            return tools;
        },
        prepareMutableFileApproval: async (request) => {
            assertActive();
            const prepared = await prepareSystemRunMutableFileApproval(request);
            assertActive();
            if (!prepared.ok) {
                return prepared;
            }
            return Object.freeze({
                ok: true,
                requiresOneShot: prepared.requiresOneShot,
                revalidate: async () => {
                    assertActive();
                    const current = await prepared.revalidate();
                    assertActive();
                    return current;
                },
            });
        },
        runBeforeToolCall,
        requestApproval: async (request) => {
            assertActive();
            const result = await withCaller(async () => await withGatewayToolApprovalOwner(params.pluginId, async () => await callGatewayTool("plugin.approval.request", { timeoutMs: request.transportTimeoutMs ?? request.timeoutMs }, {
                title: request.title,
                description: request.description,
                severity: request.severity,
                toolName: request.toolName,
                toolCallId: request.toolCallId,
                timeoutMs: request.timeoutMs,
                twoPhase: true,
                ...(request.allowedDecisions
                    ? { allowedDecisions: request.allowedDecisions }
                    : {}),
            }, { expectFinal: false, requireAgentRuntimeIdentity: true })));
            // Gateway approval calls may outlive their owning attempt. A late
            // request result must not escape after exact authority has closed.
            assertActive();
            return result;
        },
        waitForApproval: async (request) => {
            assertActive();
            const result = await withCaller(async () => await callGatewayTool("plugin.approval.waitDecision", { timeoutMs: request.transportTimeoutMs ?? request.timeoutMs }, { id: request.approvalId }, { signal: request.signal }));
            // An allowed decision is useful only while this exact admitted owner is
            // still live; fail closed if closure raced the awaited Gateway result.
            assertActive();
            if (result?.id !== request.approvalId) {
                return undefined;
            }
            return {
                decision: result.decision,
                terminalReason: result.terminalReason,
            };
        },
    });
    registerAgentHarnessScheduledToolProjectionCapability({
        hostCapabilities: capabilities,
        ownerPluginId: params.pluginId,
        create: (sourceTool, projection) => {
            assertActive();
            const source = scheduledToolSources.get(sourceTool);
            if (!source ||
                sourceTool.name !== source.targetTool ||
                sourceTool.execute !== source.execute) {
                throw new Error("scheduled tool projection source was not created by this host capability");
            }
            return createCronScheduledToolProjection(sourceTool, assertActive, source.targetTool, projection);
        },
    });
    return {
        capabilities,
        runWithScope: (run) => withPluginRuntimeGatewayRequestScope({
            isWebchatConnect: () => false,
            ...getPluginRuntimeGatewayRequestScope(),
            invokeWithSessionNodeAuthority: createSessionNodeInvocation(attempt, params.pluginId, requiredNodeCommands, assertActive, attempt.abortSignal
                ? AbortSignal.any([attempt.abortSignal, capabilityAbortController.signal])
                : capabilityAbortController.signal),
        }, run),
        close: () => {
            if (!active) {
                return;
            }
            active = false;
            capabilityAbortController.abort();
        },
    };
}
