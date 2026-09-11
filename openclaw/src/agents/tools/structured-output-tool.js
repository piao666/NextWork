import { Type } from "typebox";
import { validateJsonSchemaValue } from "../../plugins/schema-validator.js";
import { jsonResult, ToolInputError } from "./common.js";
const states = new Map();
function formatSchemaError(errors) {
    return errors
        .slice(0, 3)
        .map((error) => error.text)
        .join("; ");
}
export function peekSwarmStructuredOutput(runId) {
    const state = states.get(runId);
    return state ? structuredClone(state) : undefined;
}
export function consumeSwarmStructuredOutput(runId) {
    const state = peekSwarmStructuredOutput(runId);
    states.delete(runId);
    return state;
}
export function createStructuredOutputTool(params) {
    const requestedSchema = JSON.stringify(params.schema);
    if (params.initialState && !states.has(params.runId)) {
        states.set(params.runId, structuredClone(params.initialState));
    }
    const commitState = (next) => {
        const previous = states.get(params.runId);
        states.set(params.runId, next);
        try {
            params.onStateChange?.(structuredClone(next));
        }
        catch (error) {
            if (previous) {
                states.set(params.runId, previous);
            }
            else {
                states.delete(params.runId);
            }
            throw new ToolInputError(`Failed to persist structured_output: ${error instanceof Error ? error.message : String(error)}`);
        }
    };
    return {
        label: "Structured Output",
        name: "structured_output",
        // Per-run collector contract: must be callable without discovery, and its
        // schema-dump description would only pollute the search index.
        catalogMode: "direct-only",
        displaySummary: "Record the collector result.",
        description: `Call exactly once as {"result": ...}, where result matches this JSON Schema: ${requestedSchema}`,
        // Runtime argument validation must reach execute so invalid attempts consume
        // the durable one-retry budget. Providers still require every tool property to
        // declare a JSON type before they will send the request.
        parameters: Type.Object({
            result: Type.Unsafe({
                type: ["object", "array", "string", "number", "boolean", "null"],
            }),
        }, { additionalProperties: false }),
        execute: async (_toolCallId, args) => {
            const prior = states.get(params.runId);
            if (prior?.structured !== undefined) {
                throw new ToolInputError("structured_output already recorded for this run");
            }
            if (prior && prior.invalidAttempts >= 2) {
                return jsonResult({ status: "rejected", success: false, schemaError: prior.schemaError });
            }
            let validation;
            try {
                validation = validateJsonSchemaValue({
                    schema: params.schema,
                    cacheKey: `swarm-structured-output:${params.runId}`,
                    value: args.result,
                });
            }
            catch (error) {
                throw new ToolInputError(`Invalid sessions_spawn outputSchema: ${error instanceof Error ? error.message : String(error)}`);
            }
            if (validation.ok) {
                commitState({ structured: validation.value, invalidAttempts: 0 });
                return jsonResult({ status: "recorded" });
            }
            const invalidAttempts = (prior?.invalidAttempts ?? 0) + 1;
            const schemaError = formatSchemaError(validation.errors);
            commitState({ structured: undefined, invalidAttempts, schemaError });
            if (invalidAttempts === 1) {
                throw new ToolInputError(`structured_output validation failed: ${schemaError}. Retry once with a corrected final result.`);
            }
            return jsonResult({ status: "rejected", success: false, schemaError });
        },
    };
}
const testing = {
    readSwarmStructuredOutput: peekSwarmStructuredOutput,
    reset() {
        states.clear();
    },
};
if (process.env.VITEST || process.env.NODE_ENV === "test") {
    globalThis[Symbol.for("openclaw.structuredOutputToolTestApi")] =
        { testing };
}
