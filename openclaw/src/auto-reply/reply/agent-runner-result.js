import { accountAgentTurn } from "./agent-runner-result-accounting.js";
import { completeReplyAgentRun } from "./agent-runner-result-complete.js";
import { prepareReplyAgentPayloads } from "./agent-runner-result-payloads.js";
export async function finalizeReplyAgentRun(context) {
    const accounting = await accountAgentTurn(context);
    const prepared = await prepareReplyAgentPayloads({ context, accounting });
    if (prepared.kind === "return") {
        return prepared.value;
    }
    return await completeReplyAgentRun({ context, accounting, prepared });
}
