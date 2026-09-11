import { buildTrajectoryRunMetadata } from "../../../trajectory/metadata.js";
import { createTrajectoryRuntimeRecorder } from "../../../trajectory/runtime.js";
import { resolveAttemptTrajectorySessionFile } from "./attempt-transcript-helpers.js";
export async function prepareEmbeddedAttemptTrajectory(input) {
    const { activeSession, attempt } = input;
    const trajectorySessionFile = await resolveAttemptTrajectorySessionFile({
        agentId: input.sessionAgentId,
        config: attempt.config,
        sessionFile: attempt.sessionFile,
        sessionId: activeSession.sessionId,
        sessionKey: attempt.sessionKey,
        sessionTarget: attempt.sessionTarget,
    });
    if (attempt.disableTrajectory) {
        return null;
    }
    const sessionTarget = attempt.sessionTarget?.agentId &&
        attempt.sessionTarget.sessionId &&
        attempt.sessionTarget.sessionKey &&
        attempt.sessionTarget.storePath
        ? {
            agentId: attempt.sessionTarget.agentId,
            sessionId: attempt.sessionTarget.sessionId,
            sessionKey: attempt.sessionTarget.sessionKey,
            storePath: attempt.sessionTarget.storePath,
        }
        : undefined;
    const recorder = createTrajectoryRuntimeRecorder({
        cfg: attempt.config,
        env: process.env,
        runId: attempt.runId,
        sessionId: activeSession.sessionId,
        sessionKey: attempt.sessionKey,
        sessionFile: trajectorySessionFile,
        sessionTarget,
        provider: attempt.provider,
        modelId: attempt.modelId,
        modelApi: attempt.model.api,
        workspaceDir: attempt.workspaceDir,
    });
    recorder?.recordEvent("session.started", {
        trigger: attempt.trigger,
        sessionFile: attempt.sessionFile,
        workspaceDir: input.effectiveWorkspace,
        agentId: input.sessionAgentId,
        messageProvider: attempt.messageProvider,
        messageChannel: attempt.messageChannel,
        localModelLean: input.localModelLeanEnabled,
        toolCount: input.effectiveToolCount,
        clientToolCount: input.clientToolCount,
    });
    const fastMode = typeof attempt.fastMode === "boolean" ? attempt.fastMode : undefined;
    recorder?.recordEvent("trace.metadata", buildTrajectoryRunMetadata({
        env: process.env,
        config: attempt.config,
        ...(attempt.preparedModelRuntime?.metadataSnapshot
            ? { pluginMetadataSnapshot: attempt.preparedModelRuntime.metadataSnapshot }
            : {}),
        workspaceDir: input.effectiveWorkspace,
        sessionFile: attempt.sessionFile,
        sessionKey: attempt.sessionKey,
        agentId: input.sessionAgentId,
        trigger: attempt.trigger,
        messageProvider: attempt.messageProvider,
        messageChannel: attempt.messageChannel,
        provider: attempt.provider,
        modelId: attempt.modelId,
        modelApi: attempt.model.api,
        timeoutMs: attempt.timeoutMs,
        fastMode,
        thinkLevel: attempt.thinkLevel,
        reasoningLevel: attempt.reasoningLevel,
        toolResultFormat: attempt.toolResultFormat,
        disableTools: attempt.disableTools,
        toolsAllow: attempt.toolsAllow,
        skillsSnapshot: attempt.skillsSnapshot,
        systemPromptReport: input.systemPromptReport,
    }));
    return recorder;
}
