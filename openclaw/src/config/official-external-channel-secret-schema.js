/** Widens official external channel schemas for host-resolved SecretRef fields. */
import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";
import { getOfficialExternalChannelHostSchemaAllOf, getOfficialExternalChannelSecretContract, } from "../plugins/official-external-plugin-catalog.js";
import { cloneSchema } from "./schema.shared.js";
import { SecretRefSchema } from "./zod-schema.core.js";
const SECRET_REF_SCHEMA = SecretRefSchema.toJSONSchema({
    io: "input",
    target: "draft-07",
    unrepresentable: "any",
});
function asSchemaObject(value) {
    return asOptionalRecord(value);
}
function widenProperties(properties, fields) {
    if (!properties) {
        return;
    }
    for (const field of fields) {
        const current = asSchemaObject(properties[field]);
        if (current) {
            properties[field] = { anyOf: [current, cloneSchema(SECRET_REF_SCHEMA)] };
        }
    }
}
/** Keeps external plugin schemas honest while allowing host-resolved secret inputs. */
export function widenOfficialExternalChannelSecretSchema(params) {
    const contract = getOfficialExternalChannelSecretContract(params.channelId);
    const hostSchemaAllOf = getOfficialExternalChannelHostSchemaAllOf(params.channelId);
    if ((!contract && hostSchemaAllOf.length === 0) || !params.schema) {
        return params.schema;
    }
    const next = cloneSchema(params.schema);
    if (contract) {
        const fields = contract.fields.map((field) => field.field);
        widenProperties(next.properties, fields);
        const accounts = asSchemaObject(next.properties?.accounts);
        const accountSchema = asSchemaObject(accounts?.additionalProperties);
        widenProperties(accountSchema?.properties, fields);
    }
    if (hostSchemaAllOf.length > 0) {
        next.allOf = [
            ...(Array.isArray(next.allOf) ? next.allOf : []),
            ...hostSchemaAllOf.map((clause) => cloneSchema(clause)),
        ];
    }
    return next;
}
