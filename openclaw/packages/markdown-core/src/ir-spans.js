// Link provenance is renderer metadata, not part of the public Markdown IR shape.
// Every span transform must use copyMarkdownLinkSpan so the private fact survives.
const autoLinkedMarkdownLinks = new WeakSet();
export function createMarkdownLinkSpan(span, options = {}) {
    const created = { ...span };
    if (options.autoLinked) {
        autoLinkedMarkdownLinks.add(created);
    }
    return created;
}
export function copyMarkdownLinkSpan(span, overrides = {}) {
    return createMarkdownLinkSpan({ ...span, ...overrides }, { autoLinked: autoLinkedMarkdownLinks.has(span) });
}
export function isAutoLinkedMarkdownLink(span) {
    return autoLinkedMarkdownLinks.has(span);
}
export function createStyleSpan(params) {
    const span = {
        start: params.start,
        end: params.end,
        style: params.style,
    };
    if (params.language) {
        span.language = params.language;
    }
    return span;
}
export function clampStyleSpans(spans, maxLength) {
    const clamped = [];
    for (const span of spans) {
        const start = Math.max(0, Math.min(span.start, maxLength));
        const end = Math.max(start, Math.min(span.end, maxLength));
        if (end > start) {
            clamped.push(createStyleSpan({ start, end, style: span.style, language: span.language }));
        }
    }
    return clamped;
}
export function clampLinkSpans(spans, maxLength) {
    const clamped = [];
    for (const span of spans) {
        const start = Math.max(0, Math.min(span.start, maxLength));
        const end = Math.max(start, Math.min(span.end, maxLength));
        if (end > start) {
            clamped.push(copyMarkdownLinkSpan(span, { start, end }));
        }
    }
    return clamped;
}
export function clampAnnotationSpans(spans, maxLength) {
    const clamped = [];
    for (const span of spans) {
        const start = Math.max(0, Math.min(span.start, maxLength));
        const end = Math.max(start, Math.min(span.end, maxLength));
        if (end > start) {
            clamped.push({ ...span, start, end });
        }
    }
    return clamped;
}
export function mergeAnnotationSpans(spans) {
    const sorted = [...spans].toSorted((a, b) => a.start - b.start || a.end - b.end);
    const merged = [];
    for (const span of sorted) {
        const previous = merged.at(-1);
        if (previous &&
            previous.end === span.start &&
            previous.type === span.type &&
            previous.kind === span.kind &&
            previous.role === span.role) {
            previous.end = span.end;
            continue;
        }
        merged.push({ ...span });
    }
    return merged;
}
export function mergeStyleSpans(spans) {
    const sorted = [...spans].toSorted((a, b) => {
        if (a.start !== b.start) {
            return a.start - b.start;
        }
        if (a.end !== b.end) {
            return a.end - b.end;
        }
        return a.style.localeCompare(b.style);
    });
    const merged = [];
    for (const span of sorted) {
        const previous = merged.at(-1);
        if (previous &&
            previous.style === span.style &&
            previous.language === span.language &&
            // Blockquotes are containers; merging adjacent blocks leaks styling across paragraphs.
            (span.start < previous.end || (span.start === previous.end && span.style !== "blockquote"))) {
            previous.end = Math.max(previous.end, span.end);
            continue;
        }
        merged.push({ ...span });
    }
    return merged;
}
function resolveSliceBounds(span, start, end) {
    const sliceStart = Math.max(span.start, start);
    const sliceEnd = Math.min(span.end, end);
    return sliceEnd > sliceStart ? { start: sliceStart, end: sliceEnd } : null;
}
export function sliceStyleSpans(spans, start, end) {
    const sliced = [];
    for (const span of spans) {
        const bounds = resolveSliceBounds(span, start, end);
        if (bounds) {
            sliced.push(createStyleSpan({
                start: bounds.start - start,
                end: bounds.end - start,
                style: span.style,
                language: span.language,
            }));
        }
    }
    return mergeStyleSpans(sliced);
}
export function sliceLinkSpans(spans, start, end) {
    const sliced = [];
    for (const span of spans) {
        const bounds = resolveSliceBounds(span, start, end);
        if (bounds) {
            sliced.push(copyMarkdownLinkSpan(span, {
                start: bounds.start - start,
                end: bounds.end - start,
            }));
        }
    }
    return sliced;
}
export function sliceAnnotationSpans(spans, start, end) {
    const sliced = [];
    for (const span of spans) {
        const bounds = resolveSliceBounds(span, start, end);
        if (bounds) {
            sliced.push({
                ...span,
                start: bounds.start - start,
                end: bounds.end - start,
            });
        }
    }
    return mergeAnnotationSpans(sliced);
}
