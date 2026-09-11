/**
 * Channel config schema helpers.
 *
 * Builds common zod/JSON schema shapes and parses runtime config issues for channel plugins.
 */
import { z } from "zod";
import { ToolPolicySchema } from "../../config/zod-schema.agent-runtime.js";
import { DmPolicySchema } from "../../config/zod-schema.core.js";
import { parseJsonSchemaIssuePath, validateJsonSchemaValue, } from "../../plugins/schema-validator.js";
/** Shared allowlist entry shape for channel sender/user ids. */
const AllowFromEntrySchema = z.union([z.string(), z.number()]);
/** Optional allowlist array used by channel config schema builders. */
export const AllowFromListSchema = z.array(AllowFromEntrySchema).optional();
/** Canonical per-group/room channel policy shape. */
export const ChannelGroupEntrySchema = z
    .object({
    requireMention: z.boolean().optional(),
    tools: ToolPolicySchema,
    toolsBySender: z.record(z.string(), ToolPolicySchema).optional(),
    skills: z.array(z.string()).optional(),
    enabled: z.boolean().optional(),
    allowFrom: AllowFromListSchema,
    systemPrompt: z.string().optional(),
})
    .strict();
/** Extend the canonical group/room policy shape with channel-owned fields. */
export function buildGroupEntrySchema(extraShape, options) {
    const omitted = new Set(options?.omit ?? []);
    const baseShape = Object.fromEntries(Object.entries(ChannelGroupEntrySchema.shape).filter(([key]) => !omitted.has(key)));
    return z.object({ ...baseShape, ...(extraShape ?? {}) }).strict();
}
/** Build the common nested DM config block used by channel account schemas. */
export function buildNestedDmConfigSchema(extraShape) {
    const baseShape = {
        enabled: z.boolean().optional(),
        policy: DmPolicySchema.optional(),
        allowFrom: AllowFromListSchema,
    };
    return z.object(extraShape ? { ...baseShape, ...extraShape } : baseShape).optional();
}
/** Add `accounts` catchall and `defaultAccount` fields to a channel account schema. */
export function buildCatchallMultiAccountChannelSchema(accountSchema) {
    return buildMultiAccountChannelSchema(accountSchema, {
        accountsMode: "catchall",
    });
}
/** Add the standard accounts/defaultAccount envelope and optional shared account/root refinement. */
export function buildMultiAccountChannelSchema(baseSchema, options = {}) {
    const refine = options.refine;
    const rawAccountSchema = options.accountSchema ?? baseSchema;
    const accountSchema = refine
        ? rawAccountSchema.superRefine((value, ctx) => {
            return refine(value, ctx);
        })
        : rawAccountSchema;
    const accountValueSchema = options.optionalAccount ? accountSchema.optional() : accountSchema;
    const accountsSchema = options.accountsMode === "catchall"
        ? z.object({}).catchall(accountValueSchema).optional()
        : z.record(z.string(), accountValueSchema).optional();
    const channelSchema = baseSchema.extend({
        accounts: accountsSchema,
        defaultAccount: z.string().optional(),
    });
    return (refine
        ? channelSchema.superRefine((value, ctx) => {
            // Generic Zod extension widens the callback value; the runtime value and context stay intact.
            return refine(value, ctx);
        })
        : channelSchema);
}
function cloneRuntimeIssue(issue) {
    const record = issue && typeof issue === "object" ? issue : {};
    const path = Array.isArray(record.path)
        ? record.path.filter((segment) => {
            const kind = typeof segment;
            return kind === "string" || kind === "number";
        })
        : undefined;
    return {
        ...record,
        ...(path ? { path } : {}),
    };
}
function safeParseRuntimeSchema(schema, value) {
    const result = schema.safeParse(value);
    if (result.success) {
        return {
            success: true,
            data: result.data,
        };
    }
    return {
        success: false,
        issues: result.error.issues.map((issue) => cloneRuntimeIssue(issue)),
    };
}
function safeParseJsonSchema(schema, cacheKey, value) {
    const result = validateJsonSchemaValue({
        schema,
        cacheKey,
        value,
        applyDefaults: true,
    });
    if (result.ok) {
        return { success: true, data: result.value };
    }
    return {
        success: false,
        issues: result.errors.map((issue) => ({
            path: parseJsonSchemaIssuePath(issue.path),
            message: issue.message,
        })),
    };
}
/** Build a channel config schema from JSON Schema with runtime validation/default support. */
export function buildJsonChannelConfigSchema(schema, options) {
    return {
        schema,
        ...(options?.uiHints ? { uiHints: options.uiHints } : {}),
        runtime: options?.runtime ?? {
            safeParse: (value) => safeParseJsonSchema(schema, options?.cacheKey ?? "channel-config-schema:json", value),
        },
    };
}
/** Build a channel config schema from Zod, exporting JSON Schema when available. */
export function buildChannelConfigSchema(schema, options) {
    const schemaWithJson = schema;
    if (typeof schemaWithJson.toJSONSchema === "function") {
        return {
            schema: schemaWithJson.toJSONSchema({
                target: "draft-07",
                ...(options?.jsonSchemaMode ? { io: options.jsonSchemaMode } : {}),
                unrepresentable: "any",
            }),
            ...(options?.uiHints ? { uiHints: options.uiHints } : {}),
            runtime: {
                safeParse: (value) => safeParseRuntimeSchema(schema, value),
            },
        };
    }
    // Compatibility fallback for plugins built against Zod v3 schemas,
    // where `.toJSONSchema()` is unavailable.
    return {
        schema: {
            type: "object",
            additionalProperties: true,
        },
        ...(options?.uiHints ? { uiHints: options.uiHints } : {}),
        runtime: {
            safeParse: (value) => safeParseRuntimeSchema(schema, value),
        },
    };
}
/** Return a channel config schema for channels that intentionally accept no config keys. */
export function emptyChannelConfigSchema() {
    return {
        schema: {
            type: "object",
            additionalProperties: false,
            properties: {},
        },
        runtime: {
            safeParse(value) {
                if (value === undefined) {
                    return { success: true, data: undefined };
                }
                if (!value || typeof value !== "object" || Array.isArray(value)) {
                    return {
                        success: false,
                        issues: [{ path: [], message: "expected config object" }],
                    };
                }
                if (Object.keys(value).length > 0) {
                    return {
                        success: false,
                        issues: [{ path: [], message: "config must be empty" }],
                    };
                }
                return { success: true, data: value };
            },
        },
    };
}
