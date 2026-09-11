import { Type } from "typebox";
export const SESSION_VISIBILITY_VALUES = ["shared", "read-only", "suggest", "draft"];
export const SessionVisibilitySchema = Type.Union([
    Type.Literal("shared"),
    Type.Literal("read-only"),
    Type.Literal("suggest"),
    Type.Literal("draft"),
]);
export const SessionSharingRoleSchema = Type.Union([
    Type.Literal("admin"),
    Type.Literal("owner"),
    Type.Literal("member"),
    Type.Literal("viewer"),
]);
