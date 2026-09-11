import { FAST_MODE_AUTO_PROGRESS_KIND, } from "../../../auto-reply/reply-payload.js";
import { emitAgentActivityEvent } from "../../../infra/agent-activity-events.js";
import { formatErrorMessage } from "../../../infra/errors.js";
import { resolveFastModeModelAutoOnSeconds } from "../../../shared/fast-mode.js";
import { formatFastModeAutoProgressText, resolveFastModeForElapsed, } from "../../fast-mode.js";
import { log } from "../logger.js";
export function createEmbeddedRunProgressController(params) {
    const fastModeStartedAtMs = params.attempt.fastModeStartedAtMs ?? params.startedAtMs;
    // Embedded callers may set only `fastMode: "auto"`; preserve the selected
    // model's cutoff instead of silently falling back to the global default.
    const fastModeAutoOnSeconds = params.attempt.fastModeAutoOnSeconds ??
        resolveFastModeModelAutoOnSeconds({
            cfg: params.attempt.config,
            provider: params.attempt.provider,
            model: params.attempt.model,
        });
    const fastModeAutoProgressState = params.attempt
        .fastModeAutoProgressState ?? {
        offAnnounced: false,
        resetAnnounced: false,
    };
    const notifyExecutionPhase = (phase, extra) => {
        params.noteLaneTaskProgress();
        params.attempt.onExecutionPhase?.({ phase, ...extra });
    };
    const notifyRunProgress = (info) => {
        params.noteLaneTaskProgress();
        params.attempt.onRunProgress?.(info);
    };
    const emitFastModeAutoProgress = async (payload) => {
        const summary = formatFastModeAutoProgressText(payload);
        try {
            emitAgentActivityEvent({
                runId: params.attempt.runId,
                ...(params.attempt.sessionKey ? { sessionKey: params.attempt.sessionKey } : {}),
                stream: "item",
                data: {
                    itemId: `fast-mode-auto:${payload.enabled ? "on" : "off"}`,
                    kind: "status",
                    title: "Fast",
                    phase: "update",
                    status: "running",
                    summary,
                },
            });
        }
        catch (error) {
            log.debug(`embedded run fast mode auto global event failed: ${formatErrorMessage(error)}`);
        }
        try {
            await params.attempt.onAgentEvent?.({
                stream: "item",
                data: {
                    kind: "status",
                    title: "Fast",
                    phase: "update",
                    summary,
                },
                ...(params.attempt.sessionKey ? { sessionKey: params.attempt.sessionKey } : {}),
            });
        }
        catch (error) {
            log.debug(`embedded run fast mode auto event failed: ${formatErrorMessage(error)}`);
        }
        try {
            await params.attempt.onToolResult?.({
                text: summary,
                channelData: { openclawProgressKind: FAST_MODE_AUTO_PROGRESS_KIND },
            });
        }
        catch (error) {
            log.debug(`embedded run fast mode auto progress failed: ${formatErrorMessage(error)}`);
        }
    };
    const maybeAnnounceFastModeAutoOff = async () => {
        if (params.attempt.fastMode !== "auto" || fastModeAutoProgressState.offAnnounced) {
            return;
        }
        const next = resolveFastModeForElapsed({
            mode: "auto",
            startedAtMs: fastModeStartedAtMs,
            fastAutoOnSeconds: fastModeAutoOnSeconds,
        });
        if (next.enabled) {
            return;
        }
        fastModeAutoProgressState.offAnnounced = true;
        await emitFastModeAutoProgress(next);
    };
    const notifyToolResult = async (payload) => {
        await params.attempt.onToolResult?.(payload);
    };
    const notifyAgentEvent = async (event) => {
        await params.attempt.onAgentEvent?.(event);
    };
    const resolveAttemptFastMode = () => {
        const resolved = resolveFastModeForElapsed({
            mode: params.attempt.fastMode,
            startedAtMs: fastModeStartedAtMs,
            fastAutoOnSeconds: fastModeAutoOnSeconds,
        });
        return resolved.mode === undefined ? undefined : resolved.enabled;
    };
    const resolveAttemptFastModeParam = () => {
        if (params.attempt.fastMode === "auto") {
            return resolveAttemptFastMode;
        }
        return resolveAttemptFastMode();
    };
    const maybeEmitFastModeAutoReset = async () => {
        if (params.attempt.fastMode !== "auto" ||
            !fastModeAutoProgressState.offAnnounced ||
            fastModeAutoProgressState.resetAnnounced) {
            return;
        }
        fastModeAutoProgressState.resetAnnounced = true;
        await emitFastModeAutoProgress({
            enabled: true,
            elapsedSeconds: 0,
            fastAutoOnSeconds: fastModeAutoOnSeconds,
        });
    };
    const maybeEmitFastModeAutoResetBestEffort = async () => {
        try {
            await maybeEmitFastModeAutoReset();
        }
        catch (error) {
            log.warn(`embedded run fast mode auto reset progress failed: ${formatErrorMessage(error)}`);
        }
    };
    return {
        fastModeAutoOnSeconds,
        fastModeAutoProgressState,
        fastModeStartedAtMs,
        maybeAnnounceFastModeAutoOff,
        maybeEmitFastModeAutoResetBestEffort,
        notifyAgentEvent,
        notifyExecutionPhase,
        notifyRunProgress,
        notifyToolResult,
        resolveAttemptFastModeParam,
    };
}
