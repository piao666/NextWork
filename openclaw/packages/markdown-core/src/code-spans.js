// Markdown Core module implements code spans behavior.
import { scanFenceSpans } from "./fences.js";
/** Creates the carry-forward state used when scanning inline code across chunks. */
export function createInlineCodeState() {
    return { open: false, ticks: 0 };
}
/** Builds a lookup for fenced and inline code spans while preserving scanner state. */
export function buildCodeSpanIndex(text, inlineState, fenceState) {
    const { spans: fenceSpans, state: nextFenceState } = scanFenceSpans(text, fenceState);
    const startState = inlineState
        ? { open: inlineState.open, ticks: inlineState.ticks }
        : createInlineCodeState();
    const { spans: inlineSpans, state: nextInlineState } = parseInlineCodeSpans(text, fenceSpans, startState);
    return {
        inlineState: nextInlineState,
        fenceState: nextFenceState,
        isInside: (index) => isInsideFenceSpan(index, fenceSpans) || isInsideInlineSpan(index, inlineSpans),
    };
}
function parseInlineCodeSpans(text, fenceSpans, initialState) {
    const spans = [];
    let open = initialState.open;
    let ticks = initialState.ticks;
    let openStart = open ? 0 : -1;
    let i = 0;
    // The scanner emits ordered, disjoint fences and the input cursor only advances.
    // Retire each fence once instead of searching all prior fences at every character.
    let fenceIndex = 0;
    while (i < text.length) {
        const fence = fenceSpans[fenceIndex];
        if (fence && i >= fence.start) {
            i = fence.end;
            fenceIndex += 1;
            continue;
        }
        if (text[i] !== "`") {
            i += 1;
            continue;
        }
        const runStart = i;
        let runLength = 0;
        while (i < text.length && text[i] === "`") {
            runLength += 1;
            i += 1;
        }
        if (!open) {
            open = true;
            ticks = runLength;
            openStart = runStart;
            continue;
        }
        if (runLength === ticks) {
            spans.push([openStart, i]);
            open = false;
            ticks = 0;
            openStart = -1;
        }
    }
    if (open) {
        spans.push([openStart, text.length]);
    }
    return {
        spans,
        state: { open, ticks },
    };
}
function isInsideFenceSpan(index, spans) {
    return spans.some((span) => index >= span.start && index < span.end);
}
function isInsideInlineSpan(index, spans) {
    return spans.some(([start, end]) => index >= start && index < end);
}
