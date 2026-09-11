// Defines Zod schema fragments for channel configuration.
import { z } from "zod";
import { ChannelHeartbeatVisibilitySchema } from "./zod-schema.channels.js";
import { ContextVisibilityModeSchema, GroupPolicySchema } from "./zod-schema.core.js";
import { ChannelImplicitMentionsSchema } from "./zod-schema.implicit-mentions.js";
const ChannelModelByChannelSchema = z
    .record(z.string(), z.record(z.string(), z.string()))
    .optional();
export const ChannelBotLoopProtectionSchema = z
    .object({
    enabled: z.boolean().optional(),
    maxEventsPerWindow: z.number().int().positive().optional(),
    windowSeconds: z.number().int().positive().optional(),
    cooldownSeconds: z.number().int().positive().optional(),
})
    .strict();
function addLegacyChannelAcpBindingIssues(value, ctx, path = []) {
    if (!value || typeof value !== "object") {
        return;
    }
    if (Array.isArray(value)) {
        value.forEach((entry, index) => addLegacyChannelAcpBindingIssues(entry, ctx, [...path, index]));
        return;
    }
    const record = value;
    const bindings = record.bindings;
    if (bindings && typeof bindings === "object" && !Array.isArray(bindings)) {
        const acp = bindings.acp;
        if (acp && typeof acp === "object") {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: [...path, "bindings", "acp"],
                message: "Legacy channel-local ACP bindings were removed; use top-level bindings[] entries.",
            });
        }
    }
    for (const [key, entry] of Object.entries(record)) {
        addLegacyChannelAcpBindingIssues(entry, ctx, [...path, key]);
    }
}
export const ChannelsSchema = z
    .object({
    defaults: z
        .object({
        groupPolicy: GroupPolicySchema.optional(),
        contextVisibility: ContextVisibilityModeSchema.optional(),
        heartbeatVisibility: ChannelHeartbeatVisibilitySchema,
        botLoopProtection: ChannelBotLoopProtectionSchema.optional(),
        implicitMentions: ChannelImplicitMentionsSchema.optional(),
    })
        .strict()
        .optional(),
    modelByChannel: ChannelModelByChannelSchema,
})
    .passthrough() // Allow extension channel configs (nostr, matrix, zalo, etc.)
    .superRefine((value, ctx) => {
    addLegacyChannelAcpBindingIssues(value, ctx);
})
    .optional();
