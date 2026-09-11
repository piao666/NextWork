import { validateJsonSchemaValue } from "../../../plugins/schema-validator.js";
export function validateStructuredOutputSchema(schema) {
    try {
        validateJsonSchemaValue({
            schema: schema,
            cacheKey: "swarm-output-schema-preflight",
            value: {},
            cache: false,
        });
        return undefined;
    }
    catch (error) {
        return `Invalid sessions_spawn outputSchema: ${error instanceof Error ? error.message : String(error)}`;
    }
}
