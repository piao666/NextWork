import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv-provider.js";
import { normalizeJsonSchemaForTypeBox } from "@openclaw/normalization-core/json-schema";
import { Compile } from "typebox/compile";
import { toErrorObject } from "../infra/errors.js";
import { findJsonSchemaShapeError } from "../shared/json-schema-defaults.js";
const DRAFT_2020_12_SCHEMA = "https://json-schema.org/draft/2020-12/schema";
function isDraft202012Schema(schema) {
    return schema.$schema === DRAFT_2020_12_SCHEMA;
}
function formatTypeBoxErrors(errors) {
    return (errors
        .map((error) => {
        const message = error.message?.trim() || "schema validation failed";
        return error.instancePath ? `${error.instancePath} ${message}` : message;
    })
        .join(", ") || "schema validation failed");
}
const schemaMapKeywords = new Set([
    "$defs",
    "definitions",
    "dependentSchemas",
    "patternProperties",
    "properties",
]);
const schemaValueKeywords = new Set([
    "additionalItems",
    "additionalProperties",
    "contains",
    "else",
    "if",
    "items",
    "not",
    "propertyNames",
    "then",
    "unevaluatedItems",
    "unevaluatedProperties",
]);
const schemaArrayKeywords = new Set(["allOf", "anyOf", "oneOf", "prefixItems"]);
function stripSchemaMapFormats(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        return value;
    }
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, stripJsonSchemaFormats(entry)]));
}
function expandJsonSchemaTypeArray(schema) {
    const { type, ...rest } = schema;
    if (!Array.isArray(type)) {
        return schema;
    }
    return {
        anyOf: type.map((entry) => Object.assign({}, rest, { type: entry })),
    };
}
function stripJsonSchemaFormats(schema) {
    if (Array.isArray(schema)) {
        return schema.map((entry) => stripJsonSchemaFormats(entry));
    }
    if (!schema || typeof schema !== "object") {
        return schema;
    }
    const normalizedSchema = expandJsonSchemaTypeArray(schema);
    return Object.fromEntries(Object.entries(normalizedSchema)
        .filter(([key]) => key !== "format")
        .map(([key, value]) => {
        if (schemaMapKeywords.has(key)) {
            return [key, stripSchemaMapFormats(value)];
        }
        if (key === "dependencies") {
            return [key, stripSchemaMapFormats(value)];
        }
        if (schemaValueKeywords.has(key) || schemaArrayKeywords.has(key)) {
            return [key, stripJsonSchemaFormats(value)];
        }
        return [key, value];
    }));
}
/** MCP SDK validator with draft-2020-12 support for external tool schemas. */
export function createMcpJsonSchemaValidator() {
    const defaultValidator = new AjvJsonSchemaValidator();
    return {
        getValidator(schema) {
            if (!isDraft202012Schema(schema)) {
                return defaultValidator.getValidator(schema);
            }
            let validator;
            try {
                const schemaError = findJsonSchemaShapeError(schema);
                if (schemaError) {
                    throw new Error(schemaError);
                }
                validator = Compile(normalizeJsonSchemaForTypeBox(stripJsonSchemaFormats(schema)));
            }
            catch (error) {
                const setupError = toErrorObject(error, "schema setup failed");
                throw new Error(`Invalid MCP draft-2020-12 JSON Schema: ${setupError.message}`, {
                    cause: error,
                });
            }
            return (input) => {
                const valid = validator.Check(input);
                if (valid) {
                    return { valid: true, data: input, errorMessage: undefined };
                }
                return {
                    valid: false,
                    data: undefined,
                    errorMessage: formatTypeBoxErrors([...validator.Errors(input)]),
                };
            };
        },
    };
}
