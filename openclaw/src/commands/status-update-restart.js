// Formats update-restart sentinel state for status reports.
// The sentinel is written by update flows; status only turns it into operator-facing hints.
import { CONTROL_PLANE_UPDATE_HANDOFF_STARTED_REASON, CONTROL_PLANE_UPDATE_RESTART_HEALTH_PENDING_REASON, } from "../infra/update-control-plane-sentinel.js";
function readReason(payload) {
    const reason = payload.stats?.reason;
    return typeof reason === "string" && reason.trim().length > 0 ? reason : null;
}
function readAfterVersion(payload) {
    const version = payload.stats?.after?.version;
    return typeof version === "string" && version.trim().length > 0 ? version : null;
}
/** Returns the one-line update restart status value, or null when no update sentinel applies. */
export function formatUpdateRestartStatusValue(payload, opts = {}) {
    if (!payload || payload.kind !== "update") {
        return null;
    }
    const age = opts.formatTimeAgo && Number.isFinite(payload.ts)
        ? ` · ${opts.formatTimeAgo(Math.max(0, (opts.nowMs ?? Date.now()) - payload.ts))}`
        : "";
    const reason = readReason(payload);
    const warn = opts.warn ?? ((value) => value);
    const ok = opts.ok ?? ((value) => value);
    const muted = opts.muted ?? ((value) => value);
    if (payload.status === "error") {
        return warn(`failed · ${reason ?? "restart failed"} · run openclaw gateway status --deep${age}`);
    }
    if (payload.status === "skipped") {
        if (reason === CONTROL_PLANE_UPDATE_HANDOFF_STARTED_REASON) {
            // Handoff already started in the control plane; gateway restart should not be duplicated.
            return warn(`handoff running · gateway restart pending · run openclaw update status${age}`);
        }
        if (reason === CONTROL_PLANE_UPDATE_RESTART_HEALTH_PENDING_REASON) {
            // Restart completed enough to defer, but health proof still needs a deep gateway check.
            return warn(`restart pending health verification · run openclaw gateway status --deep${age}`);
        }
        return muted(`skipped · ${reason ?? "restart skipped"}${age}`);
    }
    const version = readAfterVersion(payload);
    return ok(`verified${version ? ` · gateway ${version}` : ""}${age}`);
}
/** Returns follow-up action lines for update restart failures or pending handoffs. */
export function formatUpdateRestartActionLines(payload) {
    if (!payload || payload.kind !== "update") {
        return [];
    }
    if (payload.status === "error") {
        return [
            "Update restart failed; run openclaw gateway status --deep.",
            "If the service is down, run openclaw gateway restart or openclaw gateway install --force.",
        ];
    }
    const reason = readReason(payload);
    if (payload.status === "skipped" &&
        (reason === CONTROL_PLANE_UPDATE_HANDOFF_STARTED_REASON ||
            reason === CONTROL_PLANE_UPDATE_RESTART_HEALTH_PENDING_REASON)) {
        return [
            "Update restart is still pending; run openclaw update status --json for handoff state.",
            "If it stays pending, run openclaw gateway status --deep.",
        ];
    }
    return [];
}
