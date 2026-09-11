/**
 * Shared built-in session tool input/detail contracts.
 *
 * Keeps tool factories, renderers, and callers aligned on typed payload and metadata shapes.
 */
import { Type } from "typebox";
export function formatFullOutputFooter(path) {
    return `Full output: ${path}`;
}
const readContinuationFields = {
    offset: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })),
};
export const ReadToolContinuationSchema = Type.Union([
    Type.Object({ kind: Type.Literal("line"), ...readContinuationFields }, { additionalProperties: false }),
    Type.Object({
        kind: Type.Literal("cursor"),
        ...readContinuationFields,
        cursor: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
    }, { additionalProperties: false }),
]);
