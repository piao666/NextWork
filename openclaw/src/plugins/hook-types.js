export { PluginApprovalResolutions, } from "./hook-before-tool-call-result.js";
const PLUGIN_HOOK_NAMES = [
    "before_model_resolve",
    "agent_turn_prepare",
    "before_prompt_build",
    "before_agent_reply",
    "model_call_started",
    "model_call_ended",
    "llm_input",
    "llm_output",
    "before_agent_finalize",
    "agent_end",
    "before_compaction",
    "after_compaction",
    "before_reset",
    "inbound_claim",
    "channel_pairing_requested",
    "message_received",
    "message_sending",
    "reply_payload_sending",
    "message_sent",
    "before_tool_call",
    "after_tool_call",
    "tool_result_persist",
    "before_message_write",
    "session_start",
    "session_end",
    "subagent_delivery_target",
    "subagent_spawned",
    "subagent_progress",
    "subagent_ended",
    "gateway_start",
    "gateway_stop",
    "heartbeat_prompt_contribution",
    "cron_reconciled",
    "cron_changed",
    "skill_proposal_evaluate",
    "skill_proposal_changed",
    "skill_changed",
    "before_dispatch",
    "reply_dispatch",
    "before_install",
    "before_agent_run",
    "resolve_exec_env",
];
const assertAllPluginHookNamesListed = true;
void assertAllPluginHookNamesListed;
const pluginHookNameSet = new Set(PLUGIN_HOOK_NAMES);
export const isPluginHookName = (hookName) => typeof hookName === "string" && pluginHookNameSet.has(hookName);
const PROMPT_INJECTION_HOOK_NAMES = [
    "agent_turn_prepare",
    "before_prompt_build",
    "heartbeat_prompt_contribution",
];
const promptInjectionHookNameSet = new Set(PROMPT_INJECTION_HOOK_NAMES);
export const isPromptInjectionHookName = (hookName) => promptInjectionHookNameSet.has(hookName);
const CONVERSATION_HOOK_NAMES = [
    "before_model_resolve",
    "agent_turn_prepare",
    "before_prompt_build",
    "before_agent_reply",
    "llm_input",
    "llm_output",
    "before_agent_finalize",
    "agent_end",
    "before_agent_run",
];
const conversationHookNameSet = new Set(CONVERSATION_HOOK_NAMES);
export const isConversationHookName = (hookName) => conversationHookNameSet.has(hookName);
const PLUGIN_HOOK_AGENT_TRIGGERS = ["cron", "heartbeat", "user"];
const pluginHookAgentTriggerSet = new Set(PLUGIN_HOOK_AGENT_TRIGGERS);
export const isPluginHookAgentTrigger = (trigger) => typeof trigger === "string" && pluginHookAgentTriggerSet.has(trigger);
export const isPluginHookReplyDispatchKind = (kind) => kind === "agent" || kind === "acp";
/* oxlint-disable max-lines -- TODO: split this grandfathered oversized file. */
