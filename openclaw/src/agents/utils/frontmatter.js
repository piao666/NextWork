/**
 * YAML frontmatter parsing helpers.
 *
 * Agent docs/tools use this to split optional Markdown frontmatter from the
 * body while preserving normal content when no complete frontmatter fence exists.
 */
import { parse } from "yaml";
import { extractFrontmatterBlock } from "../../../packages/markdown-core/src/frontmatter.js";
const normalizeNewlines = (value) => value.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
/** Parses optional YAML frontmatter from Markdown-like content. */
export const parsePromptFrontmatter = (content) => {
    const normalized = normalizeNewlines(content);
    const extracted = extractFrontmatterBlock(normalized);
    if (!extracted) {
        return { frontmatter: {}, body: normalized };
    }
    const parsed = parse(extracted.block);
    return { frontmatter: (parsed ?? {}), body: extracted.body.trim() };
};
/** Removes YAML frontmatter from content when a complete frontmatter block exists. */
export const stripFrontmatter = (content) => parsePromptFrontmatter(content).body;
