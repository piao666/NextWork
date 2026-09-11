import { Type } from "typebox";
export function closedObject(properties) {
    return Type.Object(properties, { additionalProperties: false });
}
