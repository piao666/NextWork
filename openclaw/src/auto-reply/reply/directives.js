// Defines reply directive parsing constants and text-matching helpers.
import { escapeRegExp } from "../../utils.js";
import { normalizeFastMode, normalizeElevatedLevel, normalizeReasoningLevel, normalizeTraceLevel, normalizeThinkLevel, normalizeVerboseLevel, } from "../thinking.js";
import { removeDirectiveSpan, skipDirectiveArgPrefix } from "./directive-parsing.js";
const compileDirectivePattern = (names) => {
    const namePattern = names.map(escapeRegExp).join("|");
    return new RegExp(`(?<!\\S)\\/(?:${namePattern})(?=$|\\s|:)`, "i");
};
const matchLevelDirective = (body, pattern, normalize, options) => {
    const match = body.match(pattern);
    if (!match || match.index === undefined) {
        return null;
    }
    const start = match.index;
    const directiveEnd = match.index + match[0].length;
    const prefixEnd = directiveEnd + skipDirectiveArgPrefix(body.slice(directiveEnd));
    let i = prefixEnd;
    while (i < body.length && /\s/.test(body.charAt(i))) {
        i += 1;
    }
    const argStart = i;
    while (i < body.length &&
        (options?.strict ? !/\s/.test(body.charAt(i)) : /[A-Za-z-]/.test(body.charAt(i)))) {
        i += 1;
    }
    const candidate = i > argStart ? body.slice(argStart, i) : undefined;
    if (candidate !== undefined &&
        (options?.strict || normalize(candidate) !== undefined || body.slice(i).trim().length === 0)) {
        return { start, end: i, rawLevel: candidate };
    }
    return { start, end: prefixEnd };
};
const extractLevelDirective = (body, pattern, normalize, options) => {
    const match = matchLevelDirective(body, pattern, normalize, options);
    if (!match) {
        return { cleaned: body, hasDirective: false };
    }
    const rawLevel = match.rawLevel;
    const level = normalize(rawLevel);
    const cleaned = removeDirectiveSpan(body, match.start, match.end);
    return {
        cleaned,
        level,
        rawLevel,
        hasDirective: true,
    };
};
function createLevelDirectiveExtractor(names, field, normalize) {
    const pattern = compileDirectivePattern(names);
    return (body, options) => {
        if (!body) {
            return { cleaned: "", hasDirective: false };
        }
        const { cleaned, level, rawLevel, hasDirective } = extractLevelDirective(body, pattern, normalize, options);
        return { cleaned, [field]: level, rawLevel, hasDirective };
    };
}
export const extractThinkDirective = createLevelDirectiveExtractor(["thinking", "think", "t"], "thinkLevel", normalizeThinkLevel);
export const extractVerboseDirective = createLevelDirectiveExtractor(["verbose", "v"], "verboseLevel", normalizeVerboseLevel);
export const extractTraceDirective = createLevelDirectiveExtractor(["trace"], "traceLevel", normalizeTraceLevel);
export const extractFastDirective = createLevelDirectiveExtractor(["fast"], "fastMode", normalizeFastMode);
export const extractElevatedDirective = createLevelDirectiveExtractor(["elevated", "elev"], "elevatedLevel", normalizeElevatedLevel);
export const extractReasoningDirective = createLevelDirectiveExtractor(["reasoning", "reason"], "reasoningLevel", normalizeReasoningLevel);
export { extractExecDirective } from "./exec/directive.js";
export { extractStatusDirective } from "./reply-inline.js";
