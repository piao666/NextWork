import { HEARTBEAT_RESPONSE_TOOL_NAME } from "../auto-reply/heartbeat-tool-response.js";
import { messageToolOwnsVisibleReply } from "../auto-reply/source-reply-delivery-mode.js";
import { resolveEventSessionRoutingPolicy } from "../infra/event-session-routing.js";
import { applyExecPolicyLayer } from "../infra/exec-policy.js";
import { mergeGatewayAgentCliPath } from "../infra/openclaw-cli-shim.js";
import { logWarn } from "../logger.js";
import { appendRuntimePluginToolGrant } from "../plugins/tool-grant-allowlist.js";
import { getPluginToolMeta } from "../plugins/tool-metadata.js";
import { getActiveSecretsRuntimeConfigSnapshot } from "../secrets/runtime-state.js";
import { GATEWAY_OWNER_ONLY_CORE_TOOLS } from "../security/dangerous-tools.js";
import { resolveGatewayMessageChannel } from "../utils/message-channel.js";
import { bindAssembledAgentToolActionDescriptor, copyAgentToolMetadata, } from "./agent-tool-metadata.js";
import { finalizeAgentTools } from "./agent-tools.finalize.js";
import { filterToolsByMessageProvider } from "./agent-tools.message-provider-policy.js";
import { wrapToolMemoryFlushAppendOnlyWrite, } from "./agent-tools.read.js";
import { getActiveAgentRingZeroTools, mergeAgentRingZeroTools, } from "./agent-tools.ring-zero-context.js";
import { isApplyPatchAllowedForModel } from "./apply-patch-model-policy.js";
import { resolveProcessToolScopeKey } from "./bash-process-scope.js";
import { listChannelAgentTools } from "./channel-tools.js";
import { shouldSuppressManagedWebSearchTool } from "./codex-native-web-search.js";
import { resolveConversationCapabilityProfile, } from "./conversation-capability-profile.js";
import { buildConversationToolPolicyPipelineSteps, projectConversationToolNames, resolveConversationToolPolicies, } from "./conversation-tool-policy-pipeline.js";
import { createCoreCodingTools } from "./core-coding-tools.js";
import { bindActiveCronCreatorAuthorityResolver } from "./cron-creator-authority-context.js";
import { applyDelegationCapability } from "./delegation-capability.js";
import { pinExecToolTarget } from "./exec-tool-target-pinning.js";
import { prepareGitHubToolEnvironment } from "./github-tool-identity.js";
import { resolveImageSanitizationLimits } from "./image-sanitization.js";
import { resolveExecToolConfig } from "./lazy-exec-tool.js";
import { filterLocalModelLeanTools, resolveLocalModelLeanPreserveToolNames, } from "./local-model-lean.js";
import { createMemoryWriteProvenanceObserver } from "./memory-write-provenance.js";
import { resolveOpenClawPluginToolsForOptions } from "./openclaw-plugin-tools.js";
import { createOpenClawTools, filterToolsByClientCaps } from "./openclaw-tools.js";
import { resolveScheduledToolCallerContext, } from "./scheduled-tool-policy.js";
import { resolveSessionPermissionCoreToolPolicy, resolveSessionPermissionExecPolicy, } from "./session-permission-exec-mode.js";
import { resolveSessionPlacementComputer } from "./session-placement-computer.js";
import { createCodingTools, createEditTool, createReadTool, createWriteTool, } from "./sessions/index.js";
import { resolveToolFsConfig } from "./tool-fs-policy.js";
import { resolveToolLoopDetectionConfig } from "./tool-loop-detection-config.js";
import { buildDeclaredToolAllowlistContext } from "./tool-policy-declared-context.js";
import { applyToolPolicyPipeline } from "./tool-policy-pipeline.js";
import { expandToolGroups, hasRestrictiveAllowPolicy, normalizeToolPolicyName, replaceWithEffectiveToolAllowlist, } from "./tool-policy.js";
import { createToolSearchTools, resolveToolSearchConfig, TOOL_CALL_RAW_TOOL_NAME, TOOL_DESCRIBE_RAW_TOOL_NAME, TOOL_SEARCH_CODE_MODE_TOOL_NAME, TOOL_SEARCH_RAW_TOOL_NAME, } from "./tool-search.js";
import { AUTOMATIONS_TOOL_NAME } from "./tools/automations-tool-name.js";
import { replaceWithEffectiveCronCreatorToolAllowlist, } from "./tools/cron-tool.js";
import { wrapToolWithGatewayCallerIdentity } from "./tools/gateway-caller-context.js";
const MEMORY_FLUSH_ALLOWED_TOOL_NAMES = new Set(["read", "write"]);
function applyModelProviderToolPolicy(toolsInput, params) {
    let tools = toolsInput;
    tools = filterLocalModelLeanTools({
        tools,
        config: params?.config,
        agentId: params?.agentId,
        sessionKey: params?.sessionKey,
        preserveToolNames: params?.localModelLeanPreserveToolNames ?? params?.runtimeToolAllowlist,
    });
    if (params?.suppressManagedWebSearch !== false &&
        shouldSuppressManagedWebSearchTool({
            config: params?.config,
            modelProvider: params?.modelProvider,
            modelApi: params?.modelApi,
            modelId: params?.modelId,
            agentId: params?.agentId,
            sessionKey: params?.sessionKey,
            agentDir: params?.agentDir,
        })) {
        return tools.filter((tool) => tool.name !== "web_search");
    }
    return tools;
}
export { resolveToolLoopDetectionConfig } from "./tool-loop-detection-config.js";
function createOpenClawCodingToolsInternal(options) {
    const sandbox = options?.sandbox?.enabled ? options.sandbox : undefined;
    const isMemoryFlushRun = options?.trigger === "memory";
    if (isMemoryFlushRun && !options?.memoryFlushWritePath) {
        throw new Error("memoryFlushWritePath required for memory-triggered tool runs");
    }
    const memoryFlushWritePath = isMemoryFlushRun ? options.memoryFlushWritePath : undefined;
    const cronSelfRemoveOnlyJobId = options?.trigger === "cron" && options.jobId?.trim() ? options.jobId.trim() : undefined;
    // Prefer the already-resolved sandbox context policy. Recomputing from
    // sessionKey/config can lose the real sandbox agent when callers pass a
    // legacy alias like `main` instead of an agent session key.
    const capabilityProfile = options?.conversationCapabilityProfile ??
        resolveConversationCapabilityProfile({
            config: options?.config,
            sessionKey: options?.sessionKey,
            runSessionKey: options?.runSessionKey,
            sessionId: options?.sessionId,
            runId: options?.runId,
            agentId: options?.agentId,
            agentDir: options?.agentDir,
            agentAccountId: options?.agentAccountId,
            messageProvider: options?.messageProvider,
            messageChannel: options?.messageChannel,
            chatType: options?.chatType,
            messageTo: options?.messageTo,
            messageThreadId: options?.messageThreadId,
            conversationToolPolicy: options?.conversationToolPolicy,
            currentChannelId: options?.currentChannelId,
            currentMessagingTarget: options?.currentMessagingTarget,
            currentThreadTs: options?.currentThreadTs,
            currentMessageId: options?.currentMessageId,
            groupId: options?.groupId,
            groupChannel: options?.groupChannel,
            groupSpace: options?.groupSpace,
            memberRoleIds: options?.memberRoleIds,
            spawnedBy: options?.spawnedBy,
            senderId: options?.senderId,
            senderName: options?.senderName,
            senderUsername: options?.senderUsername,
            senderE164: options?.senderE164,
            senderIsOwner: options?.senderIsOwner,
            modelProvider: options?.modelProvider,
            modelId: options?.modelId,
            modelApi: options?.modelApi,
            modelContextWindowTokens: options?.modelContextWindowTokens,
            modelHasVision: options?.modelHasVision,
            workspaceDir: options?.workspaceDir,
            cwd: options?.cwd,
            spawnWorkspaceDir: options?.spawnWorkspaceDir,
            skillsSnapshot: options?.skillsSnapshot,
            sandboxToolPolicy: sandbox?.tools,
            runtimeToolAllowlist: options?.runtimeToolAllowlist,
            inheritRuntimeToolAllowlist: options?.inheritRuntimeToolAllowlist,
            inputProvenance: options?.inputProvenance,
            trustedInternalHandoff: options?.trustedInternalHandoff,
            scheduledToolPolicy: options?.scheduledToolPolicy,
            pluginMetadataSnapshot: options?.preparedModelRuntime?.metadataSnapshot,
        });
    const { agentId, runtimePluginToolGrant } = capabilityProfile.policy;
    const enableHeartbeatTool = options?.enableHeartbeatTool === true ||
        (options?.trigger === "heartbeat" &&
            options?.config?.messages?.visibleReplies === "message_tool");
    const forceHeartbeatTool = options?.forceHeartbeatTool === true || enableHeartbeatTool;
    const toolSearchConfig = resolveToolSearchConfig(options?.config);
    const toolSearchControlsEnabled = options?.includeToolSearchControls === true && toolSearchConfig.enabled;
    const toolSearchControlAllowlist = toolSearchControlsEnabled
        ? [
            TOOL_SEARCH_CODE_MODE_TOOL_NAME,
            TOOL_SEARCH_RAW_TOOL_NAME,
            TOOL_DESCRIBE_RAW_TOOL_NAME,
            TOOL_CALL_RAW_TOOL_NAME,
        ]
        : [];
    const runtimeToolAllowlistIncludesMessage = expandToolGroups(options?.runtimeToolAllowlist ?? []).some((toolName) => {
        const normalized = normalizeToolPolicyName(toolName);
        return normalized === "*" || normalized === "message";
    });
    // The verified requester profile owns completion authority; its delivery grant
    // stays source-bound even when parent tools remain available to the turn.
    const sourceReplyOnly = capabilityProfile.policy.requesterPolicySource === "completion-handoff" &&
        options?.sourceReplyDeliveryMode === "message_tool_only";
    const localModelLeanPreserveToolNames = resolveLocalModelLeanPreserveToolNames({
        toolNames: capabilityProfile.policy.explicitToolOverrideAllowlist,
        forceMessageTool: options?.forceMessageTool,
        sourceReplyDeliveryMode: options?.sourceReplyDeliveryMode,
    });
    const runtimeProfileAlsoAllow = [
        ...(options && messageToolOwnsVisibleReply(options) ? ["message"] : []),
        ...(runtimeToolAllowlistIncludesMessage ? ["message"] : []),
        ...(forceHeartbeatTool ? [HEARTBEAT_RESPONSE_TOOL_NAME] : []),
        ...toolSearchControlAllowlist,
    ];
    const conversationToolPolicies = resolveConversationToolPolicies({
        capabilityProfile,
        additionalProfileAllow: runtimeProfileAlsoAllow,
        additionalPolicyAllow: toolSearchControlAllowlist,
    });
    const sandboxWorkspaceMediaReadAllowed = projectConversationToolNames({
        capabilityProfile,
        toolNames: ["read"],
        warn: () => undefined,
    }).length === 1;
    // Prefer sessionKey for process isolation scope to prevent cross-session process visibility/killing.
    // Fallback to agentId if no sessionKey is available (e.g. legacy or global contexts).
    const scopeKey = resolveProcessToolScopeKey({
        scopeKey: options?.exec?.scopeKey,
        sessionKey: options?.sessionKey,
        sessionId: options?.sessionId,
        agentId,
    });
    options?.recordToolPrepStage?.("tool-policy");
    const execConfig = resolveExecToolConfig({ cfg: options?.config, agentId });
    const execRuntimeConfig = options?.exec?.config ?? options?.config;
    const preparedRunEnvironment = execRuntimeConfig && agentId
        ? prepareGitHubToolEnvironment({
            config: execRuntimeConfig,
            sourceConfig: getActiveSecretsRuntimeConfigSnapshot()?.sourceConfig,
            agentId,
        })
        : undefined;
    const fsConfig = resolveToolFsConfig({ cfg: options?.config, agentId });
    const sessionPermissionPolicy = options?.sessionPermissionPolicy;
    const sessionCoreToolPolicy = sessionPermissionPolicy
        ? resolveSessionPermissionCoreToolPolicy(sessionPermissionPolicy)
        : undefined;
    const sandboxRoot = sandbox?.workspaceDir;
    const sandboxFsBridge = sandbox?.fsBridge;
    const allowWorkspaceWrites = sandbox?.workspaceAccess !== "ro";
    const workspaceRoot = capabilityProfile.workspace.workspaceRoot;
    const runtimeRoot = capabilityProfile.workspace.runtimeRoot;
    const codingRoot = sandboxRoot ?? runtimeRoot;
    const containmentRoot = sandboxRoot ?? sessionPermissionPolicy?.root ?? codingRoot;
    const memoryFlushWriteRoot = sandboxRoot ?? workspaceRoot;
    const memoryWriteProvenance = createMemoryWriteProvenanceObserver({
        mutationRoot: sandboxRoot ?? workspaceRoot,
        workspaceDir: workspaceRoot,
        resolveOriginClass: () => options?.senderIsOwner === false || options?.isTurnTainted?.() === true
            ? "untrusted"
            : "agent",
        sessionId: options?.sessionId,
        sessionKey: options?.runSessionKey ?? options?.sessionKey,
    });
    const includeCoreTools = options?.includeCoreTools !== false;
    const toolConstructionPlan = options?.toolConstructionPlan ?? {
        includeBaseCodingTools: includeCoreTools,
        includeShellTools: includeCoreTools,
        includeChannelTools: includeCoreTools,
        includeOpenClawTools: includeCoreTools,
        includePluginTools: true,
    };
    const includeBaseCodingTools = includeCoreTools && toolConstructionPlan.includeBaseCodingTools;
    const includeShellTools = includeCoreTools && toolConstructionPlan.includeShellTools;
    const includeOpenClawTools = includeCoreTools && toolConstructionPlan.includeOpenClawTools;
    const includeChannelTools = toolConstructionPlan.includeChannelTools;
    const includePluginTools = toolConstructionPlan.includePluginTools;
    const workspaceOnly = isMemoryFlushRun || (sessionCoreToolPolicy?.workspaceOnly ?? fsConfig.workspaceOnly === true);
    const fsPolicy = {
        workspaceOnly,
        ...(sessionPermissionPolicy ? { root: sessionPermissionPolicy.root } : {}),
    };
    const readOnly = sessionCoreToolPolicy?.readOnly ?? false;
    const applyPatchConfig = execConfig.applyPatch;
    // Secure by default: apply_patch is workspace-contained unless explicitly disabled.
    // (tools.fs.workspaceOnly is a separate umbrella flag for read/write/edit/apply_patch.)
    const applyPatchWorkspaceOnly = sessionCoreToolPolicy?.applyPatchWorkspaceOnly ??
        (workspaceOnly || applyPatchConfig?.workspaceOnly !== false);
    const applyPatchEnabled = !readOnly &&
        applyPatchConfig?.enabled !== false &&
        isApplyPatchAllowedForModel({
            modelProvider: options?.modelProvider,
            modelId: options?.modelId,
            allowModels: applyPatchConfig?.allowModels,
        });
    const imageSanitization = resolveImageSanitizationLimits(options?.config);
    options?.recordToolPrepStage?.("workspace-policy");
    const { cleanupMs: cleanupMsOverride, ...execDefaults } = options?.exec ?? {};
    const effectiveExecPolicy = sessionPermissionPolicy
        ? resolveSessionPermissionExecPolicy(sessionPermissionPolicy, options?.exec)
        : applyExecPolicyLayer(execConfig, options?.exec);
    // A scheduled cap narrows the rebuilt exec tool to its captured policy.
    // Its approval floor outranks a reused full session; the wrapper below
    // prevents caller arguments from weakening either restriction.
    const scheduledExecTarget = options?.scheduledToolPolicy?.execTarget;
    const processToolAvailabilityRef = {};
    const coreTools = createCoreCodingTools({
        codingRoot,
        containmentRoot,
        includeBaseCodingTools,
        includeShellTools,
        workspaceOnly,
        readOnly,
        sandbox,
        skillsSnapshot: options?.skillsSnapshot,
        skillInstructionPaths: options?.skillUsagePaths?.map((entry) => entry.readPath),
        skillInstructionDeliveryCache: options?.skillInstructionDeliveryCache,
        modelContextWindowTokens: options?.modelContextWindowTokens,
        imageSanitization,
        modelHasVision: options?.modelHasVision,
        memoryWriteProvenance,
        ...(includeBaseCodingTools
            ? { baseToolNames: createCodingTools(codingRoot).map((tool) => tool.name) }
            : {}),
        baseToolFactories: {
            createEditTool,
            createReadTool,
            createWriteTool,
        },
        applyPatchEnabled,
        applyPatchWorkspaceOnly,
        execDefaults: {
            ...execDefaults,
            bypassHostApprovalFloors: scheduledExecTarget?.ask !== "always" &&
                sessionCoreToolPolicy?.bypassHostApprovalFloors &&
                effectiveExecPolicy.security === "full",
            host: scheduledExecTarget?.host ?? options?.exec?.host ?? execConfig.host,
            mode: scheduledExecTarget?.ask ? undefined : effectiveExecPolicy.mode,
            security: effectiveExecPolicy.security,
            ask: scheduledExecTarget?.ask ?? effectiveExecPolicy.ask,
            config: execRuntimeConfig,
            preparedRunEnvironment,
            reviewer: options?.exec?.reviewer ?? execConfig.reviewer,
            trigger: options?.trigger,
            node: options?.exec?.node ?? execConfig.node,
            pathPrepend: mergeGatewayAgentCliPath(options?.exec?.pathPrepend ?? execConfig.pathPrepend),
            safeBins: options?.exec?.safeBins ?? execConfig.safeBins,
            strictInlineEval: options?.exec?.strictInlineEval ?? execConfig.strictInlineEval,
            commandHighlighting: options?.exec?.commandHighlighting ?? execConfig.commandHighlighting,
            safeBinTrustedDirs: options?.exec?.safeBinTrustedDirs ?? execConfig.safeBinTrustedDirs,
            safeBinProfiles: options?.exec?.safeBinProfiles ?? execConfig.safeBinProfiles,
            agentId,
            processToolAvailabilityRef,
            scopeKey,
            sessionKey: options?.sessionKey,
            runId: options?.runId,
            operationalRunInstance: options?.operationalRunInstance,
            // Detached completions return to the live session, not the sandbox policy scope.
            notifySessionKey: options?.runSessionKey ?? options?.sessionKey,
            sessionId: options?.sessionId,
            sessionStore: options?.config?.session?.store,
            mainKey: options?.config?.session?.mainKey,
            sessionScope: options?.config?.session?.scope,
            eventRouting: resolveEventSessionRoutingPolicy({
                cfg: options?.config,
                sessionKey: options?.runSessionKey ?? options?.sessionKey,
                channel: options?.messageProvider,
                accountId: options?.agentAccountId,
            }),
            messageProvider: options?.messageProvider,
            currentChannelId: options?.currentChannelId,
            currentThreadTs: options?.currentThreadTs,
            channelContext: options?.channelContext,
            accountId: options?.agentAccountId,
            approvalReviewerDeviceId: options?.approvalReviewerDeviceId,
            nonInteractiveApproval: options?.swarmCollector,
            backgroundMs: options?.exec?.backgroundMs ?? execConfig.backgroundMs,
            timeoutSec: options?.exec?.timeoutSec ?? execConfig.timeoutSec,
            approvalRunningNoticeMs: options?.exec?.approvalRunningNoticeMs ?? execConfig.approvalRunningNoticeMs,
            notifyOnExit: options?.exec?.notifyOnExit ?? execConfig.notifyOnExit,
            notifyOnExitEmptySuccess: options?.exec?.notifyOnExitEmptySuccess ?? execConfig.notifyOnExitEmptySuccess,
        },
        processDefaults: {
            cleanupMs: cleanupMsOverride ?? execConfig.cleanupMs,
            scopeKey,
        },
        recordToolPrepStage: options?.recordToolPrepStage,
    });
    const cronCreatorAuthorityResolver = bindActiveCronCreatorAuthorityResolver(options?.runId);
    // A fresh exact-run capability authorizes only automation creation. Keep every
    // other owner-only control-plane tool denied for senderless operator turns.
    const ownerOnlyCoreToolDenylist = options?.senderIsOwner === false
        ? GATEWAY_OWNER_ONLY_CORE_TOOLS.filter((toolName) => toolName !== AUTOMATIONS_TOOL_NAME || !cronCreatorAuthorityResolver)
        : [];
    const ownerOnlyCoreToolPolicy = ownerOnlyCoreToolDenylist.length > 0 ? { deny: ownerOnlyCoreToolDenylist } : undefined;
    const pluginToolAllowlist = appendRuntimePluginToolGrant(capabilityProfile.policy.explicitToolAllowlist, runtimePluginToolGrant);
    const pluginToolDenylist = [
        ...capabilityProfile.policy.explicitToolDenylist,
        ...ownerOnlyCoreToolDenylist,
    ];
    const inheritedToolDenylist = [...pluginToolDenylist];
    // Passed by reference to sessions_spawn and populated after the final policy
    // pass so child sessions inherit the actual parent tool surface.
    const inheritedToolAllowlist = options?.inheritedToolAllowlistRef ?? [];
    const toolPolicyInheritanceSources = capabilityProfile.policy.inheritancePolicies;
    const shouldInheritEffectiveToolAllowlist = toolPolicyInheritanceSources.some(hasRestrictiveAllowPolicy);
    const cronCreatorToolAllowlist = options?.cronCreatorToolAllowlistRef ?? [];
    const cronCreatorToolAllowlistCaptureRef = options?.cronCreatorToolAllowlistCaptureRef;
    const gatewayCaller = resolveScheduledToolCallerContext({
        scheduledToolPolicy: options?.scheduledToolPolicy,
        accountId: options?.agentAccountId,
        channel: resolveGatewayMessageChannel(options?.messageChannel ?? options?.messageProvider),
    });
    // Plugin-only plans bypass createOpenClawTools, so the capability gate must
    // apply here too or narrow allowlists leak gated tools onto capless surfaces.
    const pluginToolCallerIdentity = agentId && options?.sessionKey?.trim()
        ? {
            agentId,
            sessionKey: options.sessionKey.trim(),
            turnSourceChannel: resolveGatewayMessageChannel(options.messageChannel ?? options.messageProvider),
            turnSourceTo: options.currentMessagingTarget ?? options.currentChannelId ?? options.messageTo,
            turnSourceAccountId: gatewayCaller.accountId,
            turnSourceThreadId: options.currentThreadTs ?? options.messageThreadId,
        }
        : undefined;
    const pluginToolsOnly = filterToolsByClientCaps(includeOpenClawTools || !includePluginTools
        ? []
        : resolveOpenClawPluginToolsForOptions({
            options: {
                agentSessionKey: options?.sessionKey,
                runId: options?.runId,
                agentChannel: resolveGatewayMessageChannel(options?.messageChannel ?? options?.messageProvider),
                agentAccountId: options?.agentAccountId,
                agentTo: options?.messageTo,
                agentThreadId: options?.messageThreadId,
                nativeChannelId: options?.nativeChannelId,
                messageActionTurnCapability: options?.messageActionTurnCapability,
                agentDir: options?.agentDir,
                preparedModelRuntime: options?.preparedModelRuntime,
                workspaceDir: workspaceRoot,
                config: options?.config,
                fsPolicy,
                requesterSenderId: options?.senderId,
                senderIsOwner: options?.senderIsOwner,
                sessionId: options?.sessionId,
                conversationRecall: options?.conversationRecall,
                oneShotCliRun: options?.oneShotCliRun,
                sandboxBrowserBridgeUrl: sandbox?.browser?.bridgeUrl,
                allowHostBrowserControl: sandbox ? sandbox.browserAllowHostControl : true,
                sandboxed: Boolean(sandbox),
                pluginToolAllowlist,
                pluginToolDenylist,
                currentChannelId: options?.currentChannelId,
                currentMessagingTarget: options?.currentMessagingTarget,
                currentThreadTs: options?.currentThreadTs,
                currentMessageId: options?.currentMessageId,
                modelProvider: options?.modelProvider,
                modelId: options?.modelId,
                modelHasVision: options?.modelHasVision,
                requireExplicitMessageTarget: options?.requireExplicitMessageTarget,
                disableMessageTool: options?.disableMessageTool || options?.swarmCollector,
                requesterAgentIdOverride: agentId,
                allowGatewaySubagentBinding: options?.allowGatewaySubagentBinding,
                clientCaps: options?.clientCaps,
                toolBindings: options?.toolBindings,
                authProfileStore: options?.authProfileStore,
            },
            resolvedConfig: options?.config,
        }), options?.clientCaps).map((tool) => wrapToolWithGatewayCallerIdentity(tool, pluginToolCallerIdentity));
    const ringZeroTools = includeOpenClawTools ? getActiveAgentRingZeroTools() : [];
    const toolSearchTools = toolSearchControlsEnabled && ringZeroTools.length === 0
        ? createToolSearchTools({
            config: options?.config,
            runtimeConfig: options?.config,
            agentId,
            sessionKey: options?.sessionKey,
            sessionId: options?.sessionId,
            runId: options?.runId,
            catalogRef: options?.toolSearchCatalogRef,
            abortSignal: options?.abortSignal,
            executeTool: options?.toolSearchCatalogExecutor,
        })
        : [];
    const scheduledCoreTools = scheduledExecTarget
        ? coreTools.map((tool) => tool.name === "exec"
            ? copyAgentToolMetadata(tool, pinExecToolTarget(tool, scheduledExecTarget))
            : tool)
        : coreTools;
    const tools = [
        ...scheduledCoreTools,
        // Channel docking: include channel-defined agent tools (login, etc.).
        ...(includeChannelTools ? listChannelAgentTools({ cfg: options?.config }) : []),
        ...(includeOpenClawTools
            ? mergeAgentRingZeroTools(ringZeroTools, createOpenClawTools({
                ...(options?.systemAgentTool ? { systemAgentTool: options.systemAgentTool } : {}),
                sandboxBrowserBridgeUrl: sandbox?.browser?.bridgeUrl,
                allowHostBrowserControl: sandbox ? sandbox.browserAllowHostControl : true,
                agentSessionKey: options?.sessionKey,
                runId: options?.runId,
                sessionPermissionPolicy,
                execSession: sessionPermissionPolicy
                    ? { permissionMode: sessionPermissionPolicy.mode }
                    : undefined,
                execOverrides: {
                    host: options?.exec?.host ?? execConfig.host,
                    mode: effectiveExecPolicy.mode,
                    security: effectiveExecPolicy.security,
                    ask: effectiveExecPolicy.ask,
                    node: options?.exec?.node ?? execConfig.node,
                },
                approvalReviewerDeviceIds: options?.approvalReviewerDeviceId
                    ? [options.approvalReviewerDeviceId]
                    : undefined,
                runSessionKey: options?.runSessionKey,
                agentChannel: resolveGatewayMessageChannel(options?.messageChannel ?? options?.messageProvider),
                agentAccountId: options?.agentAccountId,
                gatewayCallerAccountId: gatewayCaller.accountId,
                gatewayCallerChannel: gatewayCaller.channel,
                gatewayCallerLocal: gatewayCaller.local,
                gatewayCallerScheduled: gatewayCaller.scheduled,
                agentTo: options?.messageTo,
                agentThreadId: options?.messageThreadId,
                nativeChannelId: options?.nativeChannelId,
                messageActionTurnCapability: options?.messageActionTurnCapability,
                agentGroupId: options?.groupId ?? null,
                agentGroupChannel: options?.groupChannel ?? null,
                agentGroupSpace: options?.groupSpace ?? null,
                agentMemberRoleIds: options?.memberRoleIds,
                agentDir: options?.agentDir,
                preparedModelRuntime: options?.preparedModelRuntime,
                sandboxRoot,
                sandboxContainerWorkdir: sandbox?.containerWorkdir,
                sandboxFsBridge,
                stagedMediaPaths: options?.stagedMediaPaths,
                sandboxWorkspaceMediaReadAllowed,
                fsPolicy,
                workspaceDir: workspaceRoot,
                spawnWorkspaceDir: capabilityProfile.workspace.spawnWorkspaceRoot,
                // Sandboxes execute against copied roots, but accepted suggestions create host
                // worktrees. Unsandboxed task-repo sessions must stay on their runtime cwd.
                cwd: sandbox
                    ? (capabilityProfile.workspace.spawnWorkspaceRoot ?? runtimeRoot)
                    : runtimeRoot,
                sandboxed: Boolean(sandbox),
                config: options?.config,
                sessionConfigSource: options?.sessionConfigSource,
                webFetchHostnameAllowlistRef: options?.webFetchHostnameAllowlistRef,
                webSearchEnabled: options?.webSearchEnabled,
                clientCaps: options?.clientCaps,
                toolBindings: options?.toolBindings,
                pluginToolAllowlist,
                pluginToolDenylist,
                runtimeToolAllowlist: options?.runtimeToolAllowlist,
                githubPublicationAvailable: options?.githubPublicationAvailable,
                cronCreatorToolAllowlist,
                cronCreatorToolAllowlistCaptureRef,
                resolveCronCreatorToolAuthority: cronCreatorAuthorityResolver,
                cronCreatorAuthorityUnavailableReason: options?.cronCreatorAuthorityUnavailableReason,
                currentChannelId: options?.currentChannelId,
                currentChatType: options?.chatType,
                currentMessagingTarget: options?.currentMessagingTarget,
                currentThreadTs: options?.currentThreadTs,
                currentMessageId: options?.currentMessageId,
                currentInboundAudio: options?.currentInboundAudio,
                hasCurrentInboundAudio: options?.hasCurrentInboundAudio,
                modelProvider: options?.modelProvider,
                modelId: options?.modelId,
                modelContextWindowTokens: options?.modelContextWindowTokens,
                skillWorkshop: options?.skillWorkshop,
                replyToMode: options?.replyToMode,
                hasRepliedRef: options?.hasRepliedRef,
                modelHasVision: options?.modelHasVision,
                computerContextEpoch: options?.computerContextEpoch,
                computerTransport: resolveSessionPlacementComputer(options?.operationalRunInstance),
                registerRunCleanup: options?.registerRunCleanup,
                requireExplicitMessageTarget: options?.requireExplicitMessageTarget,
                sourceReplyDeliveryMode: options?.sourceReplyDeliveryMode,
                sourceReplyOnly,
                taskSuggestionDeliveryMode: options?.taskSuggestionDeliveryMode,
                inboundEventKind: options?.inboundEventKind,
                disableMessageTool: options?.disableMessageTool || options?.swarmCollector,
                swarmCollector: options?.swarmCollector,
                swarmOutputSchema: options?.swarmOutputSchema,
                enableHeartbeatTool,
                disablePluginTools: !includePluginTools,
                wrapBeforeToolCallHook: false,
                ...(cronSelfRemoveOnlyJobId ? { cronSelfRemoveOnlyJobId } : {}),
                requesterAgentIdOverride: agentId,
                requesterSenderId: options?.senderId,
                senderIsOwner: options?.senderIsOwner,
                authProfileStore: options?.authProfileStore,
                sessionId: options?.sessionId,
                conversationRecall: options?.conversationRecall,
                oneShotCliRun: options?.oneShotCliRun,
                inheritedToolAllowlist,
                inheritedToolDenylist,
                onYield: options?.onYield,
                claimYieldCompletion: options?.claimYieldCompletion,
                allowGatewaySubagentBinding: options?.allowGatewaySubagentBinding,
                recordToolPrepStage: options?.recordToolPrepStage,
            }))
            : pluginToolsOnly),
        ...toolSearchTools,
    ];
    options?.recordToolPrepStage?.("openclaw-tools");
    const swarmStructuredOutputTool = options?.swarmCollector && options.swarmOutputSchema
        ? tools.find((tool) => tool.name === "structured_output")
        : undefined;
    const toolsForMemoryFlush = isMemoryFlushRun && memoryFlushWritePath ? [] : tools;
    if (isMemoryFlushRun && memoryFlushWritePath) {
        for (const tool of tools) {
            if (!MEMORY_FLUSH_ALLOWED_TOOL_NAMES.has(tool.name)) {
                continue;
            }
            if (tool.name === "write") {
                toolsForMemoryFlush.push(wrapToolMemoryFlushAppendOnlyWrite(tool, {
                    root: memoryFlushWriteRoot,
                    relativePath: memoryFlushWritePath,
                    memoryWriteProvenance,
                    containerWorkdir: sandbox?.containerWorkdir,
                    sandbox: sandboxRoot && sandboxFsBridge
                        ? { root: sandboxRoot, bridge: sandboxFsBridge }
                        : undefined,
                }));
                continue;
            }
            toolsForMemoryFlush.push(tool);
        }
    }
    const unavailableCoreToolReason = isMemoryFlushRun && memoryFlushWritePath
        ? "memory-triggered compaction runs expose only read and append-only write"
        : undefined;
    const toolsForMessageProvider = filterToolsByMessageProvider(toolsForMemoryFlush, options?.toolPolicyMessageProvider ?? options?.messageProvider);
    options?.recordToolPrepStage?.("message-provider-policy");
    const toolsForModelProvider = applyModelProviderToolPolicy(toolsForMessageProvider, {
        config: options?.config,
        modelProvider: options?.modelProvider,
        modelApi: options?.modelApi,
        modelId: options?.modelId,
        agentId: options?.agentId,
        sessionKey: options?.sessionKey,
        agentDir: options?.agentDir,
        modelCompat: options?.modelCompat,
        suppressManagedWebSearch: options?.suppressManagedWebSearch,
        runtimeToolAllowlist: options?.runtimeToolAllowlist,
        localModelLeanPreserveToolNames,
    });
    options?.recordToolPrepStage?.("model-provider-policy");
    // Sender identity is primarily command/action auth, with one Gateway parity exception:
    // explicit non-owner callers never receive owner-only control-plane core tools.
    const subagentFiltered = applyToolPolicyPipeline({
        tools: toolsForModelProvider,
        toolMeta: (tool) => getPluginToolMeta(tool),
        warn: logWarn,
        steps: buildConversationToolPolicyPipelineSteps({
            capabilityProfile,
            policies: conversationToolPolicies,
            additionalStepsAfterSandbox: [
                {
                    policy: ownerOnlyCoreToolPolicy,
                    label: "gateway sender owner-only tools",
                    unavailableCoreToolReason,
                },
            ],
            includeRuntimeToolPolicy: true,
            unavailableCoreToolReason,
        }),
        declaredToolAllowlist: buildDeclaredToolAllowlistContext({
            config: options?.config,
            metadataSnapshot: options?.preparedModelRuntime?.metadataSnapshot,
            workspaceDir: workspaceRoot,
            toolDenylist: pluginToolDenylist,
        }),
    });
    // Host-bound ring-zero tools carry their own authority checks. Agent policy
    // must not deadlock setup, but the tools still receive schema/hook wrappers.
    const authorizedTools = applyDelegationCapability(mergeAgentRingZeroTools(ringZeroTools, subagentFiltered), options?.delegationCapability).filter((tool) => !options?.swarmCollector ||
        (tool.name !== "ask_user" && tool.name !== "sessions_send" && tool.name !== "sessions_yield"));
    if (swarmStructuredOutputTool &&
        !authorizedTools.some((tool) => tool.name === swarmStructuredOutputTool.name)) {
        // Collector output is a run contract, not an operator-configurable capability.
        authorizedTools.push(swarmStructuredOutputTool);
    }
    authorizedTools.forEach(bindAssembledAgentToolActionDescriptor);
    processToolAvailabilityRef.value = authorizedTools.some((tool) => tool.name === "process");
    if (shouldInheritEffectiveToolAllowlist) {
        // Snapshot exporter only: this copies authorizedTools for descendants and
        // never filters the mandatory structured_output tool from this turn.
        replaceWithEffectiveToolAllowlist(inheritedToolAllowlist, authorizedTools);
    }
    replaceWithEffectiveCronCreatorToolAllowlist(cronCreatorToolAllowlist, authorizedTools, (tool) => getPluginToolMeta(tool));
    options?.recordToolPrepStage?.("authorization-policy");
    const turnSourceChannel = options?.messageChannel ?? options?.messageProvider;
    const turnSourceTo = options?.currentMessagingTarget ?? options?.currentChannelId;
    const requester = {
        ...(turnSourceChannel ? { channel: turnSourceChannel } : {}),
        ...(options?.agentAccountId ? { accountId: options.agentAccountId } : {}),
        ...(options?.senderId ? { senderId: options.senderId } : {}),
        ...(options?.senderIsOwner !== undefined ? { senderIsOwner: options.senderIsOwner } : {}),
        ...(options?.memberRoleIds?.length ? { roleIds: [...options.memberRoleIds] } : {}),
    };
    const hasRequester = Object.keys(requester).length > 0;
    const hookContext = {
        agentId,
        ...(options?.config ? { config: options.config } : {}),
        cwd: codingRoot,
        workspaceDir: workspaceRoot,
        ...(options?.skillsSnapshot ? { skillsSnapshot: options.skillsSnapshot } : {}),
        ...(options?.skillUsagePaths ? { skillUsagePaths: options.skillUsagePaths } : {}),
        ...(sandboxRoot && sandboxFsBridge && allowWorkspaceWrites
            ? { sandbox: { root: sandboxRoot, bridge: sandboxFsBridge } }
            : {}),
        sessionKey: options?.sessionKey,
        sessionId: options?.sessionId,
        runId: options?.runId,
        trigger: options?.trigger,
        approvalReviewerDeviceId: options?.approvalReviewerDeviceId,
        channelId: options?.hookChannelId ?? options?.currentChannelId,
        ...(hasRequester ? { requester } : {}),
        ...(turnSourceChannel ? { turnSourceChannel } : {}),
        ...(turnSourceTo ? { turnSourceTo } : {}),
        ...(options?.agentAccountId ? { turnSourceAccountId: options.agentAccountId } : {}),
        ...(options?.currentThreadTs ? { turnSourceThreadId: options.currentThreadTs } : {}),
        ...(options?.trace ? { trace: options.trace } : {}),
        loopDetection: resolveToolLoopDetectionConfig({ cfg: options?.config, agentId }),
        onToolOutcome: options?.onToolOutcome,
        allocateToolOutcomeOrdinal: options?.allocateToolOutcomeOrdinal,
    };
    // NOTE: Keep canonical (lowercase) tool names here. Provider transports remap on the wire.
    return finalizeAgentTools({
        tools: authorizedTools,
        modelProvider: options?.modelProvider,
        modelId: options?.modelId,
        modelCompat: options?.modelCompat,
        hookContext,
        wrapBeforeToolCallHook: options?.wrapBeforeToolCallHook,
        emitBeforeToolCallDiagnostics: options?.emitBeforeToolCallDiagnostics,
        ...(options?.swarmCollector ? { approvalMode: "deny" } : {}),
        abortSignal: options?.abortSignal,
        agentId,
        recordToolPrepStage: options?.recordToolPrepStage,
    });
}
/** Build the runtime tool list exposed through the public agent harness SDK. */
export function createOpenClawCodingTools(options) {
    return createOpenClawCodingToolsInternal(options);
}
/* oxlint-disable max-lines -- TODO: split this grandfathered oversized file. */
