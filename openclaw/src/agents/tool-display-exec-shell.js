/**
 * Lightweight shell parsing helpers for exec display summaries.
 *
 * Handles common quoting, wrapper, and preamble shapes for UI labels without validating shell syntax.
 */
import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";
/** Removes matching outer single or double quotes from a display token. */
export function stripOuterQuotes(value) {
    if (!value) {
        return value;
    }
    const trimmed = value.trim();
    if (trimmed.length >= 2 &&
        ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
            (trimmed.startsWith("'") && trimmed.endsWith("'")))) {
        return trimmed.slice(1, -1).trim();
    }
    return trimmed;
}
/** Splits a command string into shell-ish words while respecting simple quotes and escapes. */
export function splitShellWords(input, maxWords = 48) {
    if (!input) {
        return [];
    }
    const words = [];
    let current = "";
    let quote;
    let escaped = false;
    for (const char of input) {
        if (escaped) {
            current += char;
            escaped = false;
            continue;
        }
        if (char === "\\") {
            escaped = true;
            continue;
        }
        if (quote) {
            if (char === quote) {
                quote = undefined;
            }
            else {
                current += char;
            }
            continue;
        }
        if (char === '"' || char === "'") {
            quote = char;
            continue;
        }
        if (/\s/.test(char)) {
            if (!current) {
                continue;
            }
            words.push(current);
            if (words.length >= maxWords) {
                return words;
            }
            current = "";
            continue;
        }
        current += char;
    }
    if (current) {
        words.push(current);
    }
    return words;
}
/** Returns a normalized basename for a command token. */
export function binaryName(token) {
    if (!token) {
        return undefined;
    }
    const cleaned = stripOuterQuotes(token) ?? token;
    const segment = cleaned.split(/[/]/).at(-1) ?? cleaned;
    return normalizeLowercaseStringOrEmpty(segment);
}
/** Reads the value for any matching short or long option name. */
export function optionValue(words, names) {
    const lookup = new Set(names);
    for (let i = 0; i < words.length; i += 1) {
        const token = words[i];
        if (!token) {
            continue;
        }
        if (lookup.has(token)) {
            const value = words[i + 1];
            if (value && !value.startsWith("-")) {
                return value;
            }
            continue;
        }
        for (const name of names) {
            if (name.startsWith("--") && token.startsWith(`${name}=`)) {
                return token.slice(name.length + 1);
            }
        }
    }
    return undefined;
}
/** Returns positional args after skipping options and configured option values. */
export function positionalArgs(words, from = 1, optionsWithValue = []) {
    const args = [];
    const takesValue = new Set(optionsWithValue);
    for (let i = from; i < words.length; i += 1) {
        const token = words[i];
        if (!token) {
            continue;
        }
        if (token === "--") {
            for (let j = i + 1; j < words.length; j += 1) {
                const candidate = words[j];
                if (candidate) {
                    args.push(candidate);
                }
            }
            break;
        }
        if (token.startsWith("--")) {
            if (token.includes("=")) {
                continue;
            }
            if (takesValue.has(token)) {
                i += 1;
            }
            continue;
        }
        if (token.startsWith("-")) {
            if (takesValue.has(token)) {
                i += 1;
            }
            continue;
        }
        args.push(token);
    }
    return args;
}
/** Returns the first positional arg after skipping options and configured option values. */
export function firstPositional(words, from = 1, optionsWithValue = []) {
    return positionalArgs(words, from, optionsWithValue)[0];
}
/** Removes leading `env` wrappers and VAR=value assignments from parsed words. */
export function trimLeadingEnv(words) {
    if (words.length === 0) {
        return words;
    }
    let index = 0;
    if (binaryName(words[0]) === "env") {
        index = 1;
        while (index < words.length) {
            const token = words[index];
            if (!token) {
                break;
            }
            if (token.startsWith("-")) {
                index += 1;
                continue;
            }
            if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) {
                index += 1;
                continue;
            }
            break;
        }
        return words.slice(index);
    }
    while (index < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words.at(index) ?? "")) {
        index += 1;
    }
    return words.slice(index);
}
/** Unwraps common `sh -c`/`bash -lc` command wrappers for display parsing. */
export function unwrapShellWrapper(command) {
    const words = splitShellWords(command, 10);
    if (words.length < 3) {
        return command;
    }
    const bin = binaryName(words[0]);
    if (!(bin === "bash" || bin === "sh" || bin === "zsh" || bin === "fish")) {
        return command;
    }
    const flagIndex = words.findIndex((token, index) => index > 0 && (token === "-c" || token === "-lc" || token === "-ic"));
    if (flagIndex === -1) {
        return command;
    }
    const inner = words
        .slice(flagIndex + 1)
        .join(" ")
        .trim();
    return inner ? (stripOuterQuotes(inner) ?? command) : command;
}
function parseHeredocMarker(command, operatorIndex) {
    if (command[operatorIndex] !== "<" ||
        command[operatorIndex - 1] === "<" ||
        command[operatorIndex + 1] !== "<" ||
        command[operatorIndex + 2] === "<") {
        return undefined;
    }
    const stripLeadingTabs = command[operatorIndex + 2] === "-";
    let index = operatorIndex + (stripLeadingTabs ? 3 : 2);
    while (/[ \t]/u.test(command[index] ?? "")) {
        index += 1;
    }
    let value = "";
    let quote;
    for (; index < command.length; index += 1) {
        const char = command[index] ?? "";
        if (quote) {
            if (char === quote) {
                quote = undefined;
                continue;
            }
            if (quote === '"' && char === "\\" && index + 1 < command.length) {
                index += 1;
                value += command[index] ?? "";
                continue;
            }
            value += char;
            continue;
        }
        if (/[\r\n;&|<>]/u.test(char) || /[ \t]/u.test(char)) {
            break;
        }
        if (char === "'" || char === '"') {
            quote = char;
            continue;
        }
        if (char === "\\" && index + 1 < command.length) {
            index += 1;
            value += command[index] ?? "";
            continue;
        }
        value += char;
    }
    return value ? { value, stripLeadingTabs, operatorIndex } : undefined;
}
function findHeredocBodyEnd(command, marker, bodyStart) {
    let lineStart = bodyStart;
    while (lineStart <= command.length) {
        const lineEnd = command.indexOf("\n", lineStart);
        const end = lineEnd === -1 ? command.length : lineEnd;
        const rawLine = command.slice(lineStart, end).replace(/\r$/u, "");
        const candidate = marker.stripLeadingTabs ? rawLine.replace(/^\t+/u, "") : rawLine;
        if (candidate === marker.value) {
            return end;
        }
        if (lineEnd === -1) {
            return undefined;
        }
        lineStart = lineEnd + 1;
    }
    return undefined;
}
function findArithmeticSecondParen(command, firstParenIndex) {
    let index = firstParenIndex + 1;
    // Bash removes unquoted backslash-newline pairs before recognizing the `((` token.
    while (command[index] === "\\" && command[index + 1] === "\n") {
        index += 2;
    }
    return command[index] === "(" ? index : undefined;
}
export function scanTopLevelChars(command, visit, visitHeredocBody) {
    let quote;
    let escaped = false;
    let atWordStart = true;
    let arithmeticDepth = 0;
    let plainSubshellDepth = 0;
    let pendingHeredocs = [];
    let previousUnquotedDollar = false;
    for (let i = 0; i < command.length; i += 1) {
        const char = command.charAt(i);
        const previousWasUnquotedDollar = previousUnquotedDollar;
        previousUnquotedDollar = false;
        if (escaped) {
            escaped = false;
            if (char === "\n") {
                // A line continuation disappears before tokenization; keep both code units absent.
                previousUnquotedDollar = previousWasUnquotedDollar;
                if (visit("", i - 1) === false || visit("", i) === false) {
                    return;
                }
            }
            else {
                atWordStart = false;
            }
            continue;
        }
        if (quote === "'") {
            if (char === quote) {
                quote = undefined;
            }
            continue;
        }
        if (char === "\\") {
            // Defer adjacency until the escaped character reveals whether this is a continuation.
            previousUnquotedDollar = previousWasUnquotedDollar;
            escaped = true;
            continue;
        }
        if (quote) {
            const terminator = quote === "ansi-c" ? "'" : quote;
            if (char === terminator) {
                quote = undefined;
            }
            continue;
        }
        if (char === '"' || char === "'") {
            quote = char === "'" && previousWasUnquotedDollar ? "ansi-c" : char;
            atWordStart = false;
            continue;
        }
        if (char === "#" && atWordStart && arithmeticDepth === 0) {
            const newline = command.indexOf("\n", i + 1);
            if (newline === -1) {
                return;
            }
            i = newline - 1;
            continue;
        }
        const arithmeticSecondParenIndex = arithmeticDepth === 0 && char === "(" && (previousWasUnquotedDollar || atWordStart)
            ? findArithmeticSecondParen(command, i)
            : undefined;
        const startsArithmetic = arithmeticSecondParenIndex !== undefined;
        const inArithmetic = arithmeticDepth > 0 || startsArithmetic;
        if (!inArithmetic) {
            const heredoc = parseHeredocMarker(command, i);
            if (heredoc) {
                pendingHeredocs.push(heredoc);
            }
        }
        if (char === "\n" && pendingHeredocs.length > 0) {
            let bodyStart = i + 1;
            let bodyEnd;
            const bodies = [];
            for (const marker of pendingHeredocs) {
                bodyEnd = findHeredocBodyEnd(command, marker, bodyStart);
                if (bodyEnd === undefined) {
                    break;
                }
                bodies.push({ marker, start: bodyStart, end: bodyEnd });
                bodyStart = bodyEnd + 1;
            }
            pendingHeredocs = [];
            if (bodyEnd !== undefined) {
                for (const body of bodies) {
                    visitHeredocBody?.(body.marker.operatorIndex, body.start, body.end);
                }
                i = bodyEnd - 1;
                continue;
            }
        }
        if (arithmeticSecondParenIndex !== undefined) {
            // Expose only the `((` opener; separators inside the arithmetic body stay protected.
            if (visit(char, i) === false ||
                visit(command.charAt(arithmeticSecondParenIndex), arithmeticSecondParenIndex) === false) {
                return;
            }
        }
        else if (!inArithmetic && visit(char, i) === false) {
            return;
        }
        if (char === "(" && (arithmeticDepth > 0 || startsArithmetic)) {
            arithmeticDepth += 1;
            continue;
        }
        if (char === ")" && arithmeticDepth > 0) {
            arithmeticDepth -= 1;
            continue;
        }
        if (inArithmetic) {
            continue;
        }
        if (/\s/u.test(char)) {
            atWordStart = true;
        }
        else if (char === "(") {
            const previous = command[i - 1];
            const isWordExpansion = previous === "$" || previous === "<" || previous === ">";
            if (isWordExpansion) {
                // The expansion is part of the surrounding word, but its body starts a fresh command.
                atWordStart = true;
            }
            else if (atWordStart) {
                plainSubshellDepth += 1;
                atWordStart = true;
            }
        }
        else if (char === ")") {
            if (plainSubshellDepth > 0) {
                plainSubshellDepth -= 1;
                atWordStart = true;
            }
            else {
                // Command and process substitutions remain part of the word that opened them.
                atWordStart = false;
            }
        }
        else if (/[;&|<>]/u.test(char)) {
            atWordStart = true;
        }
        else {
            atWordStart = false;
        }
        previousUnquotedDollar = char === "$";
    }
}
function splitTopLevel(command, separatorLength) {
    const parts = [];
    let segmentStart = 0;
    let sliceStart = 0;
    let chunks = [];
    scanTopLevelChars(command, (char, index) => {
        const length = separatorLength(char, index);
        if (length === 0) {
            return true;
        }
        parts.push(chunks.join("") + command.slice(sliceStart, index));
        segmentStart = index + length;
        sliceStart = segmentStart;
        chunks = [];
        return true;
    }, (operatorIndex, bodyStart, bodyEnd) => {
        if (operatorIndex < segmentStart) {
            chunks.push(command.slice(sliceStart, bodyStart));
            sliceStart = bodyEnd;
        }
    });
    parts.push(chunks.join("") + command.slice(sliceStart));
    return parts.map((part) => part.trim()).filter((part) => part.length > 0);
}
// `&` and `|` start commands unless they belong to redirects such as `>&`, `&>`, or `>|`.
// Bash pipeline prefixes remain part of the command start that follows them.
const SHELL_COMMAND_START_PATTERN = String.raw `(?:^|;|\n|(?<!>)\||(?<![<>])&(?![>&]))\s*(?:(?:time(?:\s+-p)?(?:\s+--)?|!)(?:\s+|(?=\()))*`;
const SHELL_TOKEN_END_PATTERN = String.raw `(?=$|[\s;&|()<>])`;
const SHELL_NAMED_COMPOUND_START_PATTERN = `(?:(?:for|while|until|if|case|select|coproc)${SHELL_TOKEN_END_PATTERN}|` +
    `(?:\\[\\[|\\{)${SHELL_TOKEN_END_PATTERN})`;
