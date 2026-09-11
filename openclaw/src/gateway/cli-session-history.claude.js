// Claude CLI session history importer.
// Converts Claude project JSONL into OpenClaw transcript-compatible messages.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { asFiniteNumber, parseDateStringTimestampMs, } from "@openclaw/normalization-core/number-coercion";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { readCliImageTurnContext, stripCliImageTurnContext, } from "../agents/cli-image-turn-correlation.js";
import { hashCliReseedPrompt, parseCliReseedPrompt } from "../agents/cli-runner/reseed-envelope.js";
import { redactTranscriptMessage } from "../agents/transcript-redact.js";
import { isToolCallBlock, isToolResultBlock, resolveToolUseId, } from "../chat/tool-content.js";
import { getCliSessionBinding, normalizeCliSessionReseedReceipt, } from "../config/sessions/cli-session-binding.js";
import { attachOpenClawTranscriptMeta } from "./session-transcript-readers.js";
export const CLAUDE_CLI_PROVIDER = "claude-cli";
const CLAUDE_PROJECTS_RELATIVE_DIR = path.join(".claude", "projects");
export function decodeClaudeCliProjectEntry(line) {
    return JSON.parse(line);
}
export function redactClaudeCliHistoryMessage(message) {
    return redactTranscriptMessage(message);
}
function resolveHistoryHomeDir(homeDir) {
    return normalizeOptionalString(homeDir) || process.env.HOME || os.homedir();
}
function resolveClaudeProjectsDir(homeDir) {
    return path.join(resolveHistoryHomeDir(homeDir), CLAUDE_PROJECTS_RELATIVE_DIR);
}
function normalizeClaudeCliSessionId(value) {
    const sessionId = value.trim();
    return !sessionId ||
        sessionId === "." ||
        sessionId === ".." ||
        path.isAbsolute(sessionId) ||
        sessionId.includes("/") ||
        sessionId.includes("\\")
        ? undefined
        : sessionId;
}
function resolveClaudeSessionCandidate(projectDir, sessionId) {
    const candidate = path.resolve(projectDir, `${sessionId}.jsonl`);
    return candidate.startsWith(`${path.resolve(projectDir)}${path.sep}`) ? candidate : undefined;
}
export function createClaudeReseedImportState(params) {
    const localSessionId = normalizeOptionalString(params.localSessionId);
    const normalizedReceipt = normalizeCliSessionReseedReceipt(params.reseedReceipt);
    return {
        receipt: normalizedReceipt && normalizedReceipt.localSessionId === localSessionId
            ? normalizedReceipt
            : undefined,
        inspectedFirstUser: false,
    };
}
export function resolveClaudeCliBindingSessionId(entry) {
    return getCliSessionBinding(entry, CLAUDE_CLI_PROVIDER)?.sessionId;
}
export function resolveClaudeCliTimestampMs(value) {
    return parseDateStringTimestampMs(value);
}
function resolveClaudeCliUsage(raw) {
    if (!raw || typeof raw !== "object") {
        return undefined;
    }
    const input = asFiniteNumber(raw.input_tokens);
    const output = asFiniteNumber(raw.output_tokens);
    const cacheRead = asFiniteNumber(raw.cache_read_input_tokens);
    const cacheWrite = asFiniteNumber(raw.cache_creation_input_tokens);
    if (input === undefined &&
        output === undefined &&
        cacheRead === undefined &&
        cacheWrite === undefined) {
        return undefined;
    }
    return {
        ...(input !== undefined ? { input } : {}),
        ...(output !== undefined ? { output } : {}),
        ...(cacheRead !== undefined ? { cacheRead } : {}),
        ...(cacheWrite !== undefined ? { cacheWrite } : {}),
    };
}
function cloneJsonValue(value) {
    return structuredClone(value);
}
function removeContentBlock(content, blockIndex) {
    const nextContent = cloneJsonValue(content);
    nextContent.splice(blockIndex, 1);
    return nextContent.length > 0 ? nextContent : null;
}
function normalizeClaudeCliContent(content, toolNameRegistry) {
    if (!Array.isArray(content)) {
        return cloneJsonValue(content);
    }
    const normalized = [];
    for (const item of content) {
        if (!item || typeof item !== "object") {
            normalized.push(cloneJsonValue(item));
            continue;
        }
        const block = cloneJsonValue(item);
        const type = typeof block.type === "string" ? block.type : "";
        if (type === "tool_use") {
            // Claude stores tool calls as `tool_use` with `input`; OpenClaw history
            // expects `toolcall` plus `arguments` so replay remains provider-neutral.
            const id = normalizeOptionalString(block.id) ?? "";
            const name = normalizeOptionalString(block.name) ?? "";
            if (id && name) {
                toolNameRegistry.set(id, name);
            }
            if (block.input !== undefined && block.arguments === undefined) {
                block.arguments = cloneJsonValue(block.input);
            }
            block.type = "toolcall";
            delete block.input;
            normalized.push(block);
            continue;
        }
        if (type === "tool_result") {
            const toolUseId = resolveToolUseId(block);
            if (!block.name && toolUseId) {
                const toolName = toolNameRegistry.get(toolUseId);
                if (toolName) {
                    block.name = toolName;
                }
            }
            normalized.push(block);
            continue;
        }
        normalized.push(block);
    }
    return normalized;
}
function getMessageBlocks(message) {
    if (!message || typeof message !== "object") {
        return null;
    }
    const content = message.content;
    return Array.isArray(content) ? content : null;
}
function isAssistantToolCallMessage(message) {
    if (!message || typeof message !== "object") {
        return false;
    }
    const role = message.role;
    if (role !== "assistant") {
        return false;
    }
    const blocks = getMessageBlocks(message);
    return Boolean(blocks && blocks.length > 0 && blocks.every(isToolCallBlock));
}
function isUserToolResultMessage(message) {
    if (!message || typeof message !== "object") {
        return false;
    }
    const role = message.role;
    if (role !== "user") {
        return false;
    }
    const blocks = getMessageBlocks(message);
    return Boolean(blocks && blocks.length > 0 && blocks.every(isToolResultBlock));
}
function coalesceClaudeCliToolMessages(messages) {
    const coalesced = [];
    for (const message of messages) {
        appendCoalescedClaudeCliToolMessage(coalesced, message);
    }
    return coalesced;
}
export function appendCoalescedClaudeCliToolMessage(messages, message) {
    const prior = messages.at(-1);
    if (prior && isAssistantToolCallMessage(prior) && isUserToolResultMessage(message)) {
        const callBlocks = getMessageBlocks(prior) ?? [];
        const resultBlocks = getMessageBlocks(message) ?? [];
        const callIds = new Set(callBlocks.map(resolveToolUseId).filter((id) => Boolean(id)));
        const allResultsMatch = resultBlocks.length > 0 &&
            resultBlocks.every((block) => {
                const toolUseId = resolveToolUseId(block);
                return Boolean(toolUseId && callIds.has(toolUseId));
            });
        if (allResultsMatch) {
            messages[messages.length - 1] = {
                ...prior,
                content: [...callBlocks.map(cloneJsonValue), ...resultBlocks.map(cloneJsonValue)],
            };
            return;
        }
    }
    messages.push(message);
}
// Claude keeps compact summaries and transcript-only rows as visible harness
// context. isMeta rows are private injections and never reach this projection.
function isClaudeCliVisibleHarnessContext(entry) {
    return entry.isCompactSummary === true || entry.isVisibleInTranscriptOnly === true;
}
export function resolveClaudeCliPromptTextCandidates(entry, content) {
    if (entry.isMeta === true || isClaudeCliVisibleHarnessContext(entry)) {
        return [];
    }
    if (typeof content === "string") {
        return [{ text: content }];
    }
    if (content.some((item) => item !== null && typeof item === "object" && "type" in item && item.type === "tool_result")) {
        return [];
    }
    return content.flatMap((item, blockIndex) => item !== null &&
        typeof item === "object" &&
        "type" in item &&
        item.type === "text" &&
        "text" in item &&
        typeof item.text === "string"
        ? [{ text: item.text, blockIndex }]
        : []);
}
export function parseClaudeCliHistoryEntry(entry, cliSessionId, sourceLineNumber, toolNameRegistry, options) {
    if (entry.isSidechain === true ||
        entry.isMeta === true ||
        !entry.message ||
        typeof entry.message !== "object") {
        return null;
    }
    const type = typeof entry.type === "string" ? entry.type : undefined;
    const role = typeof entry.message.role === "string" ? entry.message.role : undefined;
    if ((type !== "user" && type !== "assistant") || role !== type) {
        return null;
    }
    const timestamp = resolveClaudeCliTimestampMs(entry.timestamp);
    const externalId = normalizeOptionalString(entry.uuid);
    const baseMeta = {
        id: externalId ?? `${CLAUDE_CLI_PROVIDER}:${cliSessionId}:line:${sourceLineNumber}`,
        importedFrom: CLAUDE_CLI_PROVIDER,
        cliSessionId,
        ...(externalId ? { externalId } : {}),
    };
    let content = typeof entry.message.content === "string" || Array.isArray(entry.message.content)
        ? normalizeClaudeCliContent(entry.message.content, toolNameRegistry)
        : undefined;
    if (content === undefined) {
        return null;
    }
    if (type === "user") {
        const reseedState = options.reseedState;
        const promptTextCandidates = resolveClaudeCliPromptTextCandidates(entry, content);
        if (options.reseedMode === "recover" &&
            reseedState &&
            !reseedState.inspectedFirstUser &&
            promptTextCandidates.length > 0) {
            reseedState.inspectedFirstUser = true;
            if (reseedState.receipt) {
                // The binding is trusted state for this native session. Do not scan
                // later rows or a repeated user message could be suppressed.
                const candidate = promptTextCandidates.length === 1 ? promptTextCandidates[0] : undefined;
                if (candidate && hashCliReseedPrompt(candidate.text) === reseedState.receipt.promptHash) {
                    if (candidate.blockIndex === undefined || !Array.isArray(content)) {
                        return null;
                    }
                    // The receipt proves only the matching text block is synthetic.
                    // Preserve sibling images or other native content that has no local duplicate proof.
                    const nextContent = removeContentBlock(content, candidate.blockIndex);
                    if (!nextContent) {
                        return null;
                    }
                    content = nextContent;
                }
            }
            else {
                for (const candidate of promptTextCandidates) {
                    const reseedPrompt = parseCliReseedPrompt(candidate.text);
                    if (reseedPrompt.kind === "legacy") {
                        if (candidate.blockIndex === undefined) {
                            if (!reseedPrompt.userMessage) {
                                return null;
                            }
                            content = reseedPrompt.userMessage;
                        }
                        else if (Array.isArray(content)) {
                            if (!reseedPrompt.userMessage) {
                                const contentWithoutReseed = removeContentBlock(content, candidate.blockIndex);
                                if (!contentWithoutReseed) {
                                    return null;
                                }
                                content = contentWithoutReseed;
                                break;
                            }
                            const nextContent = cloneJsonValue(content);
                            const block = nextContent[candidate.blockIndex];
                            if (block && typeof block === "object") {
                                block.text = reseedPrompt.userMessage;
                            }
                            content = nextContent;
                        }
                        break;
                    }
                }
            }
        }
        const cliImageTurnKey = typeof content === "string" ? readCliImageTurnContext(content) : undefined;
        if (cliImageTurnKey && typeof content === "string") {
            content = stripCliImageTurnContext(content, cliImageTurnKey);
        }
        // Record provenance here, where the native flags are known, so downstream
        // display never has to infer operator authorship from message text.
        const harnessInjected = isClaudeCliVisibleHarnessContext(entry);
        return attachOpenClawTranscriptMeta({
            role: "user",
            content,
            ...(harnessInjected
                ? { provenance: { kind: "internal_system", sourceTool: "cli_harness_context" } }
                : {}),
            ...(timestamp !== undefined ? { timestamp } : {}),
        }, { ...baseMeta, ...(cliImageTurnKey ? { cliImageTurnKey } : {}) });
    }
    return attachOpenClawTranscriptMeta({
        role: "assistant",
        content,
        api: "anthropic-messages",
        provider: CLAUDE_CLI_PROVIDER,
        ...(normalizeOptionalString(entry.message.model) ? { model: entry.message.model } : {}),
        ...(normalizeOptionalString(entry.message.stop_reason)
            ? { stopReason: entry.message.stop_reason }
            : {}),
        ...(resolveClaudeCliUsage(entry.message.usage)
            ? { usage: resolveClaudeCliUsage(entry.message.usage) }
            : {}),
        ...(timestamp !== undefined ? { timestamp } : {}),
    }, baseMeta);
}
export function resolveClaudeCliSessionFilePath(params) {
    const sessionId = normalizeClaudeCliSessionId(params.cliSessionId);
    if (!sessionId) {
        return undefined;
    }
    const projectsDir = resolveClaudeProjectsDir(params.homeDir);
    let projectEntries;
    try {
        projectEntries = fs.readdirSync(projectsDir, { withFileTypes: true });
    }
    catch {
        return undefined;
    }
    for (const entry of projectEntries) {
        if (!entry.isDirectory()) {
            continue;
        }
        const projectDir = path.join(projectsDir, entry.name);
        const candidate = resolveClaudeSessionCandidate(projectDir, sessionId);
        if (candidate && fs.existsSync(candidate)) {
            return candidate;
        }
    }
    return undefined;
}
/** Reads visible messages for a bound Claude CLI session. */
export function readClaudeCliSessionMessages(params) {
    const filePath = resolveClaudeCliSessionFilePath(params);
    if (!filePath) {
        return [];
    }
    let content;
    try {
        content = fs.readFileSync(filePath, "utf-8");
    }
    catch {
        return [];
    }
    const messages = [];
    const toolNameRegistry = new Map();
    const reseedState = createClaudeReseedImportState(params);
    const lines = content.split(/\r?\n/);
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
        const line = lines[lineIndex] ?? "";
        if (!line.trim()) {
            continue;
        }
        try {
            const parsed = decodeClaudeCliProjectEntry(line);
            const message = parseClaudeCliHistoryEntry(parsed, params.cliSessionId, lineIndex + 1, toolNameRegistry, {
                reseedMode: "recover",
                reseedState,
            });
            if (message) {
                messages.push(message);
            }
        }
        catch {
            // Ignore malformed external history entries.
        }
    }
    const visibleMessages = coalesceClaudeCliToolMessages(messages);
    // Match local transcript persistence before dedupe so imported secrets cannot
    // bypass exact-text matching or reach chat history through the external copy.
    return visibleMessages.map(redactClaudeCliHistoryMessage);
}
function isCompactBoundary(entry) {
    if (entry.type !== "system") {
        return false;
    }
    const subtype = entry.subtype;
    return typeof subtype === "string" && subtype === "compact_boundary";
}
function extractCompactBoundaryFallbackText(entry) {
    const content = entry.content;
    return typeof content === "string" && content.trim() ? content.trim() : undefined;
}
function extractSummaryText(entry) {
    if (entry.type !== "summary") {
        return undefined;
    }
    const summary = entry.summary;
    return typeof summary === "string" && summary.trim() ? summary.trim() : undefined;
}
export function readClaudeCliFallbackSeed(params) {
    const filePath = resolveClaudeCliSessionFilePath(params);
    if (!filePath) {
        return undefined;
    }
    let content;
    try {
        content = fs.readFileSync(filePath, "utf-8");
    }
    catch {
        return undefined;
    }
    let pendingSummary;
    let lastSummary;
    let lastBoundaryFallback;
    let windowedTurns = [];
    const toolNameRegistry = new Map();
    const lines = content.split(/\r?\n/);
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
        const line = lines[lineIndex] ?? "";
        if (!line.trim()) {
            continue;
        }
        let parsed;
        try {
            parsed = decodeClaudeCliProjectEntry(line);
        }
        catch {
            continue;
        }
        const explicitSummary = extractSummaryText(parsed);
        if (explicitSummary) {
            pendingSummary = explicitSummary;
            continue;
        }
        if (isCompactBoundary(parsed)) {
            // Compact boundaries split Claude history into context windows. Keep the
            // latest summary plus only post-boundary turns for fallback seeding.
            lastSummary = pendingSummary;
            pendingSummary = undefined;
            lastBoundaryFallback = extractCompactBoundaryFallbackText(parsed) ?? lastBoundaryFallback;
            windowedTurns = [];
            toolNameRegistry.clear();
            continue;
        }
        const message = parseClaudeCliHistoryEntry(parsed, params.cliSessionId, lineIndex + 1, toolNameRegistry, {
            reseedMode: "preserve",
        });
        if (message) {
            windowedTurns.push(message);
        }
    }
    const recentTurns = coalesceClaudeCliToolMessages(windowedTurns);
    const resolvedSummaryText = lastSummary ?? pendingSummary ?? lastBoundaryFallback;
    if (!resolvedSummaryText && recentTurns.length === 0) {
        return undefined;
    }
    return {
        ...(resolvedSummaryText ? { summaryText: resolvedSummaryText } : {}),
        recentTurns,
    };
}
