/**
 * Config-aware system prompt builder.
 *
 * This module gathers agent/config knobs before rendering the canonical system
 * prompt so callers do not duplicate owner, TTS, alias, memory, or FS policy.
 */
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { buildTtsSystemPromptHint } from "../tts/tts-settings.js";
import { resolveMainSessionDelegationMode } from "./delegation-guidance.js";
import { resolveOwnerDisplaySetting } from "./owner-display.js";
import { buildAgentSystemPrompt } from "./system-prompt.js";
import { resolveEffectiveToolFsWorkspaceOnly } from "./tool-fs-policy.js";
function buildModelAliasLines(cfg) {
    const entries = [];
    for (const [keyRaw, entryRaw] of Object.entries(cfg?.agents?.defaults?.models ?? {})) {
        const model = normalizeOptionalString(keyRaw) ?? "";
        const alias = normalizeOptionalString(entryRaw?.alias) ?? "";
        if (model && alias) {
            entries.push({ alias, model });
        }
    }
    return entries
        .toSorted((a, b) => a.alias.localeCompare(b.alias))
        .map((entry) => `- ${entry.alias}: ${entry.model}`);
}
/** Resolves all config-derived system prompt fields for an agent. */
function resolveAgentSystemPromptConfig(params) {
    const { config, agentId, sessionKey, sourceReplyDeliveryMode } = params;
    const ownerDisplay = resolveOwnerDisplaySetting(config);
    return {
        ownerDisplay: ownerDisplay.ownerDisplay,
        ownerDisplaySecret: ownerDisplay.ownerDisplaySecret,
        subagentDelegationMode: resolveMainSessionDelegationMode({ config, agentId, sessionKey }),
        ttsHint: config
            ? buildTtsSystemPromptHint(config, agentId, {
                messageToolOnly: sourceReplyDeliveryMode === "message_tool_only",
            })
            : undefined,
        modelAliasLines: buildModelAliasLines(config),
        memoryCitationsMode: config?.memory?.citations,
        fsWorkspaceOnly: resolveEffectiveToolFsWorkspaceOnly({ cfg: config, agentId }),
    };
}
/** Builds the agent system prompt after applying config-derived prompt fields. */
export function buildConfiguredAgentSystemPrompt(params) {
    const { config, agentId, ...renderParams } = params;
    const configParams = config
        ? resolveAgentSystemPromptConfig({
            config,
            agentId,
            sessionKey: renderParams.runtimeInfo?.sessionKey,
            sourceReplyDeliveryMode: renderParams.sourceReplyDeliveryMode,
        })
        : {};
    return buildAgentSystemPrompt({
        ...renderParams,
        ...configParams,
    });
}