const SHELL_COMPOUND_START_PATTERN = `(?:${SHELL_NAMED_COMPOUND_START_PATTERN}|\\((?!\\())`;
const SHELL_FUNCTION_BODY_START_PATTERN = `(?:${SHELL_NAMED_COMPOUND_START_PATTERN}|\\()`;
const SHELL_COMPOUND_AT_COMMAND_START_RE = new RegExp(`${SHELL_COMMAND_START_PATTERN}${SHELL_COMPOUND_START_PATTERN}`, "u");
const SHELL_FUNCTION_NAME_PATTERN = `[^\\s;&|()<>]+`;
const SHELL_FUNCTION_AT_COMMAND_START_RE = new RegExp(`${SHELL_COMMAND_START_PATTERN}function\\s+${SHELL_FUNCTION_NAME_PATTERN}(?:\\s+${SHELL_FUNCTION_BODY_START_PATTERN}|\\((?!\\s*\\)))`, "u");
const SHELL_PAREN_FUNCTION_AT_COMMAND_START_RE = new RegExp(`${SHELL_COMMAND_START_PATTERN}(?:function\\s+)?${SHELL_FUNCTION_NAME_PATTERN}\\s*\\(\\s*\\)\\s*${SHELL_FUNCTION_BODY_START_PATTERN}`, "u");
const SHELL_SUBSTITUTION_COMMAND_START_PATTERN = String.raw `(?:\$\((?!\()|[<>]\()\s*(?:(?:time(?:\s+-p)?(?:\s+--)?|!)(?:\s+|(?=\()))*`;
const SHELL_COMPOUND_AT_SUBSTITUTION_START_RE = new RegExp(`${SHELL_SUBSTITUTION_COMMAND_START_PATTERN}${SHELL_COMPOUND_START_PATTERN}`, "u");
const SHELL_FUNCTION_AT_SUBSTITUTION_START_RE = new RegExp(`${SHELL_SUBSTITUTION_COMMAND_START_PATTERN}function\\s+${SHELL_FUNCTION_NAME_PATTERN}(?:\\s+${SHELL_FUNCTION_BODY_START_PATTERN}|\\((?!\\s*\\)))`, "u");
const SHELL_PAREN_FUNCTION_AT_SUBSTITUTION_START_RE = new RegExp(`${SHELL_SUBSTITUTION_COMMAND_START_PATTERN}(?:function\\s+)?${SHELL_FUNCTION_NAME_PATTERN}\\s*\\(\\s*\\)\\s*${SHELL_FUNCTION_BODY_START_PATTERN}`, "u");
/** Returns whether unquoted shell syntax contains a compound-command introducer. */
export function hasShellCompoundCommand(command) {
    // Keep quoted and escaped fragments token-occupying so `"x"select` cannot become `select`.
    const syntaxChars = Array.from({ length: command.length }, () => "\0");
    scanTopLevelChars(command, (char, index) => {
        syntaxChars[index] = char;
        return true;
    });
    const syntax = syntaxChars.join("");
    return (SHELL_COMPOUND_AT_COMMAND_START_RE.test(syntax) ||
        SHELL_FUNCTION_AT_COMMAND_START_RE.test(syntax) ||
        SHELL_PAREN_FUNCTION_AT_COMMAND_START_RE.test(syntax) ||
        SHELL_COMPOUND_AT_SUBSTITUTION_START_RE.test(syntax) ||
        SHELL_FUNCTION_AT_SUBSTITUTION_START_RE.test(syntax) ||
        SHELL_PAREN_FUNCTION_AT_SUBSTITUTION_START_RE.test(syntax));
}
/** Splits a command on top-level stage separators such as `;`, `&&`, and `||`. */
export function splitTopLevelStages(command) {
    // Shell keywords delimit compound commands, not standalone executables. This lightweight
    // display parser cannot safely distinguish their internal separators from outer stages.
    if (hasShellCompoundCommand(command)) {
        return command.trim() ? [command.trim()] : [];
    }
    return splitTopLevel(command, (char, index) => {
        if (char === ";") {
            return 1;
        }
        if ((char === "&" || char === "|") && command[index + 1] === char) {
            return 2;
        }
        return 0;
    });
}
/** Splits a command on top-level single pipes without splitting `||`. */
export function splitTopLevelPipes(command) {
    return splitTopLevel(command, (char, index) => {
        if (char === "|" && command[index - 1] !== "|" && command[index + 1] !== "|") {
            return 1;
        }
        return 0;
    });
}
function parseChdirTarget(head) {
    const words = splitShellWords(head, 3);
    const bin = binaryName(words[0]);
    if (bin === "cd" || bin === "pushd") {
        return words[1] || undefined;
    }
    return undefined;
}
function isChdirCommand(head) {
    const bin = binaryName(splitShellWords(head, 2)[0]);
    return bin === "cd" || bin === "pushd" || bin === "popd";
}
function isPopdCommand(head) {
    return binaryName(splitShellWords(head, 2)[0]) === "popd";
}
/** Removes leading setup commands such as exports and cwd changes from display summaries. */
export function stripShellPreamble(command) {
    let rest = command.trim();
    let chdirPath;
    for (let i = 0; i < 4; i += 1) {
        let first;
        // Only scan top-level separators so quoted strings and nested shell fragments stay intact in
        // the command fragment that display code will summarize.
        scanTopLevelChars(rest, (char, idx) => {
            if (char === "&" && rest[idx + 1] === "&") {
                first = { index: idx, length: 2 };
                return false;
            }
            if (char === "|" && rest[idx + 1] === "|") {
                first = { index: idx, length: 2, isOr: true };
                return false;
            }
            if (char === ";" || char === "\n") {
                first = { index: idx, length: 1 };
                return false;
            }
            return undefined;
        });
        const head = (first ? rest.slice(0, first.index) : rest).trim();
        const isChdir = (first ? !first.isOr : i > 0) && isChdirCommand(head);
        const isPreamble = head.startsWith("set ") || head.startsWith("export ") || head.startsWith("unset ") || isChdir;
        if (!isPreamble) {
            break;
        }
        if (isChdir) {
            if (isPopdCommand(head)) {
                chdirPath = undefined;
            }
            else {
                chdirPath = parseChdirTarget(head) ?? chdirPath;
            }
        }
        rest = first ? rest.slice(first.index + first.length).trimStart() : "";
        if (!rest) {
            break;
        }
    }
    return { command: rest.trim(), chdirPath };
}
