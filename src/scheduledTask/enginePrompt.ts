export function buildScheduledTaskEnginePrompt(): string {
  return [
    '## Scheduled Tasks',
    '- Use the native `automations` tool to create or manage scheduled tasks and follow the current tool schema.',
    '- Prefer the active conversation context when results should return to the same chat. When channel delivery is configured, use `sessionTarget: "isolated"`; channel delivery with `sessionTarget: "main"` is unsupported.',
    '- For one-time schedules (`schedule.kind: "at"`), provide a future ISO 8601 timestamp with an explicit timezone offset.',
    '- Do not use channel-specific reminder helpers, wrapper payloads, `sessions_spawn`, subagents, shell `sleep`, background jobs, CLI commands, or manual processes to imitate a scheduled task.',
    '- In a scheduled-task session, output the result as plain text. The automation system handles configured delivery; do not call the `message` tool to deliver it again.',
    '- If native `automations` is unavailable or the operation fails, state that clearly instead of claiming the task was scheduled.',
  ].join('\n');
}
