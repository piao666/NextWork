import { resolveGlobalMap } from "../shared/global-singleton.js";
/** ACP child keys deduplicate task rows; symbols keep anonymous starts distinct. */
const pendingChildAdmissions = resolveGlobalMap(Symbol.for("openclaw.pendingChildAdmissions"), "close-only");
export function reserveChildAdmissionSlot(params) {
    const pending = pendingChildAdmissions.get(params.controllerSessionKey) ?? new Set();
    const pendingChildSessionKeys = new Set([...pending].filter((sessionKey) => typeof sessionKey === "string"));
    const admission = params.resolveAdmission(pending.size, pendingChildSessionKeys);
    if (!admission.ok) {
        return admission;
    }
    const reservation = params.childSessionKey ?? Symbol("pending child admission");
    pending.add(reservation);
    pendingChildAdmissions.set(params.controllerSessionKey, pending);
    return {
        ...admission,
        release() {
            if (!pending.delete(reservation)) {
                return;
            }
            if (pending.size === 0) {
                pendingChildAdmissions.delete(params.controllerSessionKey);
            }
        },
    };
}
const rejectChildAdmission = (governingCap, error) => ({ ok: false, governingCap, error });
export function resolveChildAdmission(params) {
    if (params.callerDepth >= params.maxSpawnDepth) {
        return rejectChildAdmission("subagents.maxSpawnDepth", `sessions_spawn is not allowed at this depth (current depth: ${params.callerDepth}, max: ${params.maxSpawnDepth}; agents.defaults.subagents.maxSpawnDepth).`);
    }
    if (params.collect && params.totalChildren >= params.maxTotalChildren) {
        return rejectChildAdmission("tools.swarm.maxTotalPerGroup", `sessions_spawn reached tools.swarm.maxTotalPerGroup (${params.totalChildren}/${params.maxTotalChildren}).`);
    }
    if (params.activeChildren < params.maxActiveChildren) {
        return { ok: true };
    }
    return params.collect
        ? rejectChildAdmission("tools.swarm.maxChildrenPerGroup", `sessions_spawn reached tools.swarm.maxChildrenPerGroup (${params.activeChildren}/${params.maxActiveChildren}).`)
        : rejectChildAdmission("subagents.maxChildrenPerAgent", `sessions_spawn has reached max active children for this session (${params.activeChildren}/${params.maxActiveChildren}; agents.defaults.subagents.maxChildrenPerAgent).`);
}
