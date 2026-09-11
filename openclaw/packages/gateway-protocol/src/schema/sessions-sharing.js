import { Type } from "typebox";
import { closedObject } from "./closed-object.js";
import { NonEmptyString } from "./primitives.js";
import { SessionSharingRoleSchema, SessionVisibilitySchema } from "./sessions-sharing-values.js";
import { SessionCreatedActorSchema } from "./sessions.js";
/** A selectable sharing identity is a created actor with a durable id. */
export const SessionSharingIdentitySchema = closedObject({
    ...SessionCreatedActorSchema.properties,
    id: NonEmptyString,
});
export { SESSION_VISIBILITY_VALUES, SessionSharingRoleSchema, SessionVisibilitySchema, } from "./sessions-sharing-values.js";
export const SessionSharingActionSchema = Type.Union([
    Type.Literal("visibility"),
    Type.Literal("member-added"),
    Type.Literal("member-removed"),
]);
const SessionSharingTargetParamsSchema = {
    sessionKey: NonEmptyString,
    agentId: Type.Optional(NonEmptyString),
};
export const SessionVisibilitySetParamsSchema = closedObject({
    ...SessionSharingTargetParamsSchema,
    visibility: SessionVisibilitySchema,
});
export const SessionVisibilitySetResultSchema = closedObject({
    ok: Type.Literal(true),
    sessionKey: NonEmptyString,
    visibility: SessionVisibilitySchema,
});
export const SessionMembersListParamsSchema = closedObject(SessionSharingTargetParamsSchema);
export const SessionMemberSchema = closedObject({
    identityId: NonEmptyString,
    addedBy: NonEmptyString,
    addedAt: Type.Integer({ minimum: 0 }),
});
export const SessionMemberEvidenceSchema = Object.assign(closedObject({
    identityId: NonEmptyString,
    addedBy: Type.Optional(NonEmptyString),
    /** Explicit principal-less evidence; omission means no actor evidence was supplied. */
    addedByState: Type.Optional(Type.Literal("unknown")),
    addedAt: Type.Integer({ minimum: 0 }),
}), { not: { required: ["addedBy", "addedByState"] } });
export const SessionMembersListResultSchema = closedObject({
    sessionKey: NonEmptyString,
    owner: Type.Optional(SessionSharingIdentitySchema),
    members: Type.Array(SessionMemberSchema),
    identities: Type.Array(SessionSharingIdentitySchema),
    role: SessionSharingRoleSchema,
    allowedVisibilities: Type.Array(SessionVisibilitySchema),
});
export const SessionMembersListEvidenceResultSchema = closedObject({
    sessionKey: NonEmptyString,
    owner: Type.Optional(SessionSharingIdentitySchema),
    members: Type.Array(SessionMemberEvidenceSchema),
    identities: Type.Array(SessionSharingIdentitySchema),
    role: SessionSharingRoleSchema,
    allowedVisibilities: Type.Array(SessionVisibilitySchema),
});
export const SessionMemberAddParamsSchema = closedObject({
    ...SessionSharingTargetParamsSchema,
    identityId: NonEmptyString,
});
export const SessionMemberRemoveParamsSchema = SessionMemberAddParamsSchema;
export const SessionMemberMutationResultSchema = closedObject({
    ok: Type.Literal(true),
    sessionKey: NonEmptyString,
    identityId: NonEmptyString,
});
const SessionSharingEventTargetFields = {
    action: SessionSharingActionSchema,
    sessionKey: NonEmptyString,
    agentId: NonEmptyString,
};
const SessionSharingEventChangeFields = {
    visibility: Type.Optional(SessionVisibilitySchema),
    identityId: Type.Optional(NonEmptyString),
    ts: Type.Integer({ minimum: 0 }),
};
/** Original sharing event contract. Older generated clients require `actor`. */
export const SessionSharingEventSchema = closedObject({
    ...SessionSharingEventTargetFields,
    actor: SessionSharingIdentitySchema,
    ...SessionSharingEventChangeFields,
});
/** Principal-less sharing changes use a distinct additive event name. */
export const SessionSharingEvidenceEventSchema = closedObject({
    ...SessionSharingEventTargetFields,
    /** Explicit principal-less evidence; omission means no actor evidence was supplied. */
    actorState: Type.Optional(Type.Literal("unknown")),
    ...SessionSharingEventChangeFields,
});
