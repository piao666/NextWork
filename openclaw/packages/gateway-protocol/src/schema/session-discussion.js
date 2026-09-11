import { Type } from "typebox";
import { closedObject } from "./closed-object.js";
import { NonEmptyString } from "./primitives.js";
export const SessionDiscussionStateSchema = Type.Union([
    Type.Literal("none"),
    Type.Literal("available"),
    Type.Literal("open"),
]);
export const SessionDiscussionInfoSchema = closedObject({
    state: SessionDiscussionStateSchema,
    embedUrl: Type.Optional(Type.String()),
    openUrl: Type.Optional(Type.String()),
});
export const SessionDiscussionInfoParamsSchema = closedObject({
    sessionKey: NonEmptyString,
    agentId: Type.Optional(NonEmptyString),
});
export const SessionDiscussionOpenParamsSchema = closedObject({
    sessionKey: NonEmptyString,
    agentId: Type.Optional(NonEmptyString),
});
export const SessionDiscussionInfoResultSchema = SessionDiscussionInfoSchema;
export const SessionDiscussionOpenResultSchema = SessionDiscussionInfoSchema;
