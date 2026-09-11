// Code region helpers expose Markdown Core spans to sanitizer consumers.
import { findMarkdownCodeSpans } from "../../../packages/markdown-core/src/reasoning-tags.js";
/** Finds CommonMark block-aware fenced, indented, and inline code regions. */
export function findCodeRegions(text) {
    return findMarkdownCodeSpans(text).map(([start, end]) => ({ start, end }));
}
/** Returns true when a character offset falls inside one of the discovered code regions. */
export function isInsideCode(pos, regions) {
    return regions.some((region) => pos >= region.start && pos < region.end);
}
