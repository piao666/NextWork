import { requestJsonlSocket } from "./jsonl-socket.js";
export async function requestExecApprovalViaSocket(params) {
    const { socketPath, token, request } = params;
    if (!socketPath || !token) {
        return null;
    }
    const timeoutMs = params.timeoutMs ?? 15000;
    const payload = JSON.stringify({
        type: "request",
        token,
        id: crypto.randomUUID(),
        request,
    });
    return await requestJsonlSocket({
        socketPath,
        requestLine: payload,
        timeoutMs,
        accept: (value) => {
            const msg = value;
            if (msg?.type === "decision" && msg.decision) {
                return msg.decision;
            }
            return undefined;
        },
    });
}
