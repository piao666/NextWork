import { isChatStopCommandText } from "../gateway/chat-abort.js";
export function beginPendingSubmit(state, runId, text) {
    state.pendingSubmit = { phase: "sending", runId, draftText: text };
}
export function acceptPendingSubmit(params) {
    const pending = params.state.pendingSubmit;
    if (!pending || pending.phase !== "sending" || pending.runId !== params.provisionalRunId) {
        return false;
    }
    params.state.pendingSubmit = {
        phase: "accepted",
        runId: params.acceptedRunId,
        draftText: params.preserveDraft ? pending.draftText : null,
    };
    return true;
}
export function clearPendingSubmit(state, runId) {
    const pending = state.pendingSubmit;
    if (!pending || (runId !== undefined && pending.runId !== runId)) {
        return false;
    }
    state.pendingSubmit = null;
    return true;
}
export function clearPendingSubmitDraft(state, runId) {
    const pending = state.pendingSubmit;
    if (pending?.phase !== "accepted" || pending.runId !== runId || pending.draftText === null) {
        return false;
    }
    state.pendingSubmit = { ...pending, draftText: null };
    return true;
}
export function hasPendingSubmit(state) {
    return state.pendingSubmit !== null;
}
export function getPendingSubmitAcceptedRunId(state) {
    return state.pendingSubmit?.phase === "accepted" ? state.pendingSubmit.runId : null;
}
export function getPendingSubmitDraft(state) {
    const pending = state.pendingSubmit;
    if (!pending || pending.draftText === null) {
        return null;
    }
    return { runId: pending.runId, text: pending.draftText };
}
export function reconcilePendingSubmitHistory(state, reconciledRunIds) {
    const runId = state.pendingSubmit?.runId;
    if (!runId || !new Set(reconciledRunIds).has(runId)) {
        return false;
    }
    // History proves the Gateway accepted this submit even if reconnect hid
    // its registration event. Release the admission gate or the idle TUI stays blocked.
    state.pendingSubmit = null;
    return true;
}
export function resolveTuiChatSubmitAdmission(params) {
    if (!params.isConnected) {
        return { status: "blocked", reason: "disconnected" };
    }
    if (isChatStopCommandText(params.message) &&
        (params.activeChatRunId || params.pendingSubmit?.phase === "accepted")) {
        return { status: "allowed" };
    }
    return params.pendingSubmit ? { status: "blocked", reason: "pending" } : { status: "allowed" };
}
export function disconnectedTuiChatSubmitMessage(local) {
    return local
        ? "local runtime not ready — message not sent"
        : "not connected to gateway — message not sent";
}
