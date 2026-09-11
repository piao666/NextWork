import { agentRunHandler } from "./agent-run-handler.js";
import { agentWaitHandler } from "./agent-wait.js";
export const agentHandlers = {
    agent: agentRunHandler,
    "agent.wait": agentWaitHandler,
};
