import { normalizeToolParameterSchema, } from "@openclaw/ai/internal/openai";
/**
 * Tool schema normalization wrappers.
 * Applies provider-compatible parameter schema cleanup while preserving
 * identity-backed metadata on normalized tools.
 */
import { copyAgentToolMetadata } from "./agent-tool-metadata.js";
function isObjectSchemaWithNoRequiredParams(schema) {
    if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
        return false;
    }
    const record = schema;
    const type = record.type;
    const hasObjectType = type === "object" || (Array.isArray(type) && type.some((entry) => entry === "object"));
    if (!hasObjectType) {
        return false;
    }
    return !schemaHasRequiredParams(record);
}
function schemaHasRequiredParams(schema) {
    if (Array.isArray(schema.required) && schema.required.length > 0) {
        return true;
    }
    for (const key of ["allOf", "anyOf", "oneOf"]) {
        const variants = schema[key];
        if (!Array.isArray(variants)) {
            continue;
        }
        if (variants.some((variant) => variant !== null &&
            typeof variant === "object" &&
            !Array.isArray(variant) &&
            schemaHasRequiredParams(variant))) {
            return true;
        }
    }
    return false;
}
/** Normalize a tool's parameter schema for the selected provider/model. */
export function normalizeToolParameters(tool, options) {
    const schema = tool.parameters && typeof tool.parameters === "object"
        ? tool.parameters
        : undefined;
    if (!schema) {
        return tool;
    }
    const parameters = normalizeToolParameterSchema(schema, options);
    const normalized = { ...tool, parameters };
    if (isObjectSchemaWithNoRequiredParams(parameters)) {
        normalized.prepareArguments = (args) => {
            const prepared = tool.prepareArguments ? tool.prepareArguments(args) : args;
            return prepared === null || prepared === undefined ? {} : prepared;
        };
    }
    return copyAgentToolMetadata(tool, normalized);
}
