import { registerSubagentRun } from "./subagents/registry/subagent-registry.js";
export function summarizeSpawnError(error) {
    return error instanceof Error ? error.message : typeof error === "string" ? error : "error";
}
export async function runSpawnPipeline(params) {
    try {
        return await executeSpawnPipeline(params);
    }
    finally {
        params.admissionReservation?.release();
    }
}
async function executeSpawnPipeline(params) {
    let state;
    try {
        state = await params.adapter.initialize();
    }
    catch (error) {
        await params.adapter.cleanupOnFailure({ phase: "initialize", error });
        return { ok: false, phase: "initialize", error };
    }
    let runId;
    try {
        ({ runId } = await params.adapter.dispatchTurn(state));
    }
    catch (error) {
        await params.adapter.cleanupOnFailure({ phase: "dispatch", state, error });
        return { ok: false, phase: "dispatch", state, error };
    }
    let registration;
    try {
        // Keep construction and registration in one synchronous section so callers
        // can revalidate shared admission state without an interleaving await.
        registration = params.buildRegistration(state, runId);
        registerSubagentRun(registration);
        // Registry insertion takes ownership synchronously; keeping the slot would double-count it.
        params.admissionReservation?.release();
    }
    catch (error) {
        await params.adapter.cleanupOnFailure({ phase: "register", state, error });
        return { ok: false, phase: "register", state, runId, error };
    }
    if (params.hookRunner?.hasHooks("subagent_progress")) {
        try {
            await params.hookRunner.runSubagentProgress({
                phase: "started",
                runId,
                childSessionKey: registration.childSessionKey,
                requester: params.progressOrigin,
            }, {
                runId,
                childSessionKey: registration.childSessionKey,
                requesterSessionKey: params.progressSessionKey,
            });
        }
        catch {
            // Presentation hooks are best-effort after the run is durably registered.
        }
    }
    return { ok: true, state, runId };
}
