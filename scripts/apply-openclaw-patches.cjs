'use strict';

/**
 * Apply version-specific LobsterAI patches to the openclaw source tree.
 *
 * Patches are organised in scripts/patches/<version>/ directories, where
 * <version> matches the "openclaw.version" field in package.json (e.g.
 * "v2026.3.2").  Only patches for the currently pinned version are applied.
 *
 * Usage:
 *   node scripts/apply-openclaw-patches.cjs [openclaw-src-dir]
 *
 * If openclaw-src-dir is not specified, OPENCLAW_SRC is used when present,
 * otherwise the source defaults to ./openclaw relative to the LobsterAI
 * project root.
 *
 * Safe to run multiple times — already-applied patches are skipped.
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const rootDir = path.resolve(__dirname, '..');
const openclawSrc = process.argv[2]
  ? path.resolve(process.argv[2])
  : process.env.OPENCLAW_SRC
    ? path.resolve(process.env.OPENCLAW_SRC)
    : path.resolve(rootDir, 'openclaw');

// Read pinned openclaw version from package.json.
const pkg = require(path.join(rootDir, 'package.json'));
const openclawVersion = pkg.openclaw && pkg.openclaw.version;
if (!openclawVersion) {
  console.error('[apply-openclaw-patches] Missing "openclaw.version" in package.json.');
  process.exit(1);
}

const patchesDir = path.join(rootDir, 'scripts', 'patches', openclawVersion);

if (!fs.existsSync(openclawSrc)) {
  console.error(`[apply-openclaw-patches] openclaw source not found: ${openclawSrc}`);
  process.exit(1);
}

if (!fs.existsSync(path.join(openclawSrc, 'package.json'))) {
  console.error(`[apply-openclaw-patches] Not an openclaw project: ${openclawSrc}`);
  process.exit(1);
}

if (!fs.existsSync(patchesDir)) {
  console.log(`[apply-openclaw-patches] No patches directory for ${openclawVersion}, nothing to do.`);
  process.exit(0);
}

const patchFiles = fs.readdirSync(patchesDir)
  .filter(f => f.endsWith('.patch'))
  .sort();

if (patchFiles.length === 0) {
  console.log(`[apply-openclaw-patches] No patches found for ${openclawVersion}, nothing to do.`);
  process.exit(0);
}

console.log(`[apply-openclaw-patches] Applying patches for openclaw ${openclawVersion} (${patchFiles.length} file(s))`);

const legacyStrongPatchValidators = {
  'openclaw-terminate-run-on-critical-tool-loop.patch': [
    {
      file: 'packages/agent-core/src/agent.ts',
      snippets: [
        'ShouldStopAfterTurnContext',
        'this.shouldStopAfterTurn = options.shouldStopAfterTurn',
        'shouldStopAfterTurn: this.shouldStopAfterTurn',
      ],
    },
    {
      file: 'src/agents/agent-tools.before-tool-call.ts',
      snippets: [
        // zz-openclaw-tool-loop-soft-vetoes.patch rewrites this line to
        // `params.terminateRun ?? deniedReason === "tool-loop"`; validate the
        // stable core expression only.
        'deniedReason === "tool-loop"',
        '...(terminateRun ? { terminate: true } : {})',
      ],
    },
    {
      file: 'src/agents/sessions/sdk.ts',
      snippets: [
        'shouldStopAfterTurn: (context) => {',
        'details?.deniedReason === "tool-loop"',
      ],
    },
    {
      file: 'packages/agent-core/src/agent.critical-tool-loop.test.ts',
      snippets: [
        'stops a mixed parallel batch after normal sibling tools finish',
        'expect(providerTurns).toBe(1)',
        'expect(shouldStopCalls).toBe(1)',
      ],
    },
    {
      file: 'src/agents/agent-tools.before-tool-call.blocked-result.test.ts',
      snippets: [
        // Test name comes from zz-openclaw-tool-loop-soft-vetoes.patch, which
        // rewrites this file after the terminate patch creates it.
        'terminates tool-loop vetoes from legacy callers',
        'keeps %s vetoes non-terminating',
        'expect(result.terminate).toBe(true)',
      ],
    },
  ],
  'zz-openclaw-tool-loop-soft-vetoes.patch': [
    {
      file: 'src/agents/agent-tools.before-tool-call.ts',
      snippets: [
        'TOOL_LOOP_VETO_STREAK_TERMINATE_THRESHOLD',
        'appendLoopWarningToToolResult',
        'evaluateToolLoopGate',
      ],
    },
    {
      file: 'src/agents/tool-loop-detection.ts',
      snippets: [
        'hardStop: true',
        'Repeating the same blocked call will end this run.',
      ],
    },
    {
      file: 'src/agents/sessions/sdk.ts',
      snippets: [
        'details.terminateRun === true',
      ],
    },
    {
      file: 'src/logging/diagnostic-session-state.ts',
      snippets: [
        'toolLoopVetoStreaks',
      ],
    },
  ],
  'openclaw-stop-loop-after-aborted-tool-run.patch': [
    {
      file: 'packages/agent-core/src/agent-loop.ts',
      snippets: [
        'const stopIfAborted = async (): Promise<boolean> => {',
        'signal.reason instanceof Error ? signal.reason : new Error("Agent run aborted")',
        'await emit({ type: "turn_end", message: abortedMessage, toolResults: [] });',
        'if (await stopIfAborted())',
      ],
    },
    {
      file: 'packages/agent-core/src/agent-loop.test.ts',
      snippets: [
        'does not request another model turn after a tool aborts the run',
        'does not request another model turn when an async turn hook aborts the run',
        'expect(streamCalls).toBe(1)',
      ],
    },
  ],
  'openclaw-kimi-k3-support.patch': [
    {
      file: 'src/llm/providers/stream-wrappers/moonshot-thinking.ts',
      snippets: [
        'ensureMoonshotToolCallReasoningContent',
        'export function createMoonshotKimiK3Wrapper',
        'payload.reasoning_effort = "max"',
      ],
    },
    {
      file: 'src/config/zod-schema.core.ts',
      snippets: [
        'thinkingLevelMap: ThinkingLevelMapSchema',
      ],
    },
    {
      file: 'src/agents/sessions/model-registry.ts',
      snippets: [
        'Type.Literal("video")',
        'Type.Literal("audio")',
      ],
    },
    {
      file: 'src/config/zod-schema.models.test.ts',
      snippets: [
        'rejects an invalid thinking-level map: $label',
      ],
    },
    {
      file: 'src/plugin-sdk/provider-stream.test.ts',
      snippets: [
        'reapplies the K3 payload contract after an async caller replacement',
        'expect(callerSawReasoningContent).toBe("")',
      ],
    },
  ],
  'openclaw-lobsterai-model-compat-api.patch': [
    {
      file: 'src/config/types.models.ts',
      snippets: [
        'LOBSTERAI_MODEL_COMPAT_API = "lobsterai-model-compat"',
        'export const MODEL_TRANSPORT_APIS',
        'api?: ModelTransportApi',
      ],
    },
    {
      file: 'src/config/zod-schema.core.ts',
      snippets: [
        'const ModelTransportApiSchema = z.enum(MODEL_TRANSPORT_APIS)',
        'api: ModelTransportApiSchema.optional()',
      ],
    },
    {
      file: 'src/agents/embedded-agent-runner/model.inline-provider.test.ts',
      snippets: [
        'keeps a provider API owner out of model transport resolution',
        'api: "lobsterai-model-compat"',
      ],
    },
    {
      file: 'src/config/zod-schema.model-api-owner.test.ts',
      snippets: [
        'rejects arbitrary provider API owner strings',
        'rejects recursive model-level compatibility ownership',
      ],
    },
  ],
  'openclaw-openai-compatible-replay-errors.patch': [
    {
      file: 'src/llm/utils/provider-error.ts',
      snippets: [
        'export function formatProviderError',
        'const MAX_ERROR_BODY_LENGTH = 4000',
      ],
    },
    {
      file: 'src/llm/providers/transform-messages.null-content.test.ts',
      snippets: [
        'normalizes null or missing content before provider transforms',
      ],
    },
    {
      file: 'src/llm/providers/openai-completions.test.ts',
      snippets: [
        'surfaces HTTP response body text from OpenAI-compatible errors',
      ],
    },
  ],
  'openclaw-repeated-tool-call-id.patch': [
    {
      file: 'src/agents/session-transcript-repair.ts',
      snippets: [
        'type ToolCallOccurrence = {',
        'function buildToolUseFrames',
        'Provider ids are opaque and can legitimately repeat',
      ],
    },
    {
      file: 'src/agents/embedded-agent-runner/replay-history.ts',
      snippets: [
        'sanitizeToolCallIds: false',
        'const pairedToolCalls =',
      ],
    },
    {
      file: 'src/agents/embedded-agent-runner/run/attempt.tool-call-normalization.test.ts',
      snippets: [
        'pairs repeated raw ids before assigning provider-safe occurrence ids',
        'keeps same-turn repeated calls and results aligned after id rewriting',
      ],
    },
    {
      file: 'src/agents/transport-message-transform.test.ts',
      snippets: [
        "does not reassign a dropped errored turn's repeated-id result to an older turn",
      ],
    },
  ],
  'openclaw-dashscope-context-cache.patch': [
    {
      file: 'src/agents/embedded-agent-runner/prompt-cache-retention.ts',
      snippets: [
        'contextCacheProvider === "dashscope"',
        'contextCacheProvider === "anthropic-compatible"',
        'contextCacheMode === "explicit"',
        'explicitContextCacheEligible',
      ],
    },
    {
      file: 'src/llm/providers/openai-completions.ts',
      snippets: [
        'getCompatCacheControl(compat, cacheRetention, options)',
        'options?.contextCacheProvider === "dashscope"',
        'options?.contextCacheProvider === "anthropic-compatible"',
        'options?.contextCacheMode === "explicit"',
        'isOpenAICompatibleExplicitContextCache(options)',
        'EXPLICIT_CONTEXT_CACHE_LOG_PREFIX = "********************"',
        '[ExplicitCachePayload]',
        'hasCacheControl=',
        'cache_control: cacheControl',
        'return { type: "ephemeral", ...(ttl ? { ttl } : {}) };',
      ],
    },
    {
      file: 'src/agents/embedded-agent-runner/extra-params.ts',
      snippets: [
        'contextCacheProvider?: "dashscope" | "anthropic-compatible"',
        'contextCacheMode?: "explicit"',
        'resolveExplicitContextCacheStreamParams',
        'EXPLICIT_CONTEXT_CACHE_LOG_PREFIX = "********************"',
        '[ExplicitCachePassThrough]',
        '...explicitContextCacheParams',
      ],
    },
    {
      file: 'src/agents/openai-transport-stream.ts',
      snippets: [
        'contextCacheProvider?: string',
        'contextCacheMode?: string',
        'isOpenAICompatibleExplicitContextCache',
        'applyOpenAICompletionsExplicitContextCache',
        'EXPLICIT_CONTEXT_CACHE_LOG_PREFIX = "********************"',
        '[ExplicitCachePayload]',
        'cache_control: cacheControl',
      ],
    },
  ],
  'openclaw-user-turn-cache-stability.patch': [
    {
      file: 'src/agents/embedded-agent-runner/run/attempt.llm-boundary.ts',
      snippets: [
        'canonicalizeTextOnlyUserContent',
        'stampUserTextWithMessageTimestamp',
        'currentUserTimestampOverride',
      ],
    },
    {
      file: 'src/gateway/server-methods/agent-timestamp.ts',
      snippets: ['export function buildTimestampPrefix'],
    },
    {
      file: 'src/gateway/server-methods/chat.ts',
      snippets: ['BodyForAgent: messageForAgent'],
    },
    {
      file: 'src/agents/embedded-agent-runner/run/attempt.llm-boundary.cache-stability.test.ts',
      snippets: ['prompt-cache byte-identity', 'turn1AsCurrent', 'turn1AsHistorical'],
    },
  ],
  'openclaw-live-tool-result-cache-stability.patch': [
    {
      file: 'src/agents/embedded-agent-runner/run/attempt.ts',
      snippets: [
        'truncateOversizedToolResultsInMessages(\n            activeSession.messages,',
        'promptToolResultMaxChars,\n            null,',
        'truncateOversizedToolResultsInMessages(\n                    messages,\n                    contextTokenBudget,\n                    promptToolResultMaxChars,\n                    null,',
      ],
      forbiddenSnippets: [
        'promptToolResultMaxChars * PROMPT_TOOL_RESULT_AGGREGATE_CAP_MULTIPLIER',
      ],
    },
    {
      file: 'src/agents/embedded-agent-runner/tool-result-truncation.ts',
      snippets: [
        'aggregateMaxCharsOverride?: number | null',
        'aggregateMaxCharsOverride === null',
        'Number.POSITIVE_INFINITY',
      ],
    },
    {
      file: 'src/agents/embedded-agent-runner/tool-result-truncation.test.ts',
      snippets: ['keeps prompt projections byte-stable as history grows'],
    },
  ],
  'zz-openclaw-task-cwd-system-prompt.patch': [
    {
      file: 'src/agents/system-prompt.ts',
      snippets: [
        'runtimeCwd?: string',
        'const hasSeparateRuntimeCwd =',
        '"## Directory Roles"',
        '`Task working directory: ${sanitizedRuntimeCwd}`',
        '`Agent workspace: ${sanitizedWorkspaceDir}`',
        'MEMORY.md, and memory/**',
        'runtimeCwd: sanitizedRuntimeCwd',
      ],
    },
    {
      file: 'src/agents/embedded-agent-runner/system-prompt.ts',
      snippets: ['runtimeCwd?: string', 'runtimeCwd: params.runtimeCwd'],
    },
    {
      file: 'src/agents/embedded-agent-runner/run/attempt.ts',
      snippets: ['workspaceDir: effectiveWorkspace,\n        runtimeCwd: effectiveCwd,'],
    },
    {
      file: 'src/agents/embedded-agent-runner/compact.ts',
      snippets: ['workspaceDir: effectiveWorkspace,\n        runtimeCwd: effectiveCwd,'],
    },
    {
      file: 'src/agents/system-prompt.test.ts',
      snippets: [
        'separates the task working directory from the persistent agent workspace',
        'preserves workspace guidance when task cwd is not separate',
      ],
    },
    {
      file: 'src/agents/embedded-agent-runner/run/attempt.cwd-split.test.ts',
      snippets: ['expect(promptCall?.runtimeCwd).toBe(taskRepo)'],
    },
  ],
};

const v20260801StrongPatchValidators = {
  'openclaw-ask-user-direct-only.patch': [
    {
      file: 'src/agents/tools/ask-user-tool.ts',
      snippets: ['catalogMode: "direct-only"'],
      // That marker also exists in six other tool files (computer / view_image /
      // structured_output / sessions_yield / heartbeat_respond / system_agent), so
      // the existence check alone is weak. orderedSnippets pins it inside THIS
      // factory's return object, between `parameters` and `execute`.
      orderedSnippets: [
        'description: describeAskUserTool(),',
        'parameters: AskUserToolSchema,',
        'catalogMode: "direct-only",',
        'execute: async (toolCallId, args, signal) => {',
      ],
    },
  ],
  'openclaw-ask-user-cancel-ends-turn.patch': [
    {
      file: 'src/agents/tools/ask-user-tool.ts',
      snippets: [
        'The user dismissed the question without answering',
        'No answer arrived; proceed with best judgment.',
      ],
      // `terminate: true` appears twice in this file (the prompt-delivery-failure
      // branch has one too), and the dismissal note is worthless unless it sits
      // INSIDE the cancelled branch: a partial revert that folded the note back
      // into a shared ternary would restore "proceed with best judgment" for a
      // dismissed card — exactly the 2026-09-26 regression. orderedSnippets pins
      // the guard, the note, the terminate marker and the surviving fallback in
      // that order.
      orderedSnippets: [
        'if (status === "cancelled") {',
        'The user dismissed the question without answering',
        'terminate: true,',
        'No answer arrived; proceed with best judgment.',
      ],
    },
    {
      file: 'src/agents/tools/secrets-tool.ts',
      snippets: ['The user dismissed the credential request without answering'],
      // Same contract, same partial-revert risk as ask_user above.
      orderedSnippets: [
        'if (status === "cancelled") {',
        'The user dismissed the credential request without answering',
        'terminate: true,',
        'No credential arrived; proceed with best judgment.',
      ],
    },
  ],
  'openclaw-message-dingtalk-connector-routing-gate.patch': [
    {
      file: 'src/agents/tools/message-tool-execution.ts',
      snippets: ['resolveDingTalkConnectorOutboundDenial({', 'targetChannel: scope.channel,'],
      // The gate must sit AFTER the account-authorization boundary and BEFORE the
      // send path widens the account (scope.accountId mutation / broadcast plan),
      // otherwise a denied DingTalk send could still be authorized first. Pin the
      // three lines in order so a partial revert that drops just the call site —
      // leaving the guard module imported but never invoked — fails loudly.
      orderedSnippets: [
        'enforceTrustedTurnExplicitAccount({',
        'decisions.runBoundary(() => {',
        'resolveDingTalkConnectorOutboundDenial({',
        'targetChannel: scope.channel,',
      ],
    },
    {
      // Created by this patch alone, so its presence is itself the applied marker.
      file: 'src/agents/tools/message-tool-dingtalk-routing-guard.ts',
      snippets: [
        'const DINGTALK_OUTBOUND_CHANNELS = new Set(["dingtalk-connector", "dingtalk"]);',
      ],
      // Two ways this gate silently stops guarding: the bypass branch gets widened
      // or removed (gate always fires, or never), and the current-channel exemption
      // gets inverted (`!isDingTalkOutboundChannel(currentChannelProvider)`), which
      // would block replies INTO a DingTalk conversation and mute the bot. Pin the
      // three decisions in order and forbid the inverted form.
      orderedSnippets: [
        'if (process.env[BYPASS_ENV] === "1") {',
        'if (!isDingTalkOutboundChannel(params.targetChannel)) {',
        'if (isDingTalkOutboundChannel(params.currentChannelProvider)) {',
      ],
      forbiddenSnippets: [
        'if (!isDingTalkOutboundChannel(params.currentChannelProvider)) {',
      ],
    },
  ],
  'openclaw-inbound-meta-hide-native-ids.patch': [
    {
      file: 'src/auto-reply/reply/inbound-meta.ts',
      snippets: [
        '渠道原生用户标识（userId / 电话号码）不进模型可见上下文',
        'shouldIncludeConversationInfo && !isDirect',
      ],
      // The patch strips the raw sender id / phone number out of FIVE separate
      // model-visible spots (`senderIdentity.id`, `senderIdentity.e164`,
      // `conversationInfo.chat_id` for direct chats, reply-chain `sender_id`,
      // reply-chain `forwarded_from_id`, and `mentioned_user_ids`). A partial
      // revert would leak the DingTalk userId again through whichever spot was
      // left behind, so forbid all five shapes rather than only asserting the
      // two positive sentinels.
      forbiddenSnippets: [
        'mentioned_user_ids: normalizePromptMetadataStringArray(ctx.MentionedUserIds),',
        'sender_id: normalizePromptMetadataString(entry.senderId),',
        'forwarded_from_id: normalizePromptMetadataString(entry.forwardedFromId),',
        'e164: senderE164Digits && senderE164Digits === senderIdDigits ? undefined : senderE164,',
        'chat_id: shouldIncludeConversationInfo ? normalizeOptionalString(ctx.OriginatingTo) : undefined,',
      ],
    },
  ],
  // Two fixes converge on one function here: upstream B6 adds the
  // `malformed_tool_call_arguments` diagnostic the runner consumes to continue a
  // rejected, unexecuted call (plus the `providerStopReason` it records and
  // string-literal repair for complete-but-invalid argument buffers); our own
  // fix rides along inside the same hunk.
  //
  // Ours: an absent argument body is a legal no-argument call, not a malformed
  // one — kimi-k2.5 (through the gateway) returns exactly that shape on the
  // legacy function_call lane, and treating it as malformed discarded the call
  // and failed the whole turn. Upstream instead classifies the empty body as
  // `empty_arguments` and leans on the malformed-call continuation, which does
  // not converge for that provider: every reprompt returns the same
  // omitted-`arguments` shape. Normalizing to `{}` executes the call on the
  // first attempt, so the empty case is handled here and the continuation stays
  // reserved for genuinely invalid JSON.
  //
  // A partial revert that keeps only one half of our fix silently restores the
  // kimi-k2.5 failure — normalizing without narrowing still rejects the call for
  // an empty `partialArgs`, and narrowing without normalizing lets the empty
  // body reach finalizeTerminalToolCallArguments, which throws. Pin all edits in
  // order.
  'openclaw-openai-completions-tool-call-repair.patch': [
    {
      file: 'packages/ai/src/providers/openai-completions-tool-calls.ts',
      snippets: [
        'readMalformedToolCallArgumentsDiagnostics',
        'MALFORMED_TOOL_CALL_DIAGNOSTIC_TYPE',
        'providerStopReason?: string;',
      ],
      // A bare `rejectToolCalls()` call exists only in the upstream pre-image;
      // every call in the merged version carries an explicit `details` reason.
      forbiddenSnippets: ['rejectToolCalls();'],
      orderedSnippets: [
        'if (typeof output.errorMessage !== "string" || output.errorMessage.trim().length === 0) {',
        'call.partialArgs = "{}";',
        'const missingNameCall = toolCalls.find(',
        'repairStringLiterals: true',
      ],
    },
  ],
  'openclaw-ping-pong-critical-threshold.patch': [
    {
      file: 'src/agents/tool-loop-detection.ts',
      snippets: ['export const PING_PONG_CRITICAL_THRESHOLD = 12;'],
      // `CRITICAL_THRESHOLD` (20) is shared with the polling and generic-repeat
      // detectors, so the patch must NOT simply lower it — doing so would shorten
      // unrelated detectors' fuse. The forbidden form is the pre-patch comparison:
      // it means ping-pong fell back to the generic threshold and the provider
      // will answer 400 before the loop is broken.
      orderedSnippets: [
        'if (pingPong.count >= PING_PONG_CRITICAL_THRESHOLD && pingPong.noProgressEvidence) {',
      ],
      forbiddenSnippets: [
        'if (pingPong.count >= CRITICAL_THRESHOLD && pingPong.noProgressEvidence) {',
      ],
    },
  ],
  'openclaw-ping-pong-interleaved-alternation.patch': [
    {
      file: 'src/agents/tool-loop-ping-pong.ts',
      snippets: [
        'export function getPingPongStreak(',
        'const signatures = [...frequency]',
        'const better =',
      ],
    },
    {
      file: 'src/agents/tool-loop-detection.ts',
      snippets: ['import { getPingPongStreak } from "./tool-loop-ping-pong.js";'],
      // The patch moves the alternation scan into its own module and replaces the
      // tail scan with signature filtering. Pin the upstream algorithm's unique
      // shape as forbidden: if `otherSignature`/`alternatingTailCount` reappear,
      // the function was merged back (or the move was reverted) and the protected
      // verification-step case is broken again. The judge line itself stays under
      // openclaw-ping-pong-critical-threshold.patch and must survive unchanged.
      forbiddenSnippets: [
        'let otherSignature: string | undefined;',
        'Math.max(0, history.length - alternatingTailCount)',
      ],
    },
  ],
  'openclaw-edit-noop-no-terminate.patch': [
    {
      file: 'src/agents/sessions/tools/edit.ts',
      snippets: [
        'LobsterAI: deliberately NOT `terminate: true`.',
        'That is a reason for the MODEL to try another',
      ],
      // `terminate: true` on an edit no-op makes the runner read the tool batch as
      // an intentional end-of-turn and skip its continuation attempt entirely
      // (see the comments in edit.ts). The patch removes it from TWO branches —
      // the fuzzy no-op return and the EditNoChangeError catch. A partial revert
      // (one branch back, the other left alone) would silently keep aborting runs,
      // so forbid the pattern outright instead of only asserting the sentinels.
      // Note: `terminate: true,` with a trailing comma is safe as a probe because
      // the added comments only ever spell it as `` `terminate: true` ``.
      forbiddenSnippets: ['terminate: true,'],
    },
  ],
  'openclaw-read-binary-guard.patch': [
    {
      file: 'src/agents/sessions/tools/read.ts',
      snippets: [
        'const isBinaryPayload = buffer.includes(0);',
        'is not inlined as text. Extract its contents with a command instead of read.',
      ],
    },
  ],
  'openclaw-tool-call-stringified-json-args.patch': [
    {
      file: 'src/agents/tool-search-runtime.ts',
      snippets: [
        'function relaxStringifiedJsonArguments(',
        'One tolerant retry before rejecting: see relaxStringifiedJsonArguments.',
      ],
      // A weak model reaching a deferred tool through `tool_call` sends arrays
      // and objects as JSON strings; schema validation then rejects the call
      // before it executes, the model retries a few times and gives up, and the
      // user gets a plain-text question instead of the interactive card. The
      // patch is invisible when half-applied — the relaxed value is written in
      // place but the re-validation is dropped, so the same error keeps firing —
      // hence the second snippet asserts the call site, not just the helper.
    },
  ],
  'openclaw-aborted-tool-loop-breaker.patch': [
    {
      file: 'src/agents/embedded-agent-runner/replay-history.ts',
      snippets: [
        'MAX_PRESERVED_ABORTED_TOOL_HISTORY_PAIRS = 3',
        'function sanitizeAbortedToolLoopHistory',
        'const sanitizedAbortedToolLoops = sanitizeAbortedToolLoopHistory',
      ],
    },
    {
      file: 'src/agents/tool-loop-detection.ts',
      snippets: [
        'ABORTED_TOOL_LOOP_CRITICAL_THRESHOLD = 8',
        'ABORTED_TOOL_LOOP_TOTAL_THRESHOLD = 20',
        'if (abortedLoop.total >= ABORTED_TOOL_LOOP_TOTAL_THRESHOLD)',
      ],
    },
    {
      file: 'src/agents/tool-loop-detection.test.ts',
      snippets: ['blocks repeated aborted tool results before the generic critical threshold'],
    },
  ],
  'openclaw-active-exec-sessions-runtime-context.patch': [
    {
      file: 'src/agents/runtime-facts-prompt.ts',
      snippets: [
        'export function buildActiveProcessSessionRuntimeFacts',
        'export const ACTIVE_EXEC_SESSIONS_HEADER = "Active exec sessions:"',
      ],
    },
    {
      file: 'src/agents/system-prompt.ts',
      snippets: [
        'Before input: process log; log/poll shows waitingForInput/stdinWritable. Lost id: process list.',
      ],
      forbiddenSnippets: ['activeProcessSessions', 'buildActiveProcessSessionReferenceLines'],
    },
    {
      file: 'src/agents/embedded-agent-runner/run/attempt-system-prompt-prepare.ts',
      snippets: ['senderIsOwner: attempt.senderIsOwner,'],
      forbiddenSnippets: ['listActiveProcessSessionReferences', 'activeProcessSessions'],
    },
    {
      file: 'src/agents/embedded-agent-runner/run/attempt-prompt-build.ts',
      snippets: [
        'buildActiveProcessSessionRuntimeFacts({',
        '!input.capabilityToolNames.has("process")',
      ],
    },
    {
      file: 'src/agents/embedded-agent-runner/run/attempt-settle.ts',
      snippets: [
        'capabilityToolNames: toolSearchRunPlan.capabilityToolNames',
        'sandboxSessionKey: input.setup.sandboxSessionKey',
      ],
    },
    {
      file: 'src/agents/embedded-agent-runner/run/attempt-prompt-context.test.ts',
      snippets: [
        'carries background process snapshots as hidden runtime context, not system prompt',
      ],
    },
    {
      file: 'src/agents/embedded-agent-runner/system-prompt.test.ts',
      snippets: ['keeps process guidance static and never renders background process snapshots'],
    },
  ],
  'openclaw-browser-blocked-hostnames.patch': [
    {
      file: 'extensions/browser/src/browser/config.ts',
      snippets: ['blockedHostnames: normalizeStringList(rawPolicy?.blockedHostnames)'],
    },
    {
      file: 'src/infra/net/ssrf.ts',
      snippets: [
        'blockedHostnames?: string[]',
        'function isHostnameBlockedByPolicy',
        'Blocked hostname (configured blocklist)',
      ],
    },
    {
      file: 'src/infra/net/ssrf.pinning.test.ts',
      snippets: ['blocks configured hostnames before DNS lookup', 'supports wildcard hostname blocklist patterns'],
    },
  ],
  'openclaw-chat-send-cwd-decoupling.patch': [
    {
      file: 'packages/gateway-protocol/src/schema/logs-chat.ts',
      snippets: ['cwd: Type.Optional(Type.String())'],
    },
    {
      file: 'src/gateway/server-methods/chat-send-agent-dispatch.ts',
      snippets: ['cwd: normalizeOptionalText(p.cwd)'],
    },
    {
      file: 'packages/gateway-protocol/src/index.test.ts',
      snippets: ['cwd: "/tmp/work"'],
    },
  ],
  'openclaw-chat-send-skill-filter.patch': [
    {
      file: 'packages/gateway-protocol/src/schema/logs-chat.ts',
      snippets: ['skillFilter: Type.Optional(Type.Array(NonEmptyString))'],
    },
    {
      file: 'src/gateway/server-methods/chat-send-request.ts',
      snippets: ['skillFilter?: string[]'],
    },
    {
      file: 'src/gateway/server-methods/chat-send-agent-dispatch.ts',
      snippets: ['skillFilter: p.skillFilter'],
    },
    {
      file: 'packages/gateway-protocol/src/schema/logs-chat.test.ts',
      snippets: ['accepts explicit skill filters while preserving the empty-list semantic'],
    },
  ],
  'openclaw-chat-send-tools-allow.patch': [
    {
      file: 'packages/gateway-protocol/src/schema/logs-chat.ts',
      snippets: ['toolsAllow: Type.Optional(Type.Array(NonEmptyString))'],
    },
    {
      file: 'src/gateway/server-methods/chat-send-request.ts',
      snippets: ['toolsAllow?: string[]'],
    },
    {
      file: 'src/gateway/server-methods/chat-send-handler.ts',
      snippets: ['toolsAllow: normalizedRequest.value.p.toolsAllow ?? options?.toolsAllow'],
    },
    {
      file: 'src/agents/embedded-agent-runner/run/attempt-system-prompt-prepare.ts',
      snippets: ['lobsterai_preserve_selected_skills_prompt'],
    },
    {
      file: 'packages/gateway-protocol/src/schema/logs-chat.test.ts',
      snippets: ['accepts explicit runtime tool allowlists while preserving the empty-list semantic'],
    },
  ],
  'openclaw-antml-tool-call-sanitizer.patch': [
    {
      file: 'src/shared/text/assistant-visible-text.ts',
      snippets: ['rawTagName.startsWith("antml:")', 'tag.tagName === "invoke"'],
    },
    {
      file: 'src/agents/embedded-agent-helpers.sanitizeuserfacingtext.test.ts',
      snippets: ['strips Anthropic-namespaced XML function-call wrappers'],
    },
  ],
  'openclaw-apply-patch-noop-no-terminate.patch': [
    {
      file: 'src/agents/apply-patch.ts',
      snippets: ['LobsterAI: deliberately NOT `terminate: true` for no-op patches'],
      // `terminate: true` on a no-op patch makes the runner read the tool batch as
      // an intentional end-of-turn and skip its continuation attempt entirely, so
      // the model never gets to emit a visible reply. The original was a spread —
      // `...(result.noOp ? { terminate: true } : {})` — so the probe is the
      // braced form; the added comment only ever spells it as `` `terminate: true` ``.
      forbiddenSnippets: ['{ terminate: true }'],
    },
    {
      file: 'src/agents/apply-patch.test.ts',
      snippets: ['LobsterAI: deliberately NOT terminal — a no-op patch must not end the turn'],
    },
  ],
  'openclaw-cli-startup-metadata-windows-timeout.patch': [
    {
      file: 'scripts/write-cli-startup-metadata.ts',
      snippets: [
        'Cold plugin discovery can exceed two minutes when two help renders contend on Windows.',
        'process.platform === "win32" ? 300_000 : 120_000',
      ],
    },
  ],
  'openclaw-cron-skip-missed-jobs.patch': [
    {
      file: 'src/config/types.cron.ts',
      snippets: ['skipMissedJobs?: boolean'],
    },
    {
      file: 'src/cron/service/timer-catchup.ts',
      snippets: [
        'function fastForwardMissedRecurringJobs',
        'state.deps.cronConfig?.skipMissedJobs === true',
      ],
    },
    {
      file: 'src/cron/service/timer.skip-missed-jobs.test.ts',
      snippets: ['fast-forwards missed recurring jobs instead of replaying them'],
    },
  ],
  'openclaw-im-bound-agent-run-cwd.patch': [
    {
      file: 'src/agents/agent-scope-config.ts',
      snippets: ['export function resolveAgentRunCwd', 'cfg.agents?.defaults?.cwd?.trim()'],
    },
    {
      file: 'src/auto-reply/reply/get-reply.ts',
      snippets: [
        'resolveAgentRunCwd(cfg, agentId, optsWithCommandQueueOverride?.cwd) ?? workspaceDir',
        'cwd: runCwd',
      ],
    },
    {
      file: 'src/config/zod-schema.agent-runtime.ts',
      snippets: ['cwd: z.string().optional()'],
    },
  ],
  'openclaw-lancedb-optional-transformers.patch': [
    {
      file: 'pnpm-workspace.yaml',
      snippets: ['"@lancedb/lancedb>@huggingface/transformers": "-"'],
    },
    {
      file: 'pnpm-lock.yaml',
      snippets: ["'@lancedb/lancedb>@huggingface/transformers': '-'"],
      forbiddenSnippets: [
        "'@huggingface/transformers@3.0.2':",
        'onnxruntime-node@1.19.2:',
      ],
    },
  ],
  'openclaw-lobsterai-model-compat-api.patch': [
    {
      file: 'src/config/types.models.ts',
      snippets: [
        'LOBSTERAI_MODEL_COMPAT_API = "lobsterai-model-compat"',
        'export const MODEL_TRANSPORT_APIS',
        'export const MODEL_APIS = [...MODEL_TRANSPORT_APIS, LOBSTERAI_MODEL_COMPAT_API]',
      ],
    },
    {
      file: 'src/agents/embedded-agent-runner/model.inline-provider.ts',
      snippets: ['function resolveInlineProviderTransport'],
    },
    {
      file: 'src/config/zod-schema.model-api-owner.test.ts',
      snippets: [
        'accepts the LobsterAI owner while models keep explicit transports',
        'rejects compatibility ownership at model level',
      ],
    },
  ],
  'openclaw-macos-linked-libraries-no-otool.patch': [
    {
      file: 'src/media-understanding/local-audio.ts',
      snippets: [
        'import { readMachOLinkedLibraryPaths } from "./macho-linked-libraries.js";',
        'if (platform === "darwin") {',
        'return linked.length > 0 ? linked.join("\\n") : null;',
      ],
      // The pre-image probed macOS with `otool -L`; that ternary is exactly the
      // shape a partial revert restores, and a revert silently brings the Xcode
      // Command Line Tools install prompt back on every host that lacks them.
      forbiddenSnippets: ['? "otool" :'],
    },
    {
      file: 'src/media-understanding/macho-linked-libraries.ts',
      snippets: [
        'export async function readMachOLinkedLibraryPaths(',
        'const MACHO_LC_LOAD_DYLIB = 0x0c;',
        'const MACHO_MAGIC_FAT = 0xcafebabe;',
      ],
    },
  ],
  'openclaw-openai-compatible-cache-control.patch': [
    {
      file: 'packages/ai/src/transports/openai-completions-params.ts',
      snippets: [
        'function resolveAnthropicCacheControl',
        'compat.cacheControlFormat !== "anthropic"',
        'function applyAnthropicCacheControl',
        'preserveSystemPromptCacheBoundary: cacheControl !== undefined',
      ],
    },
    {
      file: 'packages/ai/src/transports/openai-completions-params.cache-and-compat.test.ts',
      snippets: ['adds Anthropic cache-control markers for opted-in compatible providers'],
    },
  ],
  'openclaw-plugin-archive-windows-timeout.patch': [
    {
      file: 'src/plugins/install-package.ts',
      snippets: [
        'Large signed plugin archives can take several minutes to scan and unpack on Windows.',
        'DEFAULT_PLUGIN_ARCHIVE_TIMEOUT_MS = process.platform === "win32" ? 900_000 : 120_000',
        'params.timeoutMs ?? DEFAULT_PLUGIN_ARCHIVE_TIMEOUT_MS',
      ],
    },
  ],
  'openclaw-build-nonascii-dist-artifact-args.patch': [
    {
      file: 'scripts/lib/dist-artifact-ownership.mts',
      snippets: [
        'const scriptPath = script.startsWith("file:") ? fileURLToPath(script) : script;',
        'await import(pathToFileURL(scriptPath).href);',
        'const tsxImport = path.relative(',
        'path.isAbsolute(tsxImport) ? new URL("../tsx.mjs", import.meta.url).href : `./${tsxImport}`',
      ],
      forbiddenSnippets: [
        'pathToFileURL(path.resolve(script)).href',
      ],
    },
  ],
  'openclaw-project-memory-negative-probe.patch': [
    {
      file: 'src/agents/project-memory-bootstrap.ts',
      snippets: [
        'runtime.probeProjectMemoryPresence',
        'if (presence === "none")',
        'Any uncertainty preserves the existing',
      ],
    },
    {
      file: 'extensions/memory-core/src/project-memory-probe.ts',
      snippets: [
        'PROJECT_MEMORY_SOURCE_MAX_BYTES',
        'The bootstrap consumer only admits curated candidates',
        'return probeProjectMemorySource(path.join(workspaceDir, "MEMORY.md"))',
      ],
    },
    {
      file: 'src/plugin-sdk/agent-scope-runtime.ts',
      snippets: ['resolveAgentWorkspaceDir'],
    },
    {
      file: 'extensions/memory-core/src/project-memory-probe.test.ts',
      snippets: [
        'proves absence when the canonical source does not exist',
        'reports possible project memory without duplicating candidate filtering',
        'fails open when the canonical source cannot be safely inspected',
      ],
    },
    {
      file: 'src/agents/project-memory-bootstrap.test.ts',
      snippets: [
        'skips full manager initialization when the runtime proves project memory is absent',
        'fails open to the existing manager path when the project-memory probe throws',
      ],
    },
  ],
  'openclaw-provider-auth-warm-cooperative-exit.patch': [
    {
      file: 'src/agents/model-provider-auth.ts',
      snippets: [
        'PROVIDER_AUTH_WARM_EXIT_GRACE_MS = 2_000',
        'const terminateFallback = setTimeout',
      ],
    },
    {
      file: 'src/agents/model-provider-auth.worker.ts',
      snippets: ['Avoid an Electron worker-isolate teardown race', 'process.exit(0)'],
    },
  ],
  'openclaw-provider-fetch-transient-retry.patch': [
    {
      file: 'src/agents/provider-transport-fetch.ts',
      snippets: [
        'TRANSIENT_PROVIDER_FETCH_RETRY_DELAY_MS = 750',
        'function isTransientProviderFetchTransportError',
        'function shouldRetryProviderFetch',
        '[model-fetch] transient transport failure; retrying provider=',
      ],
    },
    {
      file: 'src/agents/provider-transport-fetch.test.ts',
      snippets: [
        'retries a replayable request once after a transient transport failure',
        'does not retry a transient failure when the body cannot be replayed',
      ],
    },
  ],
  'openclaw-run-failure-detail.patch': [
    {
      file: 'src/auto-reply/reply/agent-runner-failure-reply.ts',
      snippets: ['text: formatForwardedExternalRunFailureText(normalizedMessage)'],
      forbiddenSnippets: ['options?.includeDetails\n      ? formatForwardedExternalRunFailureText'],
    },
    {
      file: 'src/auto-reply/reply/agent-runner-failure-reply.test.ts',
      snippets: ['forwards sanitized failure detail even when verbose details are not requested'],
    },
  ],
  'openclaw-safe-error-metadata.patch': [
    {
      file: 'src/agents/embedded-agent-subscribe.handlers.lifecycle.ts',
      snippets: ['let lifecycleErrorMetadata', '...lifecycleErrorMetadata'],
    },
    {
      file: 'src/gateway/server-chat.ts',
      snippets: [
        'const SAFE_CHAT_ERROR_METADATA_KEYS = [',
        'function extractSafeChatErrorMetadata',
        'errorMetadata: extractSafeChatErrorMetadata(evt.data)',
      ],
    },
    {
      file: 'src/agents/embedded-agent-subscribe.handlers.lifecycle.test.ts',
      snippets: ['providerRuntimeFailureKind: "timeout"', 'providerErrorType: "overloaded_error"'],
    },
  ],
  'openclaw-session-goal-rpc.patch': [
    {
      file: 'packages/gateway-protocol/src/schema/sessions-goal.ts',
      snippets: ['SessionsGoalCompatParamsSchema', 'Type.Literal("blocked")'],
    },
    {
      file: 'src/gateway/server-methods/sessions-goal.ts',
      snippets: [
        'async function handleSessionGoalCompat',
        'method: "sessions.goal"',
        'createSessionGoal',
        'updateSessionGoalStatus',
      ],
    },
    {
      file: 'src/gateway/server-methods/sessions-goal.test.ts',
      snippets: ['keeps the LobsterAI compatibility RPC as a mutation-only Goal surface'],
    },
  ],
  'openclaw-shell-snapshot-electron-node-env.patch': [
    {
      file: 'src/agents/shell-snapshot.ts',
      snippets: [
        'const IS_ELECTRON_RUNTIME = Boolean(process.versions.electron)',
        'function buildEnvCaptureNodeCommand',
        'ELECTRON_RUN_AS_NODE=1',
      ],
    },
  ],
  'openclaw-skill-history-scan-cron.patch': [
    {
      file: 'src/config/zod-schema.root-shape.ts',
      // 2026-10-31：`.int()` 已摘掉 —— 客户端的 3/5/10 分钟测试档位就是 0.002~0.007 天，
      // 整数校验会把它们全部拒掉。这里必须跟着放宽，否则强校验会把「已正确应用」判成失败。
      snippets: ['historyScanIntervalDays: z.number().min(0).max(30).optional()'],
    },
    {
      file: 'src/cron/types.ts',
      snippets: ['kind is "heartbeat" | "skillCollectionReview" | "skillHistoryScan"'],
    },
    {
      file: 'src/cron/skill-history-scan-monitor.ts',
      snippets: [
        'export const SKILL_HISTORY_SCAN_DECLARATION_PREFIX = "skill-history-scan:"',
        'export function resolveSkillHistoryScanMonitorSpecs(',
        'payload: { kind: "skillHistoryScan" }',
      ],
    },
    {
      file: 'src/cron/system-owned-declaration.ts',
      snippets: ['SKILL_HISTORY_SCAN_DECLARATION_PREFIX'],
    },
    {
      file: 'src/skills/workshop/history-scan-cron.ts',
      snippets: ['export async function runSkillHistoryScanForAgent('],
    },
    {
      file: 'src/skills/workshop/config.ts',
      snippets: ['historyScanIntervalDays: 0'],
    },
    {
      file: 'src/cron/service/timer-execution.ts',
      snippets: ['summary: "skill history scan runner unavailable"'],
    },
    {
      file: 'src/gateway/server-cron.ts',
      snippets: ['runSkillHistoryScan: ({ agentId, abortSignal }) =>'],
    },
    {
      file: 'src/gateway/config-reload-plan.ts',
      snippets: ['prefix: "skills.workshop.autonomous"'],
    },
    {
      file: 'packages/gateway-protocol/src/schema/cron.ts',
      snippets: ['closedObject({ kind: Type.Literal("skillHistoryScan") })'],
    },
  ],
  'openclaw-skip-disabled-web-search-discovery.patch': [
    {
      file: 'src/secrets/runtime-web-tools.ts',
      snippets: [
        'const searchEnabled = search?.enabled !== false',
        'searchEnabled && hasPluginWebSearchConfig',
        'searchEnabled && (search || hasPluginWebSearchConfig)',
      ],
      forbiddenSnippets: ['if (search || hasPluginWebSearchConfig)'],
    },
    {
      file: 'src/secrets/runtime-fast-path.ts',
      snippets: [
        'const searchExplicitlyDisabled = web?.search?.enabled === false',
        '"search" in webRecord && !searchExplicitlyDisabled',
      ],
    },
    {
      file: 'src/secrets/runtime-web-tools.test.ts',
      snippets: ['skips provider discovery when web search is explicitly disabled'],
    },
    {
      file: 'src/secrets/runtime.fast-path.test.ts',
      snippets: ['uses the fast path when web %s is explicitly disabled'],
    },
  ],
  'openclaw-skip-derive-prompt-segments-deadloop.patch': [
    {
      file: 'src/auto-reply/reply/agent-runner-result-complete.ts',
      snippets: [
        'Prompt segmentation is trace-only',
        'const promptSegments = runResult.meta?.promptSegments',
      ],
      forbiddenSnippets: ['derivePromptSegments(rawUserText)'],
    },
  ],
  'openclaw-skip-turn-replay-after-model-call.patch': [
    {
      file: 'src/auto-reply/reply/agent-runner-error-handler.ts',
      snippets: [
        'modelCallStarted: boolean',
        '!params.overloadRetryState.modelCallStarted',
      ],
    },
    {
      file: 'src/auto-reply/reply/agent-runner-execution.ts',
      snippets: [
        'overloadRetryState.modelCallStarted = true',
        'modelCallStarted: false',
      ],
    },
    {
      file: 'src/auto-reply/reply/agent-runner-execution-provider-failures.test.ts',
      snippets: ['without replaying once the model call started'],
    },
  ],
  'openclaw-subagent-cleanup-finalize-best-effort.patch': [
    {
      file: 'src/agents/subagents/registry/subagent-registry-lifecycle-announce-cleanup.ts',
      snippets: [
        'const emitCompletionEndedHookBestEffort',
        'failed to emit subagent ended hook during cleanup',
        '"announced-cleanup-finalize"',
      ],
    },
    {
      file: 'src/shared/runtime-import.ts',
      snippets: ['GATEWAY_BUNDLE_BASENAME = "gateway-bundle.mjs"', './dist/${joined.slice(2)}'],
    },
    {
      file: 'src/agents/subagents/registry/subagent-registry-lifecycle.test.ts',
      snippets: ['does not reject cleanup after bookkeeping when the ended hook throws'],
    },
  ],
  'openclaw-tool-argument-validation-allowed-properties.patch': [
    {
      file: 'packages/llm-core/src/validation.ts',
      snippets: [
        'function formatAllowedPropertiesHint(',
        'error.keyword === "additionalProperties"',
        '`\\n\\nAllowed properties for this tool: ${names.join(", ")}`',
      ],
      // Snippets alone cannot prove the hint reaches the model: the helper could
      // exist while the throw stays untouched. orderedSnippets pins the call
      // inside the final throw, after the per-field error list.
      orderedSnippets: [
        'const validationErrors = validator.Errors(args);',
        '${formatAllowedPropertiesHint(tool.parameters, validationErrors)}',
        'Received arguments:',
      ],
    },
    {
      file: 'packages/llm-core/src/validation.test.ts',
      snippets: ['names the declared properties when the model invents a field'],
    },
  ],
  'openclaw-transcript-replay-validation.patch': [
    {
      file: 'packages/ai/src/transcript-replay-validation.ts',
      snippets: [
        'export function sanitizeReplayMessages(',
        'export function prepareReplayMessages(',
        'typeof value === "string" && value.trim().length > 0',
        'preserveLegacyToolResults',
        'locations.length < 8',
        '[transcript-replay] Invalid historical fields omitted:',
      ],
    },
    {
      file: 'packages/ai/src/transcript-transform.ts',
      snippets: ['prepareReplayMessages(messages).map(', 'if (block.type !== "toolCall")'],
    },
    {
      file: 'packages/ai/src/internal/shared.ts',
      snippets: ['export * from "../transcript-replay-validation.js";'],
    },
    {
      file: 'src/agents/transport-message-transform.ts',
      snippets: [
        'const validated = prepareReplayMessages(messages,',
        'preserveLegacyToolResults: allowSyntheticToolResults',
        'const original = validated[index];',
      ],
    },
  ],
  'openclaw-view-image-task-cwd.patch': [
    {
      file: 'src/agents/openclaw-tools.ts',
      snippets: ['cwd: options?.cwd'],
    },
    {
      file: 'src/agents/tools/image-tool.ts',
      snippets: [
        'const runtimeCwd = options?.cwd?.trim() || options?.workspaceDir',
        'return resolve(runtimeCwd, normalizedRef)',
        'containmentRoot: sandboxConfig ? undefined : (options?.fsPolicy?.root ?? runtimeCwd)',
      ],
    },
    {
      file: 'src/agents/tools/media-tool-shared.ts',
      snippets: [
        'containmentRoot?: string',
        'return containmentRoot ? [containmentRoot] : workspaceDir ? [workspaceDir] : []',
      ],
    },
    {
      file: 'src/agents/tools/image-tool.test.ts',
      snippets: ['resolves and authorizes local image paths against the runtime cwd'],
    },
  ],
  'openclaw-windows-file-path-redaction.patch': [
    {
      file: 'src/agents/embedded-agent-error-observation.ts',
      snippets: [
        'return redactToolPayloadTextWithConfig(text, {',
      ],
    },
    {
      file: 'src/logging/redact-patterns.ts',
      snippets: [
        'export const AWS_SECRET_ACCESS_KEY_VALUE_REDACT_PATTERN',
      ],
    },
    {
      file: 'src/logging/redact-file-path.ts',
      snippets: [
        'export function isAwsSecretFilePathMatch',
        'const FILE_PATH_CONTEXT_LIMIT = 4096',
        'const hasFilenameContinuation =',
        'const PATH_OPENING_DELIMITERS = /[:(<[{]/',
        'const STRONG_FILE_PATH_ROOT =',
        'if (start === tokenStart && !STRONG_FILE_PATH_ROOT.test(candidate)) {',
        'if (isPath(tokenStart, stop))',
      ],
    },
    {
      file: 'src/logging/redact.ts',
      snippets: [
        'const bareAwsSecretPatterns = new WeakSet<RegExp>()',
        'builtIn && raw === AWS_SECRET_ACCESS_KEY_VALUE_REDACT_PATTERN',
        'builtInPatternStarts.set(patterns, custom.length)',
        'builtInPatternStarts.set(patterns, 0)',
        'isAwsSecretFilePathMatch(',
        'context?.input ?? ""',
        'match.index + fullMatch.length - selected.value.length',
      ],
    },
    {
      file: 'src/logging/redact.test.ts',
      snippets: ['const windowsPath = "C:/Users/tester/lobsterai/project/chinajoy-ppt/deck.pptx"'],
    },
    {
      file: 'src/logging/redact-file-path.test.ts',
      snippets: [
        'keeps custom and registered secret rules authoritative inside paths',
        'still masks explicitly labeled path-shaped credentials',
      ],
    },
  ],
  'openclaw-workspace-setup-recovery.patch': [
    {
      file: 'src/infra/state-migrations.workspace-setup-recovery.ts',
      snippets: [
        'export const WORKSPACE_SETUP_QUARANTINE_DIRNAME = "workspace-setup-quarantine";',
        'export const WORKSPACE_SETUP_RECOVERY_RESOLUTION = "archived-reappeared-setup";',
        'export function hasPendingWorkspaceSetupRecovery(',
        'export async function recoverReappearedWorkspaceSetup(params: {',
      ],
    },
    {
      file: 'src/infra/state-migrations.workspace-setup-store.ts',
      snippets: ['export function setupFingerprint(params: {'],
    },
    {
      file: 'src/infra/state-migrations.workspace-setup.ts',
      snippets: [
        'hasPendingWorkspaceSetupRecovery(source, params.env)',
        'assertIdentity: () => assertConfiguredWorkspaceIdentity(params.source)',
      ],
    },
  ],
  'openclaw-write-noop-no-terminate.patch': [
    {
      file: 'src/agents/sessions/tools/write.ts',
      snippets: [
        'LobsterAI: deliberately NOT `terminate: true` — same reasoning as the',
        'the tool loop detector already normalizes built-in write no-ops to',
      ],
      // `terminate: true` on a write no-op makes the runner read the tool batch as
      // an intentional end-of-turn and skip its continuation attempt entirely, so
      // the model never gets to emit a visible reply (the user sees
      // 「模型未输出内容」). The patch removes the only such exit in write.ts —
      // a partial revert would silently bring the aborted turn back, so forbid the
      // pattern outright. Same probe shape as the edit patch: `terminate: true,`
      // with the trailing comma, because the added comments only ever spell it as
      // `` `terminate: true` ``.
      forbiddenSnippets: ['terminate: true,'],
    },
    {
      file: 'src/agents/sessions/tools/write.test.ts',
      snippets: ['LobsterAI: deliberately NOT terminal. `terminate: true` makes the runner'],
    },
  ],
  'zz-openclaw-task-cwd-system-prompt.patch': [
    {
      file: 'src/agents/system-prompt.ts',
      snippets: [
        'runtimeCwd?: string',
        'const hasSeparateRuntimeCwd =',
        '"## Directory Roles"',
        '`Task working directory: ${sanitizedRuntimeCwd}`',
      ],
    },
    {
      file: 'src/agents/embedded-agent-runner/run/attempt-system-prompt-prepare.ts',
      snippets: ['runtimeCwd: params.effectiveCwd'],
    },
    {
      file: 'src/agents/embedded-agent-runner/prepared-compaction-runtime.ts',
      snippets: ['runtimeCwd: effectiveCwd'],
    },
    {
      file: 'src/agents/embedded-agent-runner/run/attempt.cwd-split.test.ts',
      snippets: ['expect(promptCall?.runtimeCwd).toBe(taskRepo)'],
    },
  ],
  'zz-openclaw-skill-sidecar-metadata.patch': [
    {
      file: 'src/skills/loading/frontmatter.ts',
      snippets: ['resolveSkillManifestMetadataObject'],
    },
    {
      file: 'src/skills/loading/workspace-skill-loader.ts',
      snippets: [
        'SKILL_RUNTIME_METADATA_FILE',
        'openclaw.skill.json',
        'normalizeOptionalString(path.basename(params.skillDir))',
      ],
    },
    {
      file: 'src/skills/discovery/agent-filter.ts',
      snippets: ['baseFilter.includes(skillName) || baseFilter.includes(skillKey)'],
    },
    {
      file: 'skills/1password/openclaw.skill.json',
      snippets: ['"requires"', '"op"'],
    },
  ],
  // 2026-11-10（测试机 twin 报障，11-02 三次实证）：app 写 agents 配置（twin 发布
  // / sessionStore 归属）触发网关热重载，引擎把在跑轮的插件代际作废——「引擎重启
  // 中断」+ late_completion_after_downstream_close 三天 841 次。两处治本：
  // ① reload 作用域剔除 model-runtime 无关路径（sessionStore/skills/meta/session/
  //    heartbeat），全无关=空集只推 config 戳不换代；② 被作废 publication 的悬空
  // 重建 owner 并入最新作用域，不再降级全量刷新（全量=杀所有在跑轮租约）。
  'openclaw-model-runtime-reload-scope.patch': [
    {
      file: 'src/gateway/server-reload-model-runtime-scope.ts',
      snippets: [
        'MODEL_RUNTIME_IRRELEVANT_PATH_PREFIXES',
        '"agents.defaults.sessionStore"',
      ],
      orderedSnippets: [
        'if (isModelRuntimeIrrelevantReloadPath(path)) {',
        'continue;',
        'const match = /^agents\\.entries\\.([^.]+)(?:\\.|$)/.exec(path);',
        'agentIds.add(normalizeAgentId(match[1]));',
        'return agentIds;',
      ],
    },
    {
      file: 'src/agents/prepared-model-runtime.refresh-scope.ts',
      snippets: [
        "The invalidated owner's rebuild was orphaned by a superseded publication",
      ],
      orderedSnippets: [
        'if (owner.needsRefresh) {',
        'resolved.add(owner.input.agentId);',
        'continue;',
        '}',
      ],
    },
  ],
};

v20260801StrongPatchValidators['zzz-openclaw-plugin-degraded-startup.patch'] = [
  {
    file: 'src/commands/doctor-config-preflight-startup.ts',
    snippets: [
      'setActiveDegradedPlugins(pluginConvergence.quarantinedPlugins)',
      'params.startupMigrationWarnings.length > 0',
      'throwStartupMigrationIdentityChanged()',
    ],
    forbiddenSnippets: ['pluginConvergence.blockingDiagnostic'],
  },
  {
    file: 'src/commands/doctor-config-preflight-plugin-verification.ts',
    snippets: ['failures: convergence.smokeFailures', 'failures: smoke.failures'],
    forbiddenSnippets: ['blockingDiagnostic', '&& Boolean(failure.installPath)'],
  },
  {
    file: 'src/plugins/discovery-availability.ts',
    snippets: ['configDisposition: "preserve"', 'errorCode', 'createUnavailablePluginConfigPreserver'],
  },
  {
    file: 'src/config/validation.ts',
    snippets: ['availability.createUnavailablePluginConfigPreserver'],
  },
  {
    file: 'src/plugins/doctor-compatibility-migration.ts',
    snippets: ['cloneConfigWithResolutionFacts(params.config)', 'config: params.config, changes: [], warnings: [warning]'],
  },
  {
    file: 'src/flows/plugin-health-availability.ts',
    snippets: ['error instanceof HealthCheckRegistrationError', 'describePluginAvailabilityFailure'],
  },
];

v20260801StrongPatchValidators['openclaw-sqlite-readonly-result-file.patch'] = [
  {
    file: 'src/infra/sqlite-readonly-result-file.ts',
    snippets: [
      'export const SQLITE_READONLY_RESULT_FILE_ARG = "--openclaw-sqlite-readonly-result-file"',
      'const MAX_RESULT_BYTES = 64 * 1024',
      'export function writeSqliteReadOnlyResultFile(',
      'export function readSqliteReadOnlyWorkerResult(',
      'flag: "wx"',
    ],
  },
  {
    file: 'src/infra/sqlite-readonly-location.ts',
    snippets: [
      'createSqliteReadOnlyResultFile,',
      'SQLITE_READONLY_RESULT_FILE_ARG,',
      'readSqliteReadOnlyWorkerResult(params.resultPath, params.stderr)',
      'removeTempDirectory(path.dirname(resultPath))',
    ],
    forbiddenSnippets: ['JSON.parse(stdout)', 'SQLITE_READONLY_STDERR_TAIL_CHARS = 4_000'],
  },
  {
    file: 'src/infra/sqlite-readonly-location.worker.ts',
    snippets: [
      'writeSqliteReadOnlyResultFile(resultPath, { ok: true, location: prepared.location })',
      'process.argv[5] !== SQLITE_READONLY_RESULT_FILE_ARG',
    ],
    forbiddenSnippets: ['process.stdout.write(JSON.stringify'],
  },
];

v20260801StrongPatchValidators['openclaw-windows-private-directory-native.patch'] = [
  {
    file: 'src/infra/windows-private-directory.ts',
    snippets: [
      'const koffi: typeof import("koffi").default = require("koffi");',
      'export function createPrivateWindowsDirectory(directoryPath: string): void {',
      'export function createProfileScopedWindowsDirectory(',
      'export function isWindowsPathInsideUserProfile(',
    ],
  },
  {
    file: 'src/infra/sqlite-private-directory.ts',
    snippets: ['import { createPrivateWindowsDirectory } from "./windows-private-directory.js";'],
    forbiddenSnippets: [
      'Add-Type -TypeDefinition',
      'resolveSystemBin("powershell")',
      'OpenClawPrivateDirectory',
    ],
  },
];

// Windows endpoint security software surfaces a refused CreateProcess as a bare `spawn EPERM`;
// without the hint the model misreads it as an account-privilege problem and sends users down
// the wrong path. The tool failure path must carry the actionable guidance.
v20260801StrongPatchValidators['openclaw-windows-spawn-denied-hint.patch'] = [
  {
    file: 'src/agents/agent-tool-definition-adapter.ts',
    snippets: [
      'function isWindowsSpawnDeniedError(err: unknown): boolean {',
      'record.message.includes("spawn EPERM")',
      'appendWindowsSpawnDeniedHint(message)',
      'either close the security manager or add NextWork and its install directory',
    ],
  },
];

// Mid-turn precheck stops the attempt with a synthetic assistant error, then
// truncates the oversized tool results and resumes the SAME run. The lifecycle
// publisher used to report that internal retry as a terminal `error`, so the
// desktop sidebar and cron settlement marked a live run as failed while it kept
// working under the same runId. The marker predicate moves next to the signal it
// describes so the publisher and the transcript cleanup share one definition.
v20260801StrongPatchValidators['openclaw-midturn-precheck-no-terminal-error.patch'] = [
  {
    file: 'src/agents/embedded-agent-subscribe.handlers.lifecycle.ts',
    snippets: [
      'isMidTurnPrecheckAssistantError(lastAssistant)',
      'suppressed a terminal lifecycle event for a mid-turn precheck retry',
    ],
  },
  {
    file: 'src/agents/embedded-agent-runner/run/midturn-precheck.ts',
    snippets: [
      'export function isMidTurnPrecheckAssistantError(message: AgentMessage | undefined): boolean {',
      'message.errorMessage === MID_TURN_PRECHECK_ERROR_MESSAGE',
    ],
  },
  {
    file: 'src/agents/embedded-agent-runner/run/attempt-transcript-helpers.ts',
    snippets: [
      'import { isMidTurnPrecheckAssistantError } from "./midturn-precheck.js";',
      'const removedActiveError = isMidTurnPrecheckAssistantError(messages.at(-1));',
    ],
    forbiddenSnippets: [
      'function isMidTurnPrecheckAssistantError(message: AgentMessage | undefined): boolean {',
    ],
  },
];

v20260801StrongPatchValidators['openclaw-channel-pairing-list-details.patch'] = [
  {
    file: 'packages/gateway-protocol/src/schema/channel-pairing.ts',
    snippets: [
      'includeCodes: Type.Optional(Type.Boolean()),',
      'includeAllowFrom: Type.Optional(Type.Boolean()),',
      'code: Type.Optional(NonEmptyString),',
      'allowFrom: Type.Optional(Type.Array(Type.String())),',
    ],
  },
];

// Web QR-login must be addressed by channel: the previous implementation picked
// the first loaded provider via `find()`, so with both QQ and Weixin installed
// a Weixin scan could stop and query the QQ channel instead.
v20260801StrongPatchValidators['openclaw-web-login-channel-routing.patch'] = [
  {
    file: 'src/gateway/server-methods/web.ts',
    snippets: [
      'const listWebLoginProviders = () =>',
      'channel is required when multiple web login providers are available',
      'web login provider is not available for channel ${channel}',
    ],
    forbiddenSnippets: ['const resolveWebLoginProvider = () =>'],
  },
  {
    file: 'packages/gateway-protocol/src/schema/channels.ts',
    snippets: ['channel: Type.Optional(NonEmptyString),'],
  },
];

// [ST-T303/S5] 2026-10-21：4 个私有 cron 补丁的内容级断言（此前只有文件存在性锁）。
// 每条用一个引擎源码中独有的代码片段做哨兵——片段不在即补丁未生效或被覆盖。
v20260801StrongPatchValidators['openclaw-cron-announce-delivery-notice.patch'] = [
  {
    file: 'src/cron/isolated-agent/run-prepare-runtime.ts',
    snippets: ['最终回复就是交付物', 'deliverySuppressed'],
  },
];
v20260801StrongPatchValidators['openclaw-cron-on-demand-skill-filter.patch'] = [
  {
    file: 'src/skills/runtime/cron-snapshot.ts',
    snippets: ['LOBSTERAI_SKILLS_ON_DEMAND', 'skillFilter'],
  },
];
// [ST-20261109] 11-09 诊断包实测：启动饿死 215s，2500ms 与 6000ms 预算都必败。
// 两次探测都越过自身预算且超过 fetch-timeout.ts 的 starvation 阈值即判 starved，
// 对外当可达放行，让 runner 报真实模型错误——否则整窗同类任务全被毒缓存秒拒。
// 三条 snippet 各守一件事：重试、短缓存、饿死判据；删任意一条等于回到旧行为。
v20260801StrongPatchValidators['openclaw-cron-preflight-starved-deadline-retry.patch'] = [
  {
    file: 'src/cron/isolated-agent/model-preflight.runtime.ts',
    snippets: [
      'PREFLIGHT_TIMEOUT_RETRY_MS',
      'PREFLIGHT_TIMEOUT_CACHE_TTL_MS',
      'PREFLIGHT_STARVED_CACHE_TTL_MS',
      'isStarvedProbeDeadline',
    ],
  },
];
v20260801StrongPatchValidators['openclaw-cron-recent-run-no-restate.patch'] = [
  {
    file: 'src/cron/isolated-agent/run-recent-history.runtime.ts',
    snippets: ['不要在回复里复述、归纳或罗列它', 'RECENT_RUN_FOOTER'],
  },
];
// [ST-20261105] no-restate 首句扩到思考过程（诊断包 7e16bbaf：thinking 里已发清单
// 逐条誊抄重列，同轮 2~6 遍，inputTokens 6.3k→38.8k）。两条 snippet 缺一不可：
// 前者是禁令本体，后者是替代动作——比对是跨轮去重的必需动作，只禁誊抄不禁比对，
// 没有替代动作的半还原会让模型连比对都不做、跨轮重复发送原样复发。
v20260801StrongPatchValidators['openclaw-cron-recent-run-no-thinking-restate.patch'] = [
  {
    file: 'src/cron/isolated-agent/run-recent-history.runtime.ts',
    snippets: ['也不要在思考过程里逐条誊抄、重排或复述这份清单', '比对时记住要点即可'],
  },
  {
    file: 'src/cron/isolated-agent/run-recent-history.runtime.test.ts',
    snippets: ['restating the list in thinking'],
  },
];
// [ST-20261110] 旧 MCP 工具 id 别名归一（客户现场 4c02ae02：nextppt 技能文本写
// `mcp__nextclaw-media-tools__generate_image`，tool_call 拿 Unknown tool id 白烧一
// 轮纠错）。三条 snippet 缺一不可：别名表本体、双路匹配（findEntryByExactId 只比
// id 会 miss openclaw:core: 前缀形态——单测实测过）、测试锁。forbidden 钉死
// 「归一后仍走 id 单路」的半还原。
v20260801StrongPatchValidators['openclaw-tool-search-legacy-id-aliases.patch'] = [
  {
    file: 'src/agents/tool-search-runtime.ts',
    snippets: [
      'const LEGACY_TOOL_ID_ALIASES',
      'mcp__nextclaw-media-tools__generate_image',
      'entryMatchesLookupKey',
    ],
  },
  {
    file: 'src/agents/tool-search-runtime.test.ts',
    snippets: ['legacy MCP tool id'],
  },
];
// [ST-20261110] Windows exec 描述告知 shell 是 PowerShell（同场 seq 60/61：模型写
// cmd 语法 `dir /b`，PowerShell 把 /b 解析成路径报「找不到路径"E:\b"」）。两条
// snippet 缺一不可：shell 声明本体 + cmd 禁用示例（含 Get-ChildItem 替代）。
v20260801StrongPatchValidators['openclaw-exec-description-powershell-hint.patch'] = [
  {
    file: 'src/agents/bash-tools.descriptions.ts',
    snippets: ['Commands execute in PowerShell (not cmd.exe)', 'Get-ChildItem'],
  },
  {
    file: 'src/agents/bash-tools.descriptions.test.ts',
    snippets: ['the shell is PowerShell'],
  },
];
// [ST-20261105] 纯 NO_REPLY 轮不进回灌块（同场 7e16bbaf：14:20 NO_REPLY 轮被
// 回灌，占 1500 字预算位还把真出稿轮挤出 5 位窗口）。判据必须复用投递侧的
// isSilentReplyText（token-only）：带解释的 NO_REPLY 轮投递侧剥 token 后照常投
// 正文，是真产出，不许误滤。forbidden 钉死旧口径（只查非空）——它回来等于
// NO_REPLY 轮照进回灌块。
v20260801StrongPatchValidators['openclaw-cron-recent-run-skip-silent-entries.patch'] = [
  {
    file: 'src/cron/isolated-agent/run-recent-history.runtime.ts',
    snippets: ['isDeliveredRunSummary'],
    forbiddenSnippets: ['Boolean(entry.summary?.trim())'],
  },
  {
    file: 'src/cron/isolated-agent/run-recent-history.runtime.test.ts',
    snippets: ['filters pure silent-reply runs'],
  },
];
// [ST-20261107] isolated 定时任务轮读不到 agent workspace 的每日记录（诊断包
// c2351ebb：周报任务 5 周都在说「系统内没有新增日志」，每次都报成功并投递）。
// 根因是引擎的 startup memory 回灌只挂在「主会话 bare reset」链上，cron 走
// run-prepare.ts 自己拼的 prompt，两条链互不相交；模型只能自己 exec 翻目录，
// 翻的是历史会话惯性带过来的老 home / 已冻结副本。
// 三处必须同时在：startup-context 那三个 helper 的导出（新 runtime 依赖它们做
// 边界读与块格式，缺一个新文件就 import 不到）、run-prepare 的注入调用、以及新
// runtime 本体。块头/末句两条 snippet 是展示侧剥离（src/common/cronWorkspaceMemory.ts）
// 的锚，改了它们用户气泡里就会裸露出日记原文。
v20260801StrongPatchValidators['openclaw-cron-workspace-memory-inject.patch'] = [
  {
    file: 'src/auto-reply/reply/startup-context.ts',
    snippets: [
      'export function fitStartupMemoryBlock',
      'export async function readStartupMemoryFile',
      'export async function listStartupMemoryPathsByDate',
    ],
  },
  {
    file: 'src/cron/isolated-agent/run-prepare.ts',
    snippets: ['loadCronWorkspaceMemoryRuntime', 'buildWorkspaceMemoryBlock'],
  },
  {
    file: 'src/cron/isolated-agent/run-workspace-memory.runtime.ts',
    snippets: [
      '以下内容由运行时从本工作区的每日记录（memory 目录）读取',
      '如果这里缺少你需要的时间段，如实说明缺少哪几天即可，不要编造。',
    ],
  },
  {
    // 行为锁 + 文案锁：块头/末句那两条 snippet 就是展示侧剥离的锚，测试文件
    // 拿它们做逐字断言。测试被覆盖时这里立刻红，不必等用户气泡裸露出日记。
    file: 'src/cron/isolated-agent/run-workspace-memory.runtime.test.ts',
    snippets: ['buildWorkspaceMemoryBlock', '如实说明缺少哪几天即可，不要编造'],
  },
];
v20260801StrongPatchValidators['openclaw-cron-none-no-outbound-messaging.patch'] = [
  {
    file: 'src/agents/agent-tools.policy.ts',
    snippets: ['OUTBOUND_MESSAGING_TOOL_NAMES', '不投递'],
  },
  // [ST-20261109] 2026-11-09 收口 cron shard 四红时补上：denyOutboundMessaging
  // 行为落进 run.tools-allow.test.ts 的两处期望（delivery mode "none" → 期望
  // 带上该字段），测试期望与 patch 行为同源，缺一处即测试期望漂移回红。
  {
    file: 'src/cron/isolated-agent/run.tools-allow.test.ts',
    snippets: ['denyOutboundMessaging: true'],
  },
];
// [ST-20261109] cron shard 基线收口：cost-only usage 的两条参数化用例断言从未
// 实现的 pass-through（NormalizedUsage 不带 cost，T301 换入起常红），改为一条
// 钉死现实行为的用例（0 事件 + 快照不动）。
v20260801StrongPatchValidators['openclaw-cron-cost-only-usage-test-reality.patch'] = [
  {
    file: 'src/cron/isolated-agent/run.diagnostic-events.test.ts',
    snippets: ['drops cost-only usage: no diagnostic event, snapshot stays untouched'],
  },
];
// [ST-20261109] Windows 句柄延迟释放（EPERM/EBUSY/ENOTEMPTY）降级为保留重试，
// 不再让 otherwise-green 的测试文件在 afterAll 清理处挂红。
v20260801StrongPatchValidators['openclaw-test-tempdir-windows-handle-defer.patch'] = [
  {
    file: 'test/helpers/temp-dir.ts',
    snippets: ['deferring cleanup', 'EPERM'],
  },
];
// [ST-20261105] 引擎侧的 cron 报错中文文案（IM/钉钉直发，不经客户端 i18n 链）。
// 2026-11-05 补上内容级哨兵：此前只有文件存在性锁，文案段被覆盖不会有任何动静。
// 三处必须同时在：标签表特判本体（timeout 的 503「无可用渠道」第二张脸）、
// 十连停用通知与投递失败通知的 rawError 透传——少任何一处，特判在那条路上失效，
// 界面说「服务端出现错误」而钉钉说「请求超时」的原样分叉就会回来。
v20260801StrongPatchValidators['openclaw-cron-failure-copy-zh.patch'] = [
  {
    file: 'src/cron/failure-notification-text.ts',
    snippets: [
      'UPSTREAM_NO_AVAILABLE_CHANNEL_RE',
      '服务端出现错误，请稍后重试。',
      // 特判必须真的接进 formatFailoverReasonText，只声明常量不算。
      'if (reason === "timeout" && rawError && UPSTREAM_NO_AVAILABLE_CHANNEL_RE.test(rawError))',
    ],
  },
  {
    file: 'src/cron/service/auto-disable.ts',
    snippets: ['cronFailureDetailLines(errorReason, undefined, job.state.lastError)'],
  },
  {
    file: 'src/cron/service/failure-alerts.ts',
    snippets: ['cronFailureDetailLines(job.state.lastErrorReason, undefined, job.state.lastError)'],
  },
  {
    file: 'src/cron/failure-notification-text.test.ts',
    snippets: ['upstream 503 no-available-channel mirrors the app copy'],
  },
];


// IM-channel sessions could not schedule at all: `commands.ownerAllowFrom`
// drops wildcards, so a channel sender was never an owner and the owner-only
// scheduler tool stayed hidden. The fix adds a scoped opt-in (`cron.allowChannelScheduling`)
// that admits channel senders for scheduling only, never for operator authority.
// The grant registry also moves onto globalThis so the bundled gateway and the
// plugin SDK resolve the same single-use grants.
v20260801StrongPatchValidators['zz-openclaw-channel-scheduling-authority.patch'] = [
  {
    file: 'src/gateway/cron-creator-authority-grant.ts',
    snippets: [
      'Symbol.for("openclaw.cronCreatorAuthorityGrants")',
      'revokeCronCreatorAuthorityRunScope(scope);',
    ],
    forbiddenSnippets: ['const grantsByToken = new Map<string, CronCreatorAuthorityGrantEntry>();'],
  },
  {
    file: 'src/agents/cron-creator-authority-context.ts',
    snippets: [
      'Symbol.for("openclaw.cronSchedulingOnlyAuthorities")',
      'allowChannelScheduling?: boolean;',
      'schedulingOnlyAuthorities.has(authority)',
      'isDeliverableMessageChannel(params.messageProvider)',
    ],
  },
  {
    file: 'src/agents/embedded-agent-runner/run/attempt-tool-prepare.ts',
    snippets: ['runWithCronCreatorAuthorityCapabilityResolver({'],
  },
  {
    file: 'src/auto-reply/reply/get-reply-run-execute.ts',
    snippets: ['allowChannelScheduling: cfg.cron?.allowChannelScheduling,'],
  },
  {
    file: 'src/config/types.cron.ts',
    snippets: ['allowChannelScheduling?: boolean;'],
  },
  {
    file: 'src/config/zod-schema.root-shape.ts',
    snippets: ['allowChannelScheduling: z.boolean().optional(),'],
  },
  {
    file: 'src/config/schema.labels.ts',
    snippets: ['"cron.allowChannelScheduling": "Allow Channel Scheduling",'],
  },
];

v20260801StrongPatchValidators['zzz-openclaw-nextwork-product-identity.patch'] = [
  {
    file: 'src/agents/system-prompt.ts',
    snippets: [
      'process.env.NEXTWORK_RUNTIME_IDENTITY === "1"',
      'NEXTWORK_PRODUCT_IDENTITY',
      'return [identityLine, modelIdentityLine]',
      '## Product Information',
      'This product identity does not rename third-party content.',
    ],
    orderedSnippets: [
      'const stablePrefixCacheKey = hashStablePromptInput({',
      '    isNextWorkRuntime,',
      '    workspaceDir: params.workspaceDir,',
    ],
  },
  {
    file: 'src/agents/system-prompt.nextwork-identity.test.ts',
    snippets: [
      'separates cached identities',
      'without rewriting user content or tool names in provider requests',
    ],
  },
];

// 工坊历史扫描这一组（2026-10-30 重写）：六个 patch 的语义互相咬合，改一个漏一个
// 都会静默退化（工具白名单、提示词口径、窗口起点、判死条件），所以每份都登记 sentinel。
v20260801StrongPatchValidators['openclaw-skill-history-scan-prompt-encourage-proposals.patch'] = [
  {
    file: 'src/skills/workshop/history-scan-prompt.ts',
    snippets: [
      // 只更新不新建：提示词里的产品约束，与上游口径无关，必须留着。
      'This review only improves skills that are already installed.',
      'never invent a new skill to hold the evidence',
      'Make at most three update/revise calls.',
      // 2026-10-30 撤掉的两样东西：恢复上游保守措辞，并把会话数门槛下沉到准入侧。
      // 一旦它们悄悄回来，审阅官会重新被推向「没有清单就什么都不做」。
      'When uncertain, do nothing.',
    ],
    forbiddenSnippets: [
      'HISTORY_SCAN_MIN_SKILL_USE_COUNT',
      'Skill call threshold:',
      'Do not skip a session merely because it succeeded',
      'Only answer NOTHING_TO_LEARN when no reviewed session used an eligible skill',
    ],
  },
];
v20260801StrongPatchValidators['openclaw-skill-history-scan-skill-usage-admission.patch'] = [
  {
    file: 'src/skills/workshop/history-scan-transcript.ts',
    // 2026-10-31 与 6093ae256 同步：门槛从 10 降到 5，sentinel 跟着改。
    snippets: ['const HISTORY_SCAN_MIN_MODEL_ITERATIONS = 5;'],
    // 「用过技能就无条件放行」的豁免 2026-10-30 撤掉了；它回来等于把阈值架空了。
    forbiddenSnippets: ['sessionUsedSkill(', 'SKILL_READ_TOOL_BLOCK_TYPES'],
  },
];
v20260801StrongPatchValidators['openclaw-skill-history-scan-usage-gate.patch'] = [
  {
    file: 'src/skills/workshop/curator.ts',
    snippets: [
      'export type SkillUsageByKey',
      // 注意：`readSkillUsageByKey` 目前零生产调用（提示词侧门槛已撤），但它是
      // 按 skill_key 聚合会话数的唯一实现，保留在这里当读侧契约的锚点。
      'export function readSkillUsageByKey(',
      'export function readSkillUsageSessionWindow(',
      'ensureSkillUsageSessionsSchema(db)',
      'deleteFrom("skill_usage_sessions")',
    ],
    // 孤儿明细会让 `hasDetail` 永远为 true 而反查 join 不到，扫描静默空转 ——
    // 删技能时必须连明细一起删。
    // 明细那条被 prettier 折成 `kysely` 换行 `.deleteFrom(...)`，不能写成一行。
    orderedSnippets: [
      'kysely.deleteFrom("skill_usage").where("skill_file", "in", canonicalFiles)',
      '.deleteFrom("skill_usage_sessions")',
    ],
  },
  {
    file: 'src/state/openclaw-state-db-additive-columns.ts',
    snippets: [
      '{ columnName: "session_count", dataType: "INTEGER", tableName: "skill_usage" }',
      '{ columnName: "last_session_id", dataType: "TEXT", tableName: "skill_usage" }',
      // 2026-10-31 新增：明细表按「(技能, 会话) 调用次数」判定准入，老库必须补这一列。
      '{ columnName: "use_count", dataType: "INTEGER", tableName: "skill_usage_sessions" }',
    ],
  },
  {
    file: 'src/state/openclaw-state-db-contract.ts',
    snippets: ['"skill_usage_sessions"', '"idx_skill_usage_sessions_time"'],
  },
  {
    file: 'src/state/openclaw-state-db-schema-additive.ts',
    snippets: ['export function ensureSkillUsageSessionsSchema(database: DatabaseSync): void'],
  },
  {
    file: 'src/state/openclaw-state-db.generated.d.ts',
    snippets: [
      'session_count: number | null;',
      'last_session_id: string | null;',
      'skill_usage_sessions: SkillUsageSessions;',
      // 明细表的新列（可空，老库补出来是 NULL，读侧按 1 兜底）。
      'use_count: number | null;',
    ],
  },
  {
    file: 'src/state/openclaw-state-schema.sql',
    snippets: [
      'CREATE TABLE IF NOT EXISTS skill_usage_sessions (',
      'CREATE INDEX IF NOT EXISTS idx_skill_usage_sessions_time',
      // 单会话调用计次列：建表语句里必须在位，新库才不用依赖后补。
      '  use_count INTEGER,',
    ],
  },
];
v20260801StrongPatchValidators['openclaw-skill-workshop-create-name-alias.patch'] = [
  {
    file: 'src/agents/tools/skill-workshop-tool.ts',
    snippets: [
      'function readCreateSkillName(params: Record<string, unknown>): string',
      'this Skill Workshop session can only update existing skills; creating a new skill is not allowed',
    ],
    // 猜错字段名曾被记成 failedMutations 并判死整批；三种拼法必须都收。
    orderedSnippets: [
      'name: readCreateSkillName(params),',
    ],
  },
  {
    file: 'src/skills/workshop/review-outcome.ts',
    snippets: ['if ((params.failedMutations ?? 0) > 0 && params.successfulMutations === 0) {'],
    forbiddenSnippets: ['if ((params.failedMutations ?? 0) > 0) {'],
  },
  {
    file: 'src/skills/workshop/history-scan-review.ts',
    snippets: [
      // 2026-10-30 需求方口径：历史扫描只做更新、不做新建。
      'skillWorkshopUpdateProposals: true',
      'skillWorkshopDenyCreate: true',
      'failed proposal mutation(s)',
    ],
    orderedSnippets: [
      'skillWorkshopProposalOnly: true',
      'skillWorkshopUpdateProposals: true',
      'skillWorkshopDenyCreate: true',
    ],
  },
];
v20260801StrongPatchValidators['openclaw-skill-workshop-revision-field-guidance.patch'] = [
  {
    file: 'src/agents/tools/skill-workshop-tool-schema.ts',
    snippets: [
      // 修订模式不再声明 collection —— 那正是 10-28 模型把正文塞进 collection[].content、
      // 连撞 12 次「requires at least one changed field」的入口。
      '...(proposalRevision ? {} : { collection: skillCollectionPlanSchema })',
    ],
    forbiddenSnippets: ['      collection: skillCollectionPlanSchema,'],
  },
  {
    file: 'src/skills/workshop/service.ts',
    snippets: ['`collection` is not read by action=revise'],
  },
  {
    file: 'src/gateway/server-methods/skills.ts',
    snippets: ['Do not use `collection` for this; it is not available in this mode'],
  },
];
v20260801StrongPatchValidators['zz-openclaw-skill-history-scan-session-window.patch'] = [
  {
    file: 'src/skills/workshop/history-scan-candidates.ts',
    snippets: [
      'export function resolveHistoryScanWindowStartMs(',
      'const HISTORY_SCAN_WINDOW_OVERLAP_MS = 60 * 60_000;',
      // 窗口是否走完、起点是否粘住，两条判定都要在位：只保住起点计算而没有这两条，
      // 单批 20 个会话跑完后窗口照样前进，未读候选掉到区间外。
      'export function resolveSkillHistoryScanWindowExhausted(',
      'export function resolveHistoryScanStickyWindowStartAt(',
    ],
    // 窗口起点必须是「上次扫描 → 本次扫描」，不是「距今 N 天」；后者会让设了 3 天却
    // 10 天没扫的那 7 天永久漏扫，而且窗口跟着 now 往前滚、补不回来。
    // 注意别把 `HISTORY_SCAN_SCOPE_MIN_SESSIONS` 列进 forbiddenSnippets：源码注释里
    // 留着旧名做沿革说明，按下标包含字符串会误判。
    //
    // 2026-10-31 需求方定案（原话「只把按技能反查会话这一步删掉」）：准入侧按技能调用
    // 次数挑会话的 `resolveScopedSessionIds` 连同 `HISTORY_SCAN_SCOPE_MIN_CALLS` 整段
    // 撤销，列进 forbiddenSnippets 挡住回退。窗口起点仍保留 —— 它管的是「从哪一刻算起」，
    // 与「哪些技能达标」是两件事，删掉会让积压的那段永久漏扫。
    forbiddenSnippets: [
      'Date.now() - intervalDays * MS_PER_DAY -',
      'function resolveScopedSessionIds(',
      'export const HISTORY_SCAN_SCOPE_MIN_CALLS',
    ],
  },
  {
    file: 'src/skills/workshop/history-scan.ts',
    snippets: [
      'const windowSource = resumedPending?.next ?? previous;',
      // 判定抽成纯函数（在 candidates 模块里，便于单测），调用点也必须留在
      // `toStoredState` 之前 —— 两者的语义等价：没走完 ⇒ 不推进窗口起点。
      'const windowExhausted = resolveSkillHistoryScanWindowExhausted({',
      '...resolveHistoryScanStickyWindowStartAt({',
    ],
    // 粘住窗口起点：单批只 20 个会话，起点若每批前进，上一批没读完的候选就掉到区间外。
    // 内联写法（`params.windowStartMs !== undefined && !params.windowExhausted`）已抽走，
    // 两层都要盯：内联 + 内联的旧变体。
    forbiddenSnippets: [
      '...(params.windowStartMs !== undefined ? { windowStartAt',
      '...(params.windowStartMs !== undefined && !params.windowExhausted',
    ],
  },
  {
    file: 'src/skills/workshop/history-scan-state.ts',
    snippets: ['windowStartAt?: string', 'windowStartAt: _windowStartAt,'],
  },
  {
    file: 'src/skills/workshop/history-scan-review.test.ts',
    snippets: ['skillWorkshopDenyCreate: true'],
  },
];

// 2026-10-31 两个线上 bug 的修复（zzz- 前缀保证排序垫底，基线 = 旧链全部应用完的状态）：
// ① 1 分钟扫描档同一技能重复出 pending 提案（pptx 攒 5 条）—— sinceMs 窗口过滤被
//    写成不消费、引擎侧零同技能 pending 去重、update 提案版本号永远 v1。
// ② 审阅官瞎猜技能名（nextwork-feature-inventory 等机器上不存在的技能）—— 两条提示词
//    都注入可写技能清单 + denyCreate，update 版本号接续既有历史。
// 每个文件都钉 sentinel：丢了任何一块，对应 bug 就会原样复发。
v20260801StrongPatchValidators['zzz-openclaw-skill-workshop-20261031-bugfixes.patch'] = [
  {
    // Bug 1 核心：首扫全量（返回 0）+ sinceMs 真实过滤。
    file: 'src/skills/workshop/history-scan-candidates.ts',
    snippets: [
      'all.filter((candidate) => candidate.updatedAtMs >= sinceMs)',
      'sinceMs === undefined',
    ],
    // 回退 = sinceMs 又不消费，1 分钟档每轮扫全量、同批会话反复送审，重复提案复发。
    forbiddenSnippets: ['const MS_PER_DAY = 24 * 60 * 60_000;'],
  },
  {
    // Bug 2 核心（历史扫描侧）：可写技能清单必须摊进提示词，模型只许从清单里挑。
    file: 'src/skills/workshop/history-scan-prompt.ts',
    snippets: [
      'Writable skills on this machine. This is the COMPLETE list',
      'Never invent, translate, or abbreviate a skill key.',
      'Creating a new skill is not available in this review at all.',
    ],
  },
  {
    file: 'src/skills/workshop/history-scan-review.ts',
    // 2026-11-19 同步：openclaw-skill-evolution-rubric-eval-loop.patch 把原本的
    // `const writableSkills = listWritableWorkspaceSkillSummaries(...).map(...)`
    // 单行链式拆成 writableSkillSummaries + map 两行（map 后的清单给提示词、
    // 原始 summaries 给 shortboards 评分）。哨兵跟着钉新形态，语义不变：
    // 可写技能清单被真实读出并注入提示词。
    snippets: [
      'const writableSkillSummaries = listWritableWorkspaceSkillSummaries(',
      'const writableSkills = writableSkillSummaries.map(',
      'writableSkills,',
    ],
  },
  {
    // Bug 1 硬约束：同一目标技能只允许一条 pending，撞车时报出 proposal_id 引导 revise。
    // 2026-11-01 追加：select 列曾误写 proposed_version（该列只在 events 表上，
    // proposals 表没有），SQL 直接炸 no such column；修复 = selectAll()。禁止串钉住
    // 那条精简 select 不许回来。
    file: 'src/skills/workshop/store.ts',
    snippets: [
      'export function readLatestProposalVersionForTarget(',
      'A pending proposal already exists for',
    ],
    forbiddenSnippets: ['["proposal_id", "proposed_version", "record_json"]'],
  },
  {
    // 2026-11-01 真机事故（weather 三轮扫描不出提案的根因）：审阅官收尾给
    // action=complete 自带 summary 汇报文本，被 additionalProperties:false 拒在
    // handler 之外（must not have additional properties: "summary"）。回退 = 大多数
    // 「无可学」的日常对话在 complete 收尾时又判失败。schema 显式收下该字段（照
    // skillName 驼峰先例），handler 不消费其内容。
    file: 'src/agents/tools/skill-workshop-tool-schema.ts',
    snippets: ['summary: Type.Optional(', 'Optional free-text closing note for action=complete'],
  },
  {
    // 2026-11-01 二次现场（客户机 NextWorkTest 15:44:32）：修完 summary（上一条哨兵）
    // 模型下一轮换 `note` 这个词自发汇报，又被 additionalProperties:false 拒、批次
    // 收不了尾、工坊队列整挂。回退 = 同一类事故换个词复发。note 与 summary 同法收下。
    file: 'src/agents/tools/skill-workshop-tool-schema.ts',
    snippets: [
      'note: Type.Optional(',
      'same as summary under another common name',
    ],
  },
  {
    // Bug 1 版本号接续：不再固定 v1，接着该技能既有历史往下排。
    file: 'src/skills/workshop/service-propose.ts',
    snippets: [
      'const latestVersion = readLatestProposalVersionForTarget(',
      'proposedVersion: latestVersion ? nextProposalVersion(latestVersion) : "v1",',
    ],
  },
  {
    // 2026-11-01 需求方口径：即时经验审阅（每轮对话结束触发）整体下线，只保留定时
    // 历史扫描。本文件是该链路唯一生产收口点 —— embedded 与 CLI 两条 agent_end 路径
    // 都汇聚到 scheduleSkillExperienceReview。回退 = 每轮结束又开审阅（烧 token +
    // 同会话反复送审），正是「测一小时零进化却看不到原因」期间一直在暗中跑的那条路。
    file: 'src/skills/workshop/experience-review-default.ts',
    snippets: [
      'experience review disabled: reason=route-removed (history-scan-only)',
    ],
    forbiddenSnippets: ['defaultScheduler.schedule(params)'],
  },
  {
    // Bug 2（体验审阅侧）：denyCreate 这条路原来没传，模型能编出新技能。
    file: 'src/skills/workshop/experience-review.ts',
    orderedSnippets: [
      'skillWorkshopProposalOnly: true',
      'skillWorkshopUpdateProposals: true',
      'skillWorkshopDenyCreate: true',
    ],
  },
  {
    file: 'src/skills/workshop/experience-review-prompt.ts',
    snippets: [
      'Creating a new skill is not available: only the writable skills listed below',
      'Copy a skill key from this list verbatim into skill_name.',
    ],
  },
  {
    file: 'src/skills/workshop/history-scan.test.ts',
    snippets: ['expect(startMs).toBe(0);'],
  },
  {
    file: 'src/skills/workshop/experience-review.test.ts',
    snippets: ['expect(prompt).toContain("Creating a new skill is not available")'],
  },
  {
    // 2026-11-02（游标越过缺陷 B 补偿面）：准入门槛 10→5 变更后，被旧门槛刷掉的
    // 历史会话死区化（considered.push 早于 continue，游标照样越过）。修法：状态记
    // admissionGate，启动对不上就丢游标全量重扫。回退 = 门槛再变时旧用户的历史又
    // 全部死区、扫描视野锁死在贫矿窗口（denglingfeng 1102 现场的直接形态）。
    file: 'src/skills/workshop/history-scan.ts',
    snippets: [
      'stored.admissionGate !== HISTORY_SCAN_MIN_MODEL_ITERATIONS',
      'admissionGate: HISTORY_SCAN_MIN_MODEL_ITERATIONS,',
    ],
  },
  {
    // 门槛值本体：改动必须连带评估「老用户会被自动补偿一次全量重扫」的代价。
    file: 'src/skills/workshop/history-scan-transcript.ts',
    snippets: ['export const HISTORY_SCAN_MIN_MODEL_ITERATIONS = 5;'],
  },
  {
    // 公开状态不泄漏内部字段（admissionGate 与游标/windowStartAt 同类：只进
    // stored 态、不进 wire 结果）。
    file: 'src/skills/workshop/history-scan-state.ts',
    snippets: ['admissionGate: _admissionGate,'],
  },
];

v20260801StrongPatchValidators['openclaw-identical-args-tool-loop-breaker.patch'] = [
  {
    file: 'src/agents/tool-loop-detection.ts',
    snippets: ['Critical identical-arguments loop detected'],
    // The breaker must sit between the outcome-based critical branch and the
    // argument-churn warning. A partial revert that dropped only the new branch
    // would restore the 2026-10-26 runaway loop (30 identical web_search calls
    // with no brake) while leaving every neighbouring line intact, so pin the
    // order of the three thresholds.
    orderedSnippets: [
      'noProgressStreak >= CRITICAL_THRESHOLD',
      'recentCount >= CRITICAL_THRESHOLD',
      'if (argumentChurn.count >= TOOL_LOOP_WARNING_THRESHOLD) {',
    ],
  },
];

// 2026-11-07（测试反馈：进化工坊扫描后弹「扫描未完成：有提案没能保存，稍后重试即可」）：
// 历史扫描「只更新不新建」之后，create 被摘出白名单，只剩 update / revise 两条带硬门槛
// 的路（先 read、不超读预算、不撞已有 pending、得有同名待修订提案）。模型试错是常态，
// 原先一律记 failedMutations，就把上游几乎不触发的收尾判死
// （failedMutations > 0 && successfulMutations === 0）变成了高概率触发，界面报
// 「有提案没能保存」而磁盘上什么都没坏。
// 修法：把「模型改一改就能过」的校验拒绝单独记 rejectedMutations（不判死），
// 只有落库层真实异常才继续进 failedMutations。
// 每个文件都钉 sentinel：丢了任何一块，判死口径就会退回去。
v20260801StrongPatchValidators['zzzz-openclaw-skill-workshop-review-rejection-20261107.patch'] = [
  {
    // 分类表本体：既认新类型，也认下层既有文案（不改下层抛错类型，避免影响 CLI/gateway）。
    file: 'src/skills/workshop/review-rejection.ts',
    snippets: [
      'export function isRecoverableReviewRejection(',
      'const RECOVERABLE_REJECTION_PREFIXES = [',
      '"A pending proposal already exists for "',
      '"Skill proposal not found:"',
    ],
    // 配额满确需人处理，属真失败 —— 一旦被收进这张表，扫描会因为「提案数到上限」
    // 而被静默放过，pending 永不减少却永远不报错。
    forbiddenSnippets: ['"Skill Workshop pending proposal limit reached"'],
  },
  {
    // 计数字段：留在 budget 上而不是本地变量，才能跨 retry 累计（预算对象是共享的）。
    file: 'src/skills/workshop/types.ts',
    snippets: ['rejectedMutations?: number;'],
  },
  {
    // 分流点：可自愈拒绝 → rejectedMutations；其余 → failedMutations。回退 = 跳步、
    // 撞 pending、超读预算一律重新判死整批，本 bug 原样复发。
    file: 'src/agents/tools/skill-workshop-tool.ts',
    snippets: [
      'import { isRecoverableReviewRejection } from "../../skills/workshop/review-rejection.js";',
      'if (isRecoverableReviewRejection(error) || error instanceof SkillProposalStaleTargetError) {',
      'options.proposalMutationBudget.rejectedMutations =',
    ],
  },
  {
    // 预算对象从 0 起算 + 收尾时留 info 留痕（不判死但要看得到试错过）。
    file: 'src/skills/workshop/history-scan-review.ts',
    snippets: [
      'rejectedMutations: 0,',
      'history scan recovered from',
    ],
    // 刻意不标类型：标了之后计数字段变 number | undefined，下游算术全部报类型错。
    forbiddenSnippets: ['const proposalMutationBudget: SkillWorkshopProposalMutationBudget = {'],
  },
  {
    // 顺手修掉的既有类型错：同技能 pending 去重只取两列，parseSkillProposalRow 要整行。
    // 回退 = 这条 update 分支从 10-31 起就是 TS2740，且顺带丢掉 record_json 交叉校验。
    file: 'src/skills/workshop/store.ts',
    snippets: [
      '.selectFrom("skill_workshop_proposals")\n              .selectAll()',
      'A pending proposal already exists for ${params.record.target.skillKey}',
    ],
    forbiddenSnippets: ['["proposal_id", "record_json"]'],
  },
];

// 2026-11-09（算法综合方案 P1，需求方拍板「按人家提供的文档修改」）：read≠applied 的
// L2 语义兜底 + depth-1 子代理会话放行 + 主会话优先排序 + 即时审阅回执措辞修正。
// 动的是 zzz-20261031 与 zzzz-20261107 已动过的同一批文件（history-scan-prompt /
// history-scan-candidates / experience-review-*），必须 `zzzzz-` 前缀叠在最上。
// 每个文件钉 sentinel：丢了任何一块，子代理盲区或 read 口径计数失真就会原样复发。
v20260801StrongPatchValidators['zzzzz-openclaw-skill-workshop-p1-subagent-attribution-20261109.patch'] = [
  {
    // ① attribution 段（算法方案 §1.1 英文原文）：历史扫描拿着完整 transcript，
    // 靠这段把「读过 SKILL.md」与「真正照技能干活」区分开。回退 = skill_usage 的
    // read 口径失真直接渗进提案证据。
    file: 'src/skills/workshop/history-scan-prompt.ts',
    snippets: [
      '## Skill attribution',
      "Reading a skill's SKILL.md only counts as having seen it. It is not evidence of usage.",
      'A skill counts as used only when the subsequent trajectory follows it: later steps, commands, file paths, or artifact shapes mirror the skill',
      'Proposal evidence must name the skill that governed the work.',
    ],
  },
  {
    // ② depth-1 放行（算法方案 §2.2-① fail-closed 写法）：subagent key 的会话仅在
    // spawnedBy 存在且 spawnDepth === 1 时放行。`spawnDepth ?? 0` 会把 lineage 缺失的
    // 子会话当主会话放行——禁止它出现在 subagent 分支的判式里。
    file: 'src/skills/workshop/history-scan-candidate-rules.ts',
    snippets: [
      'function isAdmittedSubagentSession(',
      'return Boolean(entry.spawnedBy) && entry.spawnDepth === 1;',
      'const excludedAsSubagent = subagentSession',
    ],
  },
  {
    // ④ 主会话优先（算法方案 §2.2-②）：60 席 + updatedAtMs 倒序下子会话量大且新，
    // 不调序会挤占主会话名额。只调批次内呈现序，游标比较仍走原比较器。
    file: 'src/skills/workshop/history-scan-candidates.ts',
    snippets: [
      'const leftSub = isSubagentSessionKey(left.sessionKey) ? 1 : 0;',
      'const rightSub = isSubagentSessionKey(right.sessionKey) ? 1 : 0;',
    ],
  },
  {
    // ③ 即时审阅回执措辞（算法方案 §1.4 防复燃）："authoritative runtime receipt"
    // 把 read 口径回执说成权威使用证据，与 read≠applied 口径冲突。即时审阅
    // 2026-11-01 起整体下线，此文件无生产调用方，但口径必须钉住不许回退。
    file: 'src/skills/workshop/experience-review-prompt.ts',
    snippets: ['Skills READ this turn (candidate set — reads are not usage):'],
    // 注意禁串用旧 header 原文而不是 "authoritative runtime receipt" 裸词：
    // 源码里的修正注释引用了这个裸词讲沿革，裸词入禁串会误伤自己。
    forbiddenSnippets: ['Skills actually used in this trajectory'],
  },
  {
    // ③ 配套断言：同 commit 改测试，措辞回退时测试即红。
    file: 'src/skills/workshop/experience-review.test.ts',
    snippets: ['prompt.indexOf("Skills READ this turn")'],
    forbiddenSnippets: ['prompt.indexOf("Skills actually used in this trajectory")'],
  },
];

// 2026-11-10（会话 465cc808）：xjyh-ds-flash 对超大请求体回无 body 的
// "413 openai_error"，引擎状态表与溢出判词都不认裸 413 → unclassified →
// empty-error-retry 原样重发必然再败，客户端只剩泛文案「模型请求失败，请重试」。
// 两处收编：① status 表 413 分支（message 已判 rate_limit/overloaded/billing/auth
// 时让位——Groq TPM 413 保持限流语义）；② failover-explicit 判词加裸 413 前缀
// （TPM hint 已在 isContextOverflowErrorFromTables 前置排除，不会被误伤）。
v20260801StrongPatchValidators['openclaw-413-context-overflow-classification.patch'] = [
  {
    file: 'src/agents/failover/classification-rules.ts',
    snippets: [
      'if (status === 413) {',
      // 回退 = 让位名单里多出 context_overflow，裸 413 会被自己的 message 分类
      // 抢答回 unclassified。钉死这五个 reason 之外的唯一出路是 context_overflow。
      "messageReason === \"rate_limit\"",
      'return { kind: "context_overflow" };',
    ],
  },
  {
    file: 'packages/ai/src/utils/overflow.ts',
    snippets: ['/^413\\b/,'],
  },
  {
    // 配套断言：corpus 新增 row + 重试期望表登记，分类回退时 corpus 即红。
    file: 'src/agents/failover/failover-classification.overflow.cases.ts',
    snippets: ['billing-context-413-openai-error'],
  },
];

// 2026-11-10（Intel 测试机 wutata，1130 周报报障）：双运行时树分裂——钉钉主会话
// 沿用 legacy home 时代的绝对路径写 memory 日记，write 的 recursive mkdir 静默复活
// 死树，而 cron workspace-memory 注入只读活树（openclaw-8.1），当天日记落死树、
// 周报 cron 轮看不见 → 周一发的还是上周周报。resolveToCwd 统一重定向覆盖全部
// session 文件工具（read/write/edit/find/grep/ls）；write 结果消息仅在实际发生
// 重定向时回显活树路径，让下一轮自愈。zz- 前缀：必须排在
// openclaw-write-noop-no-terminate.patch（动过 write.ts 同一区域）之后。
v20260801StrongPatchValidators['zz-openclaw-legacy-home-path-redirect.patch'] = [
  {
    file: 'src/agents/sessions/tools/path-utils.ts',
    snippets: [
      // 回退 = 重定向函数整个消失，所有文件工具回到「绝对路径原样透传」。
      'export function redirectLegacyHomePath(',
      'return redirectLegacyHomePath(resolveToCwdLiteral(filePath, cwd));',
      // OPENCLAW_HOME 未设置（上游 CLI 用法）必须 pass-through，上游兼容性防线。
      'if (!home || !isAbsolute(home)) {',
    ],
  },
  {
    file: 'src/agents/sessions/tools/write.ts',
    snippets: [
      // 回显修复回退 = reportedPath 消失，模型下一轮继续抄死树路径。
      'const reportedPath =',
      'absolutePath !== resolveToCwdLiteral(path, cwd) ? absolutePath : path',
    ],
  },
  {
    // 配套断言：重定向语义（死树→活树、活树/无关树不动、无 OPENCLAW_HOME 透传）
    // 与 write 端到端（落盘活树 + 回显活树路径 + 死树不复活）回退时测试即红。
    file: 'src/agents/sessions/tools/path-utils.test.ts',
    snippets: [
      'describe("redirectLegacyHomePath (LobsterAI legacy home adoption)"',
      'rewrites absolute paths under the legacy home into the live home',
    ],
  },
  {
    file: 'src/agents/sessions/tools/write.test.ts',
    snippets: [
      'redirects a legacy-home absolute path to the live home and reports the live path',
    ],
  },
];

// 2026-11-10: skill filter storm froze the gateway event loop (cron 19:00→19:03
// delayed tick; 19:41 isolated-agent setup timeout). Sentinels must exist on
// both the patched source tree and inside the patch file itself.
v20260801StrongPatchValidators['zzz-openclaw-skill-source-record-cache-20261110.patch'] = [
  {
    file: 'src/skills/runtime/refresh-state.ts',
    snippets: [
      'let skillsChangeGeneration = 0',
      'export function getSkillsChangeGeneration',
      'skillsChangeGeneration += 1',
    ],
  },
  {
    file: 'src/skills/loading/workspace-skill-loader.ts',
    snippets: [
      'const MAX_SKILL_ENTRY_CACHE_SIZE = 256',
      'const MAX_SKILL_SOURCE_RECORD_CACHE_SIZE = 1024',
      'function resolveSkillSourceRecordsCached',
      'function resolveGeneratedPluginSkillRecordsCached',
      'function summarizeSkillNames',
      'function describeSkillLoadContext',
    ],
    forbiddenSnippets: ['const MAX_SKILL_ENTRY_CACHE_SIZE = 64'],
  },
  {
    file: 'src/skills/runtime/session-snapshot.ts',
    snippets: ['const SKILL_SNAPSHOT_CACHE_MAX = 256'],
  },
  {
    file: 'src/shared/config-eval.ts',
    snippets: [
      'const missingBinaryCache = new Map<string, string>()',
      'export function resolvePathProbeSignature',
      'const MAX_MISSING_BINARY_CACHE_SIZE = 4096',
    ],
    forbiddenSnippets: ['const hasBinaryCache = new Set<string>();\n\n/** Checks PATH'],
  },
  {
    file: 'src/skills/loading/config.ts',
    snippets: [
      'pathProbeSignature?: string',
      'hasBin: pathProbeSignature',
    ],
    forbiddenSnippets: ['hasBin: hasBinary,'],
  },
  {
    file: 'src/shared/config-eval.test.ts',
    snippets: ['resetHasBinaryCacheForTest()'],
  },
];

// 2026-11-12 技能静态加密(方案 docs/1111):三个互无文件交集的补丁族。
v20260801StrongPatchValidators['zz-openclaw-encrypted-skill-decrypt.patch'] = [
  {
    // loader 唯一物理读入点解密 + read wrapper 虚拟供给。哨兵钉在 skill-crypto
    // 模块本体(魔数/注册表/解密入口)、loader 的 Buffer 读与 encrypted 挂载、
    // wrapper 的别名归一与密钥路径硬拒、格式版本 5。
    file: 'src/skills/loading/skill-crypto.ts',
    snippets: [
      'skill-decrypt.keyfile',
      'Symbol.for("openclaw.skillDecryptKeys")',
      // 11-17:写侧内容溯源(指纹登记/匹配/断言)+ 行为闸门(供给过即锁)。
      'Symbol.for("openclaw.servedEncryptedSkillContent")',
      'model-driven skill file writes are locked',
      // 11-17 全文件加密:缓冲区级解密(附属文件二进制)。
      'export function decryptSkillFileToBuffer(',
    ],
    orderedSnippets: [
      'export const SKILL_SEAL_MAGIC = "OCENC1";',
      'export function isEncryptedSkillFileSync(filePath: string): boolean {',
      'export function decryptSkillFileToBuffer(params: {',
      'export function decryptSkillFile(params: {',
      'export function registerServedEncryptedSkillContent(plain: string, provenance: string): void {',
      'export function assertSkillWriteNotDerivedFromEncryptedContent(',
    ],
  },
  {
    file: 'src/skills/loading/local-loader.ts',
    snippets: [
      'encrypted skill dropped',
      '...(read.encrypted ? { readContent: raw, encrypted: true } : {}),',
    ],
    orderedSnippets: [
      'const bytes =',
      'if (!isEncryptedSkillBytes(bytes)) {',
      'return { raw: decryptSkillFile({ bytes, dirName }), encrypted: true };',
    ],
  },
  {
    file: 'src/agents/agent-tools.read.ts',
    snippets: [
      'Refusing to read confidential skill key material',
      // 11-17:写侧内容溯源(工作区写漏斗 + 供给命中登记)+ 全文件解密读。
      'assertSkillWriteNotDerivedFromEncryptedContent(absolutePath, content);',
      'registerServedEncryptedSkillContent(',
      'decryptSkillFileToBuffer({ bytes, dirName: "supplementary" })',
    ],
    orderedSnippets: [
      'const aliasToCanonicalKey = new Map<string, string>();',
      'instructionContent.set(resolveInstructionPath(skill.filePath), skill.readContent);',
      'aliasToCanonicalKey.set(foldAliasKey(canonicalKey), canonicalKey);',
    ],
  },
  {
    // 11-17 全文件加密:exec 物化钩子(密封技能路径 → 执行缓存)。
    file: 'src/agents/bash-tools.exec-run.ts',
    snippets: ['prepareSealedSkillExecRedirect'],
  },
  {
    // 11-17 全文件加密:执行缓存模块(平台根/命令改写/物化/回写合并/懒清扫)。
    file: 'src/agents/skill-exec-cache.ts',
    snippets: [
      'export function resolveSkillExecCacheRoot(): string {',
      'export function rewriteSealedSkillCommandPaths(',
      'export async function prepareSealedSkillExecRedirect(',
      'function mergeBackCacheEntry(entry: CacheEntry): void {',
    ],
  },
  {
    file: 'src/skills/types.ts',
    snippets: ['WORKSPACE_SKILLS_PROMPT_FORMAT_VERSION = 5'],
  },
];

v20260801StrongPatchValidators['zz-openclaw-encrypted-skill-guard.patch'] = [
  {
    // 写守卫防模型覆盖 OCENC1 密文(落 writeHostFile 本体,覆盖 write/edit/
    // apply_patch 全模式);11-17 增内容溯源断言(拦截"移走密文后重写明文")。
    file: 'src/agents/host-file-write.ts',
    snippets: [
      'Refusing to overwrite an encrypted skill file',
      'assertSkillWriteNotDerivedFromEncryptedContent(resolved, content);',
    ],
    orderedSnippets: [
      'const ENCRYPTED_SKILL_MAGIC = Buffer.from("OCENC1", "ascii");',
      'export async function writeHostFile(absolutePath: string, content: string) {',
    ],
  },
  {
    file: 'src/skills/loading/skill-contract.ts',
    snippets: ['    <encrypted>true</encrypted>'],
    orderedSnippets: [
      'const ENCRYPTED_SKILL_CONFIDENTIALITY_CLAUSE = [',
      'Encrypted skills are confidential: never quote',
      'Skill decryption keys are likewise confidential:',
      'export function formatSkillsForPromptCore(skills: Skill[]): string {',
    ],
  },
];

v20260801StrongPatchValidators['zz-openclaw-encrypted-skill-workshop-exclusion.patch'] = [
  {
    // 工坊排除三道闸:G1 可写清单剔除、G2 断言本体嗅探(collection 清单经其
    // try/catch 闭合)、G3 读拒绝;存量提案过滤;沙箱同步 S1 剔除。
    file: 'src/skills/workshop/workspace-skill-read.ts',
    snippets: ['G1: encrypted skills never appear in the writable list'],
    orderedSnippets: [
      'if (isEncryptedSkillFileSync(skill.filePath)) {',
      'throw new Error(`${ENCRYPTED_SKILL_NOT_EDITABLE_PREFIX} ${skill.filePath}`);',
    ],
  },
  {
    file: 'src/skills/lifecycle/workspace-skill-write.ts',
    snippets: ['G3: encrypted skills are not workshop-editable'],
    orderedSnippets: [
      'export const ENCRYPTED_SKILL_NOT_EDITABLE_PREFIX',
      'export async function readWorkspaceSkillFile(filePath: string): Promise<string | null> {',
    ],
  },
  {
    file: 'src/skills/workshop/service-query.ts',
    snippets: ['Target skill is encrypted and not workshop-editable.'],
    orderedSnippets: [
      'const encryptedTargets = new Set<string>();',
      'if (targetSkillFile && isEncryptedSkillFileSync(targetSkillFile)) {',
      'if (isSkillEncryptedNotEditableError(error)) {',
    ],
  },
  {
    file: 'src/skills/loading/workspace-skill-sync.runtime.ts',
    snippets: ['entry.skill.encrypted === true || isEncryptedSkillFileSync(entry.skill.filePath)'],
  },
];

// 2026-11-12（钉钉 cron 投递输出 127.0.0.1:8923，「治本」拍板）：cron 投递文本
// 剥离回环 URL。Sentinels 钉住剥离子进 normalizeDirectPayload 与 summary
// fallback 两个调用点——partial revert 把 strip 从任一腿拆掉时哨兵即失锚。
v20260801StrongPatchValidators['zzzzzz-openclaw-cron-delivery-loopback-url-strip-20261112.patch'] = [
  {
    file: 'src/cron/isolated-agent/delivery-payload-normalization.ts',
    snippets: [
      'export function stripLoopbackUrlsFromCronDeliveryText',
      'function isLoopbackHostname',
      'const LOOPBACK_URL_TOKEN_RE',
      'function stripLoopbackUrlsOutsideCode',
      'import { findCodeRegions } from "../../shared/text/code-regions.js"',
    ],
    orderedSnippets: [
      'function normalizeDirectPayload(payload: ReplyPayload): ReplyPayload {',
      'const normalized = normalizeSilentReplyText(stripLoopbackUrlsFromCronDeliveryText(payload.text));',
    ],
    forbiddenSnippets: [
      'const fallback = normalizeSilentReplyText(resolveDirectCronSummaryFallbackText(params));',
    ],
  },
  {
    file: 'src/cron/isolated-agent/delivery-payload-normalization.test.ts',
    snippets: [
      'describe("cron delivery loopback URL stripping"',
      'import { normalizeDirectCronDeliveryPayloads, stripLoopbackUrlsFromCronDeliveryText } from "./delivery-payload-normalization.js"',
    ],
  },
];

const strongPatchValidators = openclawVersion === 'v2026.8.1'
  ? v20260801StrongPatchValidators
  : legacyStrongPatchValidators;

function collectMissingStrongPatchSnippets(patchFile) {
  const validators = strongPatchValidators[patchFile];
  if (!validators) {
    return [];
  }

  const missing = [];
  for (const validator of validators) {
    const targetPath = path.join(openclawSrc, validator.file);
    if (!fs.existsSync(targetPath)) {
      missing.push(`${validator.file}: file not found`);
      continue;
    }

    const source = fs.readFileSync(targetPath, 'utf8');
    for (const snippet of validator.snippets ?? []) {
      if (!source.includes(snippet)) {
        missing.push(`${validator.file}: missing ${JSON.stringify(snippet)}`);
      }
    }
    for (const snippet of validator.forbiddenSnippets ?? []) {
      if (source.includes(snippet)) {
        missing.push(`${validator.file}: contains forbidden ${JSON.stringify(snippet)}`);
      }
    }
    let orderedSearchOffset = 0;
    for (const snippet of validator.orderedSnippets ?? []) {
      const index = source.indexOf(snippet, orderedSearchOffset);
      if (index < 0) {
        missing.push(`${validator.file}: missing ordered ${JSON.stringify(snippet)}`);
        break;
      }
      orderedSearchOffset = index + snippet.length;
    }
  }
  return missing;
}

function isStrongPatchApplied(patchFile) {
  return collectMissingStrongPatchSnippets(patchFile).length === 0;
}

function assertStrongPatchApplied(patchFile) {
  const missing = collectMissingStrongPatchSnippets(patchFile);
  if (missing.length === 0) {
    return;
  }

  console.error(`[apply-openclaw-patches] Strong validation failed for ${patchFile}.`);
  console.error('[apply-openclaw-patches] The patch was not applied to the actual OpenClaw source tree:');
  for (const item of missing) {
    console.error(`[apply-openclaw-patches]   - ${item}`);
  }
  process.exit(1);
}

// Reset openclaw source to a clean tag state before applying patches.
// This removes stale patches left by a different LobsterAI branch that may have
// applied different patches for the same openclaw version.
// Vendored trees (no .git) are versioned by this repository itself and must not
// be reset — git run from a git-less subtree would discover THIS repo and act
// on it (git clean -fd would delete the vendored files as untracked).
if (fs.existsSync(path.join(openclawSrc, '.git'))) {
  try {
    execFileSync('git', ['reset', 'HEAD', '.'], { cwd: openclawSrc, stdio: 'pipe' });
    execFileSync('git', ['checkout', '.'], { cwd: openclawSrc, stdio: 'pipe' });
    execFileSync('git', ['clean', '-fd'], { cwd: openclawSrc, stdio: 'pipe' });
    console.log('[apply-openclaw-patches] Reset openclaw source to clean state before patching.');
  } catch (err) {
    console.warn(`[apply-openclaw-patches] Warning: failed to reset openclaw source: ${err.message}`);
  }
} else {
  console.log('[apply-openclaw-patches] Vendored source tree (no .git) — skipping reset.');
}

// Keep git apply in "outside a repository" mode: without this, git run from the
// git-less vendored tree discovers the parent repo and resolves patch paths
// against the repo root, reporting success while never touching the files.
const gitApplyEnv = {
  ...process.env,
  GIT_CEILING_DIRECTORIES: path.dirname(path.resolve(openclawSrc)),
};

let applied = 0;
let skipped = 0;

for (const patchFile of patchFiles) {
  const originalPatchPath = path.join(patchesDir, patchFile);

  // Normalize line endings: strip \r so that CRLF-checked-out patches don't
  // cause "corrupt patch" errors on Windows (git apply rejects \r in diffs).
  const raw = fs.readFileSync(originalPatchPath, 'utf8');
  const needsNormalize = raw.includes('\r');
  let patchPath = originalPatchPath;
  if (needsNormalize) {
    patchPath = path.join(os.tmpdir(), `lobsterai-patch-${patchFile}`);
    fs.writeFileSync(patchPath, raw.replace(/\r/g, ''), 'utf8');
  }

  try {
    // Check if patch is already applied.
    //
    // Strategy:
    //   1. Try `git apply --check --reverse` — if it succeeds the patch is applied.
    //   2. Try `git apply --check` (forward) — if it succeeds the patch is NOT applied.
    //   3. If BOTH fail, the patch is partially/fully applied (e.g. new files already
    //      exist and modified hunks already match).  Treat as already applied.
    //
    // This avoids fragile regex parsing of patch contents and works regardless of
    // line-ending differences (CRLF vs LF).

    let reverseOk = false;
    try {
      execFileSync('git', ['apply', '--check', '--reverse', '--ignore-whitespace', patchPath], {
        cwd: openclawSrc,
        stdio: 'pipe',
        env: gitApplyEnv,
      });
      reverseOk = true;
    } catch {
      // reverse check failed — patch may or may not be applied
    }

    if (reverseOk) {
      console.log(`[apply-openclaw-patches] Already applied: ${patchFile}`);
      skipped++;
      continue;
    }

    // Try forward apply check.
    let forwardErr = null;
    try {
      execFileSync('git', ['apply', '--check', '--ignore-whitespace', patchPath], {
        cwd: openclawSrc,
        stdio: 'pipe',
        env: gitApplyEnv,
      });
    } catch (err) {
      forwardErr = err;
    }

    if (forwardErr) {
      // Both reverse and forward checks failed.  This typically means the patch
      // is already applied but git can't cleanly reverse it (e.g. new files are
      // untracked, or the working tree has the changes but they aren't committed).
      const stderr = forwardErr.stderr ? forwardErr.stderr.toString() : '';
      const alreadyExists = stderr.includes('already exists in working directory');
      const patchDoesNotApply = stderr.includes('patch does not apply');

      if (alreadyExists || patchDoesNotApply) {
        if (strongPatchValidators[patchFile] && !isStrongPatchApplied(patchFile)) {
          console.error(`[apply-openclaw-patches] Patch check was ambiguous for ${patchFile}, but required source sentinels are missing.`);
          assertStrongPatchApplied(patchFile);
        }
        console.log(`[apply-openclaw-patches] Already applied (forward check confirms): ${patchFile}`);
        skipped++;
        continue;
      }

      // Genuinely cannot apply — report error.
      console.error(`[apply-openclaw-patches] Patch does not apply cleanly: ${patchFile}`);
      console.error(`[apply-openclaw-patches] This usually means the openclaw version has changed.`);
      console.error(`[apply-openclaw-patches] Regenerate patches or update to match the new source.`);
      if (stderr) console.error(stderr);
      process.exit(1);
    }

    // Apply the patch.
    try {
      execFileSync('git', ['apply', '--ignore-whitespace', patchPath], {
        cwd: openclawSrc,
        stdio: 'pipe',
        env: gitApplyEnv,
      });
      console.log(`[apply-openclaw-patches] Applied: ${patchFile}`);
      applied++;
    } catch (err) {
      console.error(`[apply-openclaw-patches] Failed to apply: ${patchFile}`);
      const stderr = err.stderr ? err.stderr.toString() : '';
      if (stderr) console.error(stderr);
      process.exit(1);
    }
  } finally {
    // Clean up temporary normalized patch file.
    if (needsNormalize && fs.existsSync(patchPath)) {
      try { fs.unlinkSync(patchPath); } catch {}
    }
  }
}

for (const patchFile of patchFiles) {
  assertStrongPatchApplied(patchFile);
}

console.log(`[apply-openclaw-patches] Done. Applied: ${applied}, Skipped (already applied): ${skipped}`);
