import { stringifyRouteThreadId } from "../../../plugin-sdk/channel-route.js";
import { normalizeSpawnedRunMetadata } from "../../spawned-context.js";
import { buildSubagentInitialUserMessage } from "./subagent-initial-user-message.js";
import { resolveSubagentAgentGatewayTimeoutMs } from "./subagent-spawn-gateway.js";
import { AGENT_LANE_SUBAGENT } from "./subagent-spawn.runtime.js";
export function buildSubagentLaunchRequest(params) {
    const bootstrapContextMode = params.lightContext
        ? "lightweight"
        : undefined;
    const childTaskMessage = buildSubagentInitialUserMessage({
        childDepth: params.childDepth,
        maxSpawnDepth: params.maxSpawnDepth,
        persistentSession: params.spawnMode === "session",
        task: params.task,
    });
    const spawnedMetadata = normalizeSpawnedRunMetadata({
        spawnedBy: params.spawnedByKey,
        ...params.toolSpawnMetadata,
        workspaceDir: params.spawnedWorkspaceDir,
    });
    const { spawnedBy: _spawnedBy, workspaceDir: _workspaceDir, ...publicSpawnedMetadata } = spawnedMetadata;
    const request = {
        message: childTaskMessage,
        sessionKey: params.childSessionKey,
        ...(params.collect
            ? {}
            : {
                channel: params.childSessionOrigin?.channel,
                to: params.childSessionOrigin?.to ?? undefined,
                accountId: params.childSessionOrigin?.accountId ?? undefined,
                threadId: params.childSessionOrigin?.threadId != null
                    ? stringifyRouteThreadId(params.childSessionOrigin.threadId)
                    : undefined,
            }),
        idempotencyKey: params.childIdem,
        deliver: params.deliverInitialChildRunDirectly,
        lane: AGENT_LANE_SUBAGENT,
        disableMessageTool: true,
        swarmCollector: params.collect,
        swarmOutputSchema: params.outputSchema,
        cleanupBundleMcpOnRunEnd: params.spawnMode !== "session",
        extraSystemPrompt: params.childSystemPrompt,
        thinking: params.thinkingOverride,
        timeout: params.runTimeoutSeconds,
        label: params.label,
        ...(bootstrapContextMode
            ? {
                bootstrapContextMode,
                bootstrapContextRunKind: "default",
            }
            : {}),
        ...publicSpawnedMetadata,
    };
    const childLaunch = {
        request,
        ...(params.launchAuthorization ? { authorization: params.launchAuthorization } : {}),
        timeoutMs: resolveSubagentAgentGatewayTimeoutMs(params.runTimeoutSeconds),
    };
    const queuedLaunch = params.collect && params.swarmSchedulerGroupKey
        ? {
            ...childLaunch,
            schedulerGroupKey: params.swarmSchedulerGroupKey,
            maxConcurrent: params.swarmMaxConcurrent,
        }
        : undefined;
    return {
        childLaunch,
        queuedLaunch,
        progressOrigin: {
            channel: params.requesterOrigin?.channel,
            accountId: params.requesterOrigin?.accountId,
            to: params.currentMessagingTarget ?? params.requesterOrigin?.to,
            threadId: params.requesterOrigin?.threadId,
            channelId: params.currentChannelId,
            messageId: params.currentMessageId,
        },
        shouldAnnounceCompletion: params.deliverInitialChildRunDirectly
            ? false
            : params.expectsCompletionMessage,
        spawnedMetadata,
    };
}
