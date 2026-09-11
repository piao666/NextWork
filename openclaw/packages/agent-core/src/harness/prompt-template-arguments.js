import { parseStrictNonNegativeInteger } from "@openclaw/normalization-core/number-coercion";
/** Parse an argument string using simple shell-style single and double quotes. */
export function parseCommandArgs(argsString) {
    const args = [];
    let current = "";
    let inQuote = null;
    let hasToken = false;
    for (const char of argsString) {
        if (inQuote) {
            if (char === inQuote) {
                inQuote = null;
            }
            else {
                hasToken = true;
                current += char;
            }
        }
        else if (char === '"' || char === "'") {
            hasToken = true;
            inQuote = char;
        }
        else if (/\s/.test(char)) {
            if (hasToken) {
                args.push(current);
                current = "";
                hasToken = false;
            }
        }
        else {
            hasToken = true;
            current += char;
        }
    }
    if (hasToken) {
        args.push(current);
    }
    return args;
}
/**
 * Substitute prompt template placeholders (`$1`, `$@`, `$ARGUMENTS`, `${@:N}`, `${@:N:L}`) with command arguments.
 *
 * Unsafe integer placeholders resolve to empty text instead of throwing, so malformed templates cannot abort prompt
 * loading or invocation.
 */
export function substituteArgs(content, args) {
    const allArgs = args.join(" ");
    // Single-pass substitution: an argument inserted for one placeholder must never
    // be re-interpreted by a later placeholder pass (e.g. `$1` inserting `$ARGUMENTS`).
    return content.replace(/\$(\d+)|\$\{@:(\d+)(?::(\d+))?\}|\$ARGUMENTS|\$@/g, (_match, num, startStr, lengthStr) => {
        if (num !== undefined) {
            const parsed = parseStrictNonNegativeInteger(num);
            if (parsed === undefined || parsed <= 0) {
                return "";
            }
            return args[parsed - 1] ?? "";
        }
        if (startStr !== undefined) {
            const parsedStart = parseStrictNonNegativeInteger(startStr);
            if (parsedStart === undefined) {
                return "";
            }
            // Keep shell-style `${@:0:...}` compatibility: start 0 includes `$0` in shell, but
            // prompt templates have no command name, so it maps to the first provided argument.
            let start = parsedStart - 1;
            if (start < 0) {
                start = 0;
            }
            if (lengthStr) {
                const length = parseStrictNonNegativeInteger(lengthStr);
                if (length === undefined) {
                    return "";
                }
                return args.slice(start, start + length).join(" ");
            }
            return args.slice(start).join(" ");
        }
        return allArgs;
    });
}
