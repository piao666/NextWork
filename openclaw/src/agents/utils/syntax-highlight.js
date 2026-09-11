/**
 * Syntax highlighting renderer for terminal-friendly formatted output.
 *
 * Highlight.js emits HTML spans; this module walks that small HTML subset and
 * maps active scopes to caller-provided text formatters.
 */
import { createRequire } from "node:module";
import { decodeHtmlEntities } from "../../shared/html-entities.js";
import { getWorkerDeployHighlightJs } from "../../worker/worker-deploy-runtime-registry.js";
let highlightJsRuntime;
function isHighlightJs(value) {
    return (typeof value === "object" &&
        value !== null &&
        "getLanguage" in value &&
        typeof value.getLanguage === "function" &&
        "highlight" in value &&
        typeof value.highlight === "function" &&
        "highlightAuto" in value &&
        typeof value.highlightAuto === "function");
}
function setHighlightJsRuntime(runtime) {
    if (!isHighlightJs(runtime)) {
        throw new TypeError("highlight.js did not expose the expected Node API");
    }
    highlightJsRuntime = runtime;
    return runtime;
}
function loadHighlightJsRuntime() {
    if (highlightJsRuntime) {
        return highlightJsRuntime;
    }
    const injected = getWorkerDeployHighlightJs();
    if (injected !== undefined) {
        return setHighlightJsRuntime(injected);
    }
    if (typeof WORKER_DEPLOY_BUILD === "boolean" && WORKER_DEPLOY_BUILD) {
        throw new Error("worker highlight.js runtime was not registered before use");
    }
    // highlight.js ships `/// <reference lib="dom" />` in its d.ts, which would
    // silently re-inject DOM globals into the DOM-free core program. Load it
    // untyped and validate the narrow API we use instead of importing its types.
    return setHighlightJsRuntime(createRequire(import.meta.url)("highlight.js"));
}
const SPAN_CLOSE = "</span>";
const HIGHLIGHT_CLASS_PREFIX = "hljs-";
function getScopeFromSpanTag(tag) {
    const match = /\sclass\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(tag);
    const classValue = match?.[1] ?? match?.[2];
    if (!classValue) {
        return undefined;
    }
    for (const className of classValue.split(/\s+/)) {
        if (className.startsWith(HIGHLIGHT_CLASS_PREFIX)) {
            return className.slice(HIGHLIGHT_CLASS_PREFIX.length);
        }
    }
    return undefined;
}
function getScopeFormatter(scope, theme) {
    const exact = theme[scope];
    if (exact) {
        return exact;
    }
    const dotIndex = scope.indexOf(".");
    if (dotIndex !== -1) {
        const prefixFormatter = theme[scope.slice(0, dotIndex)];
        if (prefixFormatter) {
            return prefixFormatter;
        }
    }
    const dashIndex = scope.indexOf("-");
    if (dashIndex !== -1) {
        const prefixFormatter = theme[scope.slice(0, dashIndex)];
        if (prefixFormatter) {
            return prefixFormatter;
        }
    }
    return undefined;
}
function getActiveFormatter(scopes, theme) {
    for (let i = scopes.length - 1; i >= 0; i--) {
        const scope = scopes[i];
        if (!scope) {
            continue;
        }
        const formatter = getScopeFormatter(scope, theme);
        if (formatter) {
            return formatter;
        }
    }
    return theme.default;
}
function isSpanOpenTagStart(html, index) {
    if (!html.startsWith("<span", index)) {
        return false;
    }
    const nextChar = html[index + "<span".length];
    return (nextChar === ">" ||
        nextChar === " " ||
        nextChar === "\t" ||
        nextChar === "\n" ||
        nextChar === "\r");
}
/** Renders highlight.js span HTML into themed plain text. */
function renderHighlightedHtml(html, theme = {}) {
    let output = "";
    let textBuffer = "";
    const scopes = [];
    const flushText = () => {
        if (!textBuffer) {
            return;
        }
        const decodedText = decodeHtmlEntities(textBuffer);
        const formatter = getActiveFormatter(scopes, theme);
        output += formatter ? formatter(decodedText) : decodedText;
        textBuffer = "";
    };
    let index = 0;
    while (index < html.length) {
        if (isSpanOpenTagStart(html, index)) {
            const tagEndIndex = html.indexOf(">", index + 5);
            if (tagEndIndex !== -1) {
                // Scope stack mirrors nested highlight.js spans so inner scopes override outer ones.
                flushText();
                const tag = html.slice(index, tagEndIndex + 1);
                const scope = getScopeFromSpanTag(tag);
                scopes.push(scope);
                index = tagEndIndex + 1;
                continue;
            }
        }
        if (html.startsWith(SPAN_CLOSE, index)) {
            flushText();
            if (scopes.length > 0) {
                scopes.pop();
            }
            index += SPAN_CLOSE.length;
            continue;
        }
        textBuffer += html[index];
        index++;
    }
    flushText();
    return output;
}
/** Highlights code using an explicit language or highlight.js auto-detection. */
export function highlight(code, options = {}) {
    const hljs = loadHighlightJsRuntime();
    const html = options.language
        ? hljs.highlight(code, {
            language: options.language,
            ignoreIllegals: options.ignoreIllegals,
        }).value
        : hljs.highlightAuto(code, options.languageSubset).value;
    return renderHighlightedHtml(html, options.theme);
}
/** Returns whether highlight.js has a registered language by this name. */
export function supportsLanguage(name) {
    return loadHighlightJsRuntime().getLanguage(name) !== undefined;
}
