import { parseStrictPositiveInteger } from "@openclaw/normalization-core/number-coercion";
// Converts queue directives into normalized queue settings.
import { normalizeOptionalLowercaseString } from "@openclaw/normalization-core/string-coerce";
import { parseDurationMs } from "../../../cli/parse-duration.js";
import { removeDirectiveSpan, skipDirectiveArgPrefix, takeDirectiveToken, } from "../directive-parsing.js";
import { normalizeQueueDropPolicy, normalizeQueueMode } from "./normalize.js";
/** Parses debounce durations in `/queue` directives. */
function parseQueueDebounce(raw) {
    if (!raw) {
        return undefined;
    }
    try {
        const parsed = parseDurationMs(raw.trim(), { defaultUnit: "ms" });
        if (!parsed || parsed < 0) {
            return undefined;
        }
        return Math.round(parsed);
    }
    catch {
        return undefined;
    }
}
function parseQueueCap(raw) {
    if (!raw) {
        return undefined;
    }
    return parseStrictPositiveInteger(raw);
}
function parseQueueDirectiveArgs(raw) {
    const len = raw.length;
    let i = skipDirectiveArgPrefix(raw);
    let consumed = i;
    let queueMode;
    let queueReset = false;
    let rawMode;
    let debounceMs;
    let cap;
    let dropPolicy;
    let rawDebounce;
    let rawCap;
    let rawDrop;
    let hasOptions = false;
    const takeToken = () => {
        const res = takeDirectiveToken(raw, i);
        i = res.nextIndex;
        return res.token;
    };
    for (;;) {
        if (i >= len) {
            break;
        }
        const token = takeToken();
        if (!token) {
            break;
        }
        const lowered = normalizeOptionalLowercaseString(token);
        if (!lowered) {
            break;
        }
        if (lowered === "default" || lowered === "reset" || lowered === "clear") {
            queueReset = true;
            consumed = i;
            break;
        }
        if (lowered.startsWith("debounce:") || lowered.startsWith("debounce=")) {
            rawDebounce = token.split(/[:=]/)[1] ?? "";
            debounceMs = parseQueueDebounce(rawDebounce);
            hasOptions = true;
            consumed = i;
            continue;
        }
        if (lowered.startsWith("cap:") || lowered.startsWith("cap=")) {
            rawCap = token.split(/[:=]/)[1] ?? "";
            cap = parseQueueCap(rawCap);
            hasOptions = true;
            consumed = i;
            continue;
        }
        if (lowered.startsWith("drop:") || lowered.startsWith("drop=")) {
            rawDrop = token.split(/[:=]/)[1] ?? "";
            dropPolicy = normalizeQueueDropPolicy(rawDrop);
            hasOptions = true;
            consumed = i;
            continue;
        }
        const mode = normalizeQueueMode(token);
        if (mode) {
            queueMode = mode;
            rawMode = token;
            consumed = i;
            continue;
        }
        if (consumed === skipDirectiveArgPrefix(raw) && !queueReset && !hasOptions) {
            rawMode = token;
            consumed = i;
        }
        // Stop at first unrecognized token.
        break;
    }
    return {
        consumed,
        queueMode,
        queueReset,
        rawMode,
        debounceMs,
        cap,
        dropPolicy,
        rawDebounce,
        rawCap,
        rawDrop,
        hasOptions,
    };
}
/** Extracts and removes a `/queue` directive from message text. */
export function extractQueueDirective(body) {
    if (!body) {
        return {
            cleaned: "",
            hasDirective: false,
            queueReset: false,
            hasOptions: false,
        };
    }
    const re = /(?<!\S)\/queue(?=$|\s|:)/i;
    const match = re.exec(body);
    if (!match) {
        return {
            cleaned: body,
            hasDirective: false,
            queueReset: false,
            hasOptions: false,
        };
    }
    const start = match.index;
    const argsStart = start + "/queue".length;
    const args = body.slice(argsStart);
    const parsed = parseQueueDirectiveArgs(args);
    // Remove only the directive and consumed options; leave the rest as agent input.
    const cleaned = removeDirectiveSpan(body, start, argsStart + parsed.consumed);
    return {
        cleaned,
        queueMode: parsed.queueMode,
        queueReset: parsed.queueReset,
        rawMode: parsed.rawMode,
        debounceMs: parsed.debounceMs,
        cap: parsed.cap,
        dropPolicy: parsed.dropPolicy,
        rawDebounce: parsed.rawDebounce,
        rawCap: parsed.rawCap,
        rawDrop: parsed.rawDrop,
        hasDirective: true,
        hasOptions: parsed.hasOptions,
    };
}
