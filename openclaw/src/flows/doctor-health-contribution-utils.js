import { resolveAgentWorkspaceDir, tryResolveSoleAgentId } from "../agents/agent-scope.js";
import { isLegacyParentWritableUpdateDoctorPass } from "../commands/doctor/shared/update-phase.js";
export function isUpdateDoctorRun(env) {
    const value = env.OPENCLAW_UPDATE_IN_PROGRESS;
    return value === "1" || value === "true";
}
export function resolveDoctorMode(cfg) {
    return cfg.gateway?.mode === "remote" ? "remote" : "local";
}
export function resolveDoctorWorkspaceDir(cfg, env = process.env) {
    const agentId = tryResolveSoleAgentId(cfg);
    return agentId ? resolveAgentWorkspaceDir(cfg, agentId, env) : undefined;
}
export function resolveLegacyParentVersionOverride(ctx) {
    if (!isLegacyParentWritableUpdateDoctorPass(ctx.env ?? process.env)) {
        return {};
    }
    const version = ctx.configResult.sourceLastTouchedVersion?.trim();
    return version ? { lastTouchedVersionOverride: version } : {};
}
