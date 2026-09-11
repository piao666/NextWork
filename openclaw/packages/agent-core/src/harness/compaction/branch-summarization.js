import { consumeAgentCoreStream, resolveAgentCoreCompleteFn, } from "../../runtime-deps.js";
import { convertToLlm } from "../messages.js";
import { projectSessionEntryMessage } from "../session/session.js";
import { BranchSummaryError, err, ok, } from "../types.js";
import { estimateTokens, SUMMARIZATION_SYSTEM_PROMPT } from "./compaction.js";
import { computeFileLists, createFileOps, extractFileOpsFromMessage, extractSummaryText, formatFileOperations, mergeSummaryFileOperations, serializeConversation, } from "./utils.js";
/** Collect entries that should be summarized before navigating to a different session tree entry. */
export function collectEntriesForBranchSummaryFromBranches(oldBranch, targetBranch) {
    const oldPath = new Set(oldBranch.map((entry) => entry.id));
    let commonAncestorId = null;
    for (const targetEntry of targetBranch.toReversed()) {
        if (oldPath.has(targetEntry.id)) {
            commonAncestorId = targetEntry.id;
            break;
        }
    }
    const firstSummarizedIndex = commonAncestorId === null
        ? 0
        : oldBranch.findIndex((entry) => entry.id === commonAncestorId) + 1;
    return { entries: oldBranch.slice(firstSummarizedIndex), commonAncestorId };
}
/** Prepare branch entries for summarization within an optional token budget. */
export function prepareBranchEntries(entries, tokenBudget = 0) {
    const messages = [];
    const fileOps = createFileOps();
    let totalTokens = 0;
    for (const entry of entries) {
        if (entry.type === "branch_summary" && !entry.fromHook && entry.details) {
            mergeSummaryFileOperations(fileOps, entry.details);
        }
    }
    for (const entry of entries.toReversed()) {
        const message = projectSessionEntryMessage(entry);
        if (!message) {
            continue;
        }
        extractFileOpsFromMessage(message, fileOps);
        const tokens = estimateTokens(message);
        if (tokenBudget > 0 && totalTokens + tokens > tokenBudget) {
            // Prefer already-compressed summaries when the budget is almost filled; they
            // preserve older branch context better than dropping the whole prefix.
            if (entry.type === "compaction" || entry.type === "branch_summary") {
                if (totalTokens < tokenBudget * 0.9) {
                    messages.unshift(message);
                    totalTokens += tokens;
                }
            }
            break;
        }
        messages.unshift(message);
        totalTokens += tokens;
    }
    return { messages, fileOps, totalTokens };
}
const BRANCH_SUMMARY_PREAMBLE = `The user explored a different conversation branch before returning here.
Summary of that exploration:

`;
const BRANCH_SUMMARY_PROMPT = `Create a structured summary of this conversation branch for context when returning later.

Use this EXACT format:

## Goal
[What was the user trying to accomplish in this branch?]

## Constraints & Preferences
- [Any constraints, preferences, or requirements mentioned]
- [Or "(none)" if none were mentioned]

## Progress
### Done
- [x] [Completed tasks/changes]

### In Progress
- [ ] [Work that was started but not finished]

### Blocked
- [Issues preventing progress, if any]

## Key Decisions
- **[Decision]**: [Brief rationale]

## Next Steps
1. [What should happen next to continue this work]

Keep each section concise. Preserve exact file paths, function names, and error messages.`;
/** Generate a summary for abandoned branch entries. */
export async function generateBranchSummary(entries, options) {
    const { model, apiKey, headers, signal, customInstructions, replaceInstructions, reserveTokens = 16384, } = options;
    const contextWindow = model.contextWindow || 128000;
    const maxSummaryOutputTokens = Math.min(2048, Math.max(1, Math.floor(contextWindow / 4)), model.maxTokens > 0 ? model.maxTokens : 2048);
    // Preserve usable caller reservations; only an impossible reservation may
    // fall back before its nonpositive budget disables history bounds entirely.
    const usableReserveTokens = reserveTokens < contextWindow ? reserveTokens : Math.floor(contextWindow / 2);
    const effectiveReserveTokens = Math.max(maxSummaryOutputTokens, usableReserveTokens);
    const tokenBudget = Math.max(1, contextWindow - effectiveReserveTokens);
    const { messages, fileOps } = prepareBranchEntries(entries, tokenBudget);
    if (messages.length === 0) {
        return ok({ summary: "No content to summarize", readFiles: [], modifiedFiles: [] });
    }
    const llmMessages = convertToLlm(messages);
    const conversationText = serializeConversation(llmMessages);
    let instructions;
    if (replaceInstructions && customInstructions) {
        instructions = customInstructions;
    }
    else if (customInstructions) {
        instructions = `${BRANCH_SUMMARY_PROMPT}\n\nAdditional focus: ${customInstructions}`;
    }
    else {
        instructions = BRANCH_SUMMARY_PROMPT;
    }
    const promptText = `<conversation>\n${conversationText}\n</conversation>\n\n${instructions}`;
    const summarizationMessages = [
        {
            role: "user",
            content: [{ type: "text", text: promptText }],
            timestamp: Date.now(),
        },
    ];
    const context = { systemPrompt: SUMMARIZATION_SYSTEM_PROMPT, messages: summarizationMessages };
    const streamOptions = { apiKey, headers, signal, maxTokens: maxSummaryOutputTokens };
    const response = options.streamFn
        ? await consumeAgentCoreStream(options.streamFn(model, context, streamOptions))
        : await resolveAgentCoreCompleteFn(options.runtime)(model, context, streamOptions);
    // Usage belongs to the completed provider request even when its summary is invalid.
    options.runtime?.internalUsageSink?.(response.usage);
    if (response.stopReason === "aborted") {
        return err(new BranchSummaryError("aborted", response.errorMessage || "Branch summary aborted"));
    }
    if (response.stopReason === "error") {
        return err(new BranchSummaryError("summarization_failed", `Branch summary failed: ${response.errorMessage || "Unknown error"}`));
    }
    const summaryText = extractSummaryText(response);
    if (summaryText === undefined) {
        return err(new BranchSummaryError("summarization_failed", "Branch summary failed: model returned no summary text"));
    }
    let summary = BRANCH_SUMMARY_PREAMBLE + summaryText;
    const { readFiles, modifiedFiles } = computeFileLists(fileOps);
    summary += formatFileOperations(readFiles, modifiedFiles);
    return ok({
        summary,
        readFiles,
        modifiedFiles,
    });
}
