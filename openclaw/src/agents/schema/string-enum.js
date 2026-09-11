/**
 * Provider-safe TypeBox string enum helpers.
 *
 * Emits flat `enum` schemas instead of `anyOf` unions so provider tool-schema validators accept them.
 */
import { Type } from "typebox";
export function stringEnum(values, options = {}) {
    const enumValues = Array.isArray(values)
        ? values
        : values && typeof values === "object"
            ? Object.values(values).filter((value) => typeof value === "string")
            : [];
    return enumValues.length === 0
        ? Type.Unsafe({ type: "string", ...options })
        : Type.Enum(enumValues, { type: "string", ...options });
}
export function optionalStringEnum(values, options = {}) {
    return Type.Optional(stringEnum(values, options));
}
