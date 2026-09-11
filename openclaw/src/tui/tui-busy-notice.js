const TUI_AGENT_BUSY_MESSAGE = "agent is busy — press Esc to abort before sending a new message";
export function addBlockedChatSubmitNotice(chatLog) {
    chatLog.addSystem(TUI_AGENT_BUSY_MESSAGE, { coalesceConsecutive: true });
}
