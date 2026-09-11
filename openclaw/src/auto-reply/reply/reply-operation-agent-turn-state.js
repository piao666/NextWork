import { isReplyOperationSuperseded } from "./reply-operation-abort.js";
const agentTurns = new WeakMap();
export function recordReplyOperationAgentTurn(state, status, owner) {
    if (state) {
        agentTurns.set(state, { status, owner });
    }
}
export function resolveReplyOperationAgentTurn(state) {
    if (!state) {
        return undefined;
    }
    const turn = agentTurns.get(state);
    return isReplyOperationSuperseded(turn?.owner) ? "superseded" : turn?.status;
}
