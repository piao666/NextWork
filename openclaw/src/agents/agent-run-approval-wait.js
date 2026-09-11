import { onAgentEvent } from "../infra/agent-events.js";
export function observeAgentRunApprovalWait(params) {
    const approvals = new Set();
    let pausedAtMs = 0;
    let unsubscribe = () => { };
    const state = {
        pending: false,
        pausedMs: 0,
        dispose: () => {
            unsubscribe();
            state.onChange = undefined;
        },
    };
    if (!params.runId) {
        return state;
    }
    // Lifecycle facts pause scheduling only; the original admitted run retains all authority.
    unsubscribe = onAgentEvent((event) => {
        if (event.runId !== params.runId ||
            event.stream !== "lifecycle" ||
            (params.sessionId && event.sessionId && event.sessionId !== params.sessionId)) {
            return;
        }
        const approvalId = event.data.approvalId;
        if (typeof approvalId !== "string" || !approvalId) {
            return;
        }
        if (event.data.phase === "waiting-approval") {
            approvals.add(approvalId);
        }
        else if (event.data.phase === "approval-resolved") {
            approvals.delete(approvalId);
        }
        else {
            return;
        }
        const pending = approvals.size > 0;
        if (pending === state.pending) {
            return;
        }
        if (pending) {
            pausedAtMs = Date.now();
        }
        else {
            state.pausedMs += Date.now() - pausedAtMs;
        }
        state.pending = pending;
        state.onChange?.(pending);
    });
    return state;
}
