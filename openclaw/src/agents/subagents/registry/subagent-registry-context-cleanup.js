import { withPluginRuntimeRegistryScope } from "../../../plugins/runtime/gateway-request-scope.js";
import { removeInternalSessionEffectsSession } from "../../internal-session-effects.js";
import { SUBAGENT_ENDED_OUTCOME_KILLED, SUBAGENT_ENDED_REASON_COMPLETE, SUBAGENT_ENDED_REASON_KILLED, } from "./subagent-lifecycle-events.js";
import { emitSubagentEndedHookOnce, resolveLifecycleOutcomeFromRunOutcome, } from "./subagent-registry-completion.js";
import { loadSubagentRegistryPluginRuntimeHandle, resolveSubagentRegistryContextEngine, } from "./subagent-registry-deps.js";
import { safeRemoveAttachmentsDir } from "./subagent-registry-helpers.js";
export function createSubagentRegistryContextCleanup(config) {
    const { deps, persist, warn } = config;
    const endedHookInFlightRunIds = new Set();
    async function runContextEngineSubagentEnded(params, options) {
        const cfg = deps().getRuntimeConfig();
        const registry = await loadSubagentRegistryPluginRuntimeHandle({
            config: cfg,
            ...(params.workspaceDir ? { workspaceDir: params.workspaceDir } : {}),
            allowGatewaySubagentBinding: true,
        });
        await withPluginRuntimeRegistryScope(registry, async () => {
            const engine = await resolveSubagentRegistryContextEngine(cfg, {
                agentDir: params.agentDir,
                workspaceDir: params.workspaceDir,
            });
            if (options?.isCurrent?.() === false) {
                return;
            }
            await engine.onSubagentEnded?.(params);
        });
    }
    async function tryContextEngineSubagentEnded(params, warning, options) {
        try {
            await runContextEngineSubagentEnded(params, options);
            return true;
        }
        catch (err) {
            warn(warning, { err });
            return false;
        }
    }
    async function notifyContextEngineSubagentEnded(params, options) {
        await tryContextEngineSubagentEnded(params, "context-engine onSubagentEnded failed (best-effort)", options);
    }
    async function cleanupCollectorLaunchResources(entry, options) {
        const isCurrent = () => options?.isCurrent?.() !== false;
        let internalEffectsRemoved = true;
        if (isCurrent()) {
            try {
                await removeInternalSessionEffectsSession(entry.execution.transcriptTarget);
            }
            catch (err) {
                internalEffectsRemoved = false;
                warn("failed to remove collector internal session effects", {
                    runId: entry.runId,
                    childSessionKey: entry.childSessionKey,
                    err,
                });
            }
        }
        const contextAlreadyEnded = typeof entry.contextEngineCleanupCompletedAt === "number";
        const attachmentsRemoved = await safeRemoveAttachmentsDir(entry);
        if (!isCurrent()) {
            return false;
        }
        const contextEnded = contextAlreadyEnded
            ? true
            : await tryContextEngineSubagentEnded({
                childSessionKey: entry.childSessionKey,
                reason: "deleted",
                agentDir: entry.agentDir,
                workspaceDir: entry.workspaceDir,
            }, "context-engine collector cleanup failed", options);
        if (!contextAlreadyEnded && contextEnded && isCurrent()) {
            entry.contextEngineCleanupCompletedAt = Date.now();
            persist(entry.runId);
        }
        return internalEffectsRemoved && attachmentsRemoved && contextEnded && isCurrent();
    }
    function shouldEmitEndedHookForRun(params) {
        return params.reason === SUBAGENT_ENDED_REASON_KILLED || params.entry.spawnMode !== "session";
    }
    async function emitSubagentEndedHookForRun(params) {
        if (params.entry.endedHookEmittedAt) {
            return;
        }
        const cfg = deps().getRuntimeConfig();
        const registry = await loadSubagentRegistryPluginRuntimeHandle({
            config: cfg,
            ...(params.entry.workspaceDir ? { workspaceDir: params.entry.workspaceDir } : {}),
            allowGatewaySubagentBinding: true,
        });
        await withPluginRuntimeRegistryScope(registry, async () => {
            if (params.entry.endedHookEmittedAt || params.isCurrent?.() === false) {
                return;
            }
            // Plugin loading yields after the terminal lock is released. Resolve the
            // event from the canonical row only after that boundary so an older callback
            // cannot claim the exactly-once hook with a superseded timeout or error.
            const reason = params.entry.endedReason ?? params.reason ?? SUBAGENT_ENDED_REASON_COMPLETE;
            const outcome = reason === SUBAGENT_ENDED_REASON_KILLED
                ? SUBAGENT_ENDED_OUTCOME_KILLED
                : resolveLifecycleOutcomeFromRunOutcome(params.entry.execution.outcome);
            const error = params.entry.execution.outcome?.status === "error"
                ? params.entry.execution.outcome.error
                : undefined;
            await emitSubagentEndedHookOnce({
                entry: params.entry,
                reason,
                sendFarewell: params.sendFarewell,
                accountId: params.accountId ?? params.entry.requesterOrigin?.accountId,
                outcome,
                error,
                inFlightRunIds: endedHookInFlightRunIds,
                persist,
            });
        });
    }
    return {
        runContextEngineSubagentEnded,
        notifyContextEngineSubagentEnded,
        cleanupCollectorLaunchResources,
        suppressAnnounceForSteerRestart: (entry) => entry?.suppressAnnounceReason === "steer-restart",
        shouldEmitEndedHookForRun,
        emitSubagentEndedHookForRun,
        reset: () => endedHookInFlightRunIds.clear(),
    };
}
