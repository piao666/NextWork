import { Type } from "typebox";
import { closedObject } from "./closed-object.js";
const TaskIdSchema = Type.String({ minLength: 1, maxLength: 128 });
const TaskTitleSchema = Type.String({ minLength: 1, maxLength: 60, pattern: "\\S" });
const TaskPromptSchema = Type.String({ minLength: 1, maxLength: 32768, pattern: "\\S" });
const TaskTldrSchema = Type.String({ minLength: 1, maxLength: 1024, pattern: "\\S" });
const TaskCwdSchema = Type.String({ minLength: 1, maxLength: 4096 });
const TaskSessionKeySchema = Type.String({ minLength: 1, maxLength: 512 });
const TaskAgentIdSchema = Type.String({ minLength: 1, maxLength: 128 });
const TaskSuggestionAcceptanceModeSchema = Type.Enum({
    WORKTREE: "worktree",
    LOCAL: "local",
    CLOUD: "cloud",
    SESSION: "session",
}, { type: "string" });
/** One model-proposed follow-up task waiting for operator action. */
export const TaskSuggestionSchema = closedObject({
    id: TaskIdSchema,
    title: TaskTitleSchema,
    prompt: TaskPromptSchema,
    tldr: TaskTldrSchema,
    cwd: TaskCwdSchema,
    sessionKey: TaskSessionKeySchema,
    agentId: Type.Optional(TaskAgentIdSchema),
    createdAt: Type.Integer({ minimum: 0 }),
});
/** Lists pending suggestions, optionally narrowed to one source session. */
export const TaskSuggestionsListParamsSchema = closedObject({
    sessionKey: Type.Optional(TaskSessionKeySchema),
    agentId: Type.Optional(TaskAgentIdSchema),
});
export const TaskSuggestionsListResultSchema = closedObject({
    suggestions: Type.Array(TaskSuggestionSchema),
});
/** Creates a pending suggestion without starting any work. */
export const TaskSuggestionsCreateParamsSchema = closedObject({
    title: TaskTitleSchema,
    prompt: TaskPromptSchema,
    tldr: TaskTldrSchema,
    cwd: TaskCwdSchema,
    sessionKey: TaskSessionKeySchema,
    agentId: Type.Optional(TaskAgentIdSchema),
});
export const TaskSuggestionsCreateResultSchema = closedObject({
    taskId: TaskIdSchema,
    suggestion: TaskSuggestionSchema,
});
export const TaskSuggestionResolutionSchema = Type.Union([
    Type.Literal("dismissed"),
    Type.Literal("accepted"),
    Type.Literal("expired"),
]);
/** Atomically claims a pending suggestion and starts it in the requested execution mode. */
export const TaskSuggestionsAcceptParamsSchema = closedObject({
    taskId: TaskIdSchema,
    mode: Type.Optional(TaskSuggestionAcceptanceModeSchema),
    cloudProfileId: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
});
export const TaskSuggestionsAcceptResultSchema = closedObject({
    taskId: TaskIdSchema,
    key: TaskSessionKeySchema,
});
/** Removes a pending suggestion without starting work. */
export const TaskSuggestionsDismissParamsSchema = closedObject({
    taskId: TaskIdSchema,
    reason: Type.Optional(Type.String({ maxLength: 1024 })),
});
export const TaskSuggestionsDismissResultSchema = closedObject({
    taskId: TaskIdSchema,
    dismissed: Type.Boolean(),
});
/** Live update emitted when a pending suggestion is created or resolved. */
export const TaskSuggestionEventSchema = Type.Union([
    closedObject({ action: Type.Literal("created"), suggestion: TaskSuggestionSchema }),
    closedObject({
        action: Type.Literal("resolved"),
        taskId: TaskIdSchema,
        resolution: TaskSuggestionResolutionSchema,
    }),
]);
