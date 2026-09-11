// Shared doctor state helpers for previewing or applying config mutations.
import { inheritLegacyDefaultAgentId } from "../../../config/legacy.default-agent-owner.js";
/** Apply a config mutation to doctor state, writing cfg only in repair mode. */
export function applyDoctorConfigMutation(params) {
    if (params.mutation.changes.length === 0) {
        return params.state;
    }
    const config = inheritLegacyDefaultAgentId(params.state.candidate, params.mutation.config);
    return {
        cfg: params.shouldRepair ? config : params.state.cfg,
        candidate: config,
        pendingChanges: true,
        fixHints: !params.shouldRepair && params.fixHint
            ? [...params.state.fixHints, params.fixHint]
            : params.state.fixHints,
    };
}
