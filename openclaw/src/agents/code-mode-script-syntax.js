import { parse } from "acorn";
/** Mirrors the worker's async-arrow body grammar so valid top-level await/return stay legal. */
export function buildCodeModeScriptParseSource(code) {
    const prefix = "(async () => {\n";
    return { source: `${prefix}${code}\n})`, codeOffset: prefix.length };
}
export function parseCodeModeScriptSyntax(code) {
    const { source } = buildCodeModeScriptParseSource(code);
    try {
        return {
            ok: true,
            program: parse(source, { ecmaVersion: "latest" }),
        };
    }
    catch (error) {
        const syntaxError = error;
        return {
            ok: false,
            message: syntaxError.message.replace(/ \(\d+:\d+\)$/u, ""),
            line: syntaxError.loc.line - 1,
            column: syntaxError.loc.column,
        };
    }
}
