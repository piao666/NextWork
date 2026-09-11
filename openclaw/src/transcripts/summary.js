// Builds transcript summaries and normalized transcript metadata.
import { normalizeStringEntries } from "@openclaw/normalization-core/string-normalization";
import { sanitizeTerminalText } from "../../packages/terminal-core/src/safe-text.js";
const ACTION_PATTERNS = /\b(todo|action|follow up|follow-up|assign|owner|next step|ship|fix|send|schedule)\b/i;
const DECISION_PATTERNS = /\b(decided|decision|we will|we'll|agreed|approved|go with|ship it)\b/i;
const RISK_PATTERNS = /\b(risk|blocked|blocker|concern|issue|problem|unknown|deadline|privacy|security)\b/i;
function firstSentences(utterances, limit) {
    const text = normalizeStringEntries(utterances.map((utterance) => utterance.text)).join(" ");
    const sentences = text.match(/[^.!?]+[.!?]?/g) ?? [];
    return normalizeStringEntries(sentences.slice(0, limit)).join(" ");
}
function collectMatches(utterances, pattern) {
    return utterances
        .filter((utterance) => pattern.test(utterance.text))
        .map(formatSpeakerLine)
        .filter(Boolean)
        .slice(0, 12);
}
function sanitizeUtterance(utterance) {
    const sanitized = {
        ...utterance,
        text: sanitizeTerminalText(utterance.text),
    };
    if (utterance.speaker) {
        sanitized.speaker = {
            ...utterance.speaker,
            label: sanitizeTerminalText(utterance.speaker.label),
        };
    }
    return sanitized;
}
function formatSpeakerLine(utterance) {
    const text = utterance.text.trim();
    if (!text) {
        return "";
    }
    const speaker = utterance.speaker?.label?.trim();
    return speaker ? `${speaker}: ${text}` : text;
}
function formatTranscript(utterances) {
    return utterances.map(formatSpeakerLine).filter(Boolean);
}
/** Build a deterministic summary from transcript utterances. */
export function summarizeTranscripts(params) {
    const title = sanitizeTerminalText(params.session.title ?? "").trim() || "Transcripts";
    const utterances = params.utterances.map(sanitizeUtterance);
    const overview = firstSentences(utterances, 4) || "No transcript captured yet.";
    return {
        sessionId: params.session.sessionId,
        title,
        generatedAt: new Date().toISOString(),
        overview,
        transcript: formatTranscript(utterances),
        decisions: collectMatches(utterances, DECISION_PATTERNS),
        actionItems: collectMatches(utterances, ACTION_PATTERNS),
        risks: collectMatches(utterances, RISK_PATTERNS),
        utteranceCount: params.utterances.length,
    };
}
function renderList(items) {
    return items.length > 0 ? items.map((item) => `- ${item}`).join("\n") : "- None captured";
}
/** Render a transcript summary as markdown for local artifacts. */
export function renderTranscriptsMarkdown(summary) {
    return [
        `# ${summary.title}`,
        "",
        `Generated: ${summary.generatedAt}`,
        `Session: ${sanitizeTerminalText(summary.sessionId)}`,
        "",
        "## Overview",
        summary.overview,
        "",
        "## Transcript",
        renderList(summary.transcript),
        "",
        "## Decisions",
        renderList(summary.decisions),
        "",
        "## Action Items",
        renderList(summary.actionItems),
        "",
        "## Risks",
        renderList(summary.risks),
        "",
        `Transcript utterances: ${summary.utteranceCount}`,
    ].join("\n");
}
