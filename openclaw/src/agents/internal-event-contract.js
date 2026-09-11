// Internal event discriminants shared by runtime event producers and prompt
// formatters. Keep values stable because they cross agent runtime boundaries.
export const AGENT_INTERNAL_EVENT_TYPE_TASK_COMPLETION = "task_completion";
const AGENT_INTERNAL_EVENT_SOURCES = [
    "subagent",
    "cron",
    "image_generation",
    "video_generation",
    "music_generation",
];
const AGENT_INTERNAL_EVENT_STATUSES = ["ok", "timeout", "error", "unknown"];
const GENERATED_MEDIA_COMPLETION_SOURCES = new Set([
    "image_generation",
    "video_generation",
    "music_generation",
]);
/** Identifies completion events that can resume an exact cron run. */
export function hasGeneratedMediaCompletionEvent(events) {
    return Boolean(events?.some((event) => event.type === AGENT_INTERNAL_EVENT_TYPE_TASK_COMPLETION &&
        GENERATED_MEDIA_COMPLETION_SOURCES.has(event.source)));
}
