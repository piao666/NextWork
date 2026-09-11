import { Type } from "typebox";
import { closedObject } from "./closed-object.js";
import { NonEmptyString } from "./primitives.js";
const PortalSummaryIdentityFields = {
    id: NonEmptyString,
    title: NonEmptyString,
    port: Type.Integer({ minimum: 1, maximum: 65535 }),
    listenPort: Type.Integer({ minimum: 1, maximum: 65535 }),
};
const PortalSummaryMetadataFields = {
    publicUrl: NonEmptyString,
    path: Type.Optional(Type.String({ pattern: "^/" })),
    description: Type.Optional(Type.String()),
    origin: Type.Optional(Type.String()),
    createdAtMs: Type.Integer({ minimum: 0 }),
};
export const PortalSummarySchema = closedObject({
    ...PortalSummaryIdentityFields,
    tokenQuery: Type.Optional(NonEmptyString),
    url: Type.Optional(NonEmptyString),
    ...PortalSummaryMetadataFields,
});
export const PortalListParamsSchema = closedObject({});
export const PortalListResultSchema = closedObject({
    portals: Type.Array(PortalSummarySchema),
});
export const PortalOpenParamsSchema = closedObject({
    port: Type.Integer({ minimum: 1, maximum: 65535 }),
    title: Type.Optional(NonEmptyString),
    description: Type.Optional(Type.String()),
    path: Type.Optional(Type.String({ pattern: "^/" })),
});
export const PortalOpenResultSchema = closedObject({
    ...PortalSummaryIdentityFields,
    tokenQuery: NonEmptyString,
    url: NonEmptyString,
    ...PortalSummaryMetadataFields,
});
export const PortalCloseParamsSchema = closedObject({ id: NonEmptyString });
export const PortalCloseResultSchema = closedObject({ closed: Type.Boolean() });
export const PortalChangedEventSchema = closedObject({
    portals: Type.Array(PortalSummarySchema),
});
