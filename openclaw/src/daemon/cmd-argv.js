/** Windows cmd argument quoting and parser mirror used by service tests. */
import { splitArgsPreservingQuotes } from "./arg-split.js";
import { assertNoCmdLineBreak } from "./cmd-set.js";
export function quoteCmdScriptArg(value, options = {}) {
    assertNoCmdLineBreak(value, "Command argument");
    if (!value) {
        return '""';
    }
    const quoted = value.replace(/"/g, '\\"').replace(/%/g, "%%");
    const escaped = options.delayedExpansion === false ? quoted : quoted.replace(/!/g, "^!");
    if (!/[ \t"&|<>^()%!]/g.test(value)) {
        return escaped;
    }
    return `"${escaped}"`;
}
function unescapeCmdScriptArg(value) {
    return value.replace(/\^!/g, "!").replace(/%%/g, "%");
}
export function parseCmdScriptCommandLine(value) {
    // Script renderer escapes quotes (`\"`) and cmd expansions (`%%`, `^!`).
    // Keep all other backslashes literal so Windows drive/UNC paths survive.
    return splitArgsPreservingQuotes(value, { escapeMode: "backslash-quote-only" }).map(unescapeCmdScriptArg);
}
