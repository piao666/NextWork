/**
 * Shared TypeBox schema helpers for agent tools.
 *
 * Tool definitions use these helpers for channel targets and common optional
 * numeric fields so provider-facing schemas stay consistent.
 */
import { Type } from "typebox";
import { CHANNEL_TARGET_DESCRIPTION, CHANNEL_TARGETS_DESCRIPTION, } from "../../infra/outbound/channel-target.js";
export { optionalStringEnum, stringEnum } from "./string-enum.js";
/** Builds a schema for one outbound channel target. */
export function channelTargetSchema(options) {
    return Type.String({
        description: options?.description ?? CHANNEL_TARGET_DESCRIPTION,
    });
}
/** Builds a schema for multiple outbound channel targets. */
export function channelTargetsSchema(options) {
    return Type.Array(channelTargetSchema({ description: options?.description ?? CHANNEL_TARGETS_DESCRIPTION }));
}
/** Builds an optional finite number schema with caller-provided metadata. */
export function optionalFiniteNumberSchema(options = {}) {
    return Type.Optional(Type.Number(options));
}
/** Builds an optional positive integer schema. */
export function optionalPositiveIntegerSchema(options = {}) {
    return Type.Optional(Type.Integer({
        minimum: 1,
        ...options,
    }));
}
/** Builds an optional non-negative integer schema. */
export function optionalNonNegativeIntegerSchema(options = {}) {
    return Type.Optional(Type.Integer({
        minimum: 0,
        ...options,
    }));
}
