// Builds restart sentinel payloads for update handoff reporting.
import { buildRestartSuccessContinuation, formatDoctorNonInteractiveHint, } from "./restart-sentinel.js";
export function normalizeControlPlaneUpdateResult(result) {
    const beforeSha = result.before?.sha?.trim();
    const afterSha = result.after?.sha?.trim();
    return result.status === "ok" &&
        result.mode === "git" &&
        result.postUpdate?.plugins?.changed !== true &&
        beforeSha &&
        afterSha &&
        beforeSha === afterSha
        ? { ...result, status: "skipped", reason: "already-current" }
        : result;
}
/** Build the restart sentinel payload written after update runs. */
export function buildUpdateRestartSentinelPayload(params) {
    const result = normalizeControlPlaneUpdateResult(params.result);
    const { meta } = params;
    const continuation = result.status === "ok"
        ? buildRestartSuccessContinuation({
            sessionKey: meta.sessionKey,
            continuationMessage: meta.continuationMessage,
        })
        : null;
    return {
        kind: "update",
        status: result.status,
        ts: params.nowMs ?? Date.now(),
        ...(meta.sessionKey ? { sessionKey: meta.sessionKey } : {}),
        ...(meta.deliveryContext ? { deliveryContext: meta.deliveryContext } : {}),
        ...(meta.threadId ? { threadId: meta.threadId } : {}),
        message: meta.note ?? null,
        ...(continuation ? { continuation } : {}),
        doctorHint: formatDoctorNonInteractiveHint(),
        stats: {
            mode: result.mode,
            ...(meta.root || result.root ? { root: meta.root ?? result.root } : {}),
            ...(meta.handoffId ? { handoffId: meta.handoffId } : {}),
            before: result.before ?? null,
            after: result.after ?? null,
            steps: result.steps.map((step) => ({
                name: step.name,
                command: step.command,
                cwd: step.cwd,
                durationMs: step.durationMs,
                log: {
                    stdoutTail: step.stdoutTail ?? null,
                    stderrTail: step.stderrTail ?? null,
                    exitCode: step.exitCode ?? null,
                },
            })),
            reason: result.reason ?? null,
            durationMs: result.durationMs,
        },
    };
}
