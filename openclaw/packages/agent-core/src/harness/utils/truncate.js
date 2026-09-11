// Agent Core module implements truncate behavior.
export const DEFAULT_MAX_LINES = 2000;
export const DEFAULT_MAX_BYTES = 50 * 1024; // 50KB
export const GREP_MAX_LINE_LENGTH = 500; // Max chars per grep match line
const runtimeBuffer = globalThis.Buffer;
function splitLinesForCounting(content) {
    if (content.length === 0) {
        return [];
    }
    const lines = content.split("\n");
    if (content.endsWith("\n")) {
        lines.pop();
    }
    return lines;
}
function findFirstNonAscii(content) {
    for (let index = 0; index < content.length; index++) {
        if (content.charCodeAt(index) > 0x7f) {
            return index;
        }
    }
    return -1;
}
function utf8ByteLength(content) {
    if (runtimeBuffer) {
        return runtimeBuffer.byteLength(content, "utf8");
    }
    const firstNonAscii = findFirstNonAscii(content);
    if (firstNonAscii === -1) {
        return content.length;
    }
    let bytes = firstNonAscii;
    for (let i = firstNonAscii; i < content.length; i++) {
        const code = content.charCodeAt(i);
        if (code <= 0x7f) {
            bytes += 1;
        }
        else if (code <= 0x7ff) {
            bytes += 2;
        }
        else if (code >= 0xd800 && code <= 0xdbff && i + 1 < content.length) {
            const next = content.charCodeAt(i + 1);
            if (next >= 0xdc00 && next <= 0xdfff) {
                bytes += 4;
                i++;
            }
            else {
                bytes += 3;
            }
        }
        else {
            bytes += 3;
        }
    }
    return bytes;
}
function replaceUnpairedSurrogates(content) {
    let output = "";
    for (let i = 0; i < content.length; i++) {
        const code = content.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff) {
            if (i + 1 < content.length) {
                const next = content.charCodeAt(i + 1);
                if (next >= 0xdc00 && next <= 0xdfff) {
                    output += content.charAt(i) + content.charAt(i + 1);
                    i++;
                    continue;
                }
            }
            output += "�";
        }
        else if (code >= 0xdc00 && code <= 0xdfff) {
            output += "�";
        }
        else {
            output += content.charAt(i);
        }
    }
    return output;
}
/**
 * Format byte counts for compact tool-output diagnostics.
 */
export function formatSize(bytes) {
    if (bytes < 1024) {
        return `${bytes}B`;
    }
    else if (bytes < 1024 * 1024) {
        return `${(bytes / 1024).toFixed(1)}KB`;
    }
    return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}
function resolveTruncationInput(content, options) {
    const maxLines = options.maxLines ?? DEFAULT_MAX_LINES;
    const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    const totalBytes = utf8ByteLength(content);
    const lines = splitLinesForCounting(content);
    return {
        lines,
        totalLines: lines.length,
        totalBytes,
        maxLines,
        maxBytes,
    };
}
function buildTruncationResult(input, params) {
    return {
        content: params.content,
        truncated: params.truncated,
        truncatedBy: params.truncatedBy,
        totalLines: input.totalLines,
        totalBytes: input.totalBytes,
        outputLines: params.outputLines,
        outputBytes: params.outputBytes ?? utf8ByteLength(params.content),
        lastLinePartial: params.lastLinePartial ?? false,
        firstLineExceedsLimit: params.firstLineExceedsLimit ?? false,
        maxLines: input.maxLines,
        maxBytes: input.maxBytes,
    };
}
/**
 * Keep the beginning of content while respecting independent line and byte ceilings.
 *
 * Head truncation preserves complete lines; a first line that exceeds the byte
 * ceiling produces empty output and sets firstLineExceedsLimit.
 */
export function truncateHead(content, options = {}) {
    const input = resolveTruncationInput(content, options);
    if (input.totalLines <= input.maxLines && input.totalBytes <= input.maxBytes) {
        return buildTruncationResult(input, {
            content,
            truncated: false,
            truncatedBy: null,
            outputLines: input.totalLines,
            outputBytes: input.totalBytes,
        });
    }
    const firstLine = input.lines[0];
    if (firstLine !== undefined && utf8ByteLength(firstLine) > input.maxBytes) {
        return buildTruncationResult(input, {
            content: "",
            truncated: true,
            truncatedBy: "bytes",
            outputLines: 0,
            outputBytes: 0,
            firstLineExceedsLimit: true,
        });
    }
    const outputLinesArr = [];
    let outputBytesCount = 0;
    let truncatedBy = input.totalLines > input.maxLines ? "lines" : "bytes";
    for (const [i, line] of input.lines.slice(0, input.maxLines).entries()) {
        const lineBytes = utf8ByteLength(line) + (i > 0 ? 1 : 0); // +1 for newline
        if (outputBytesCount + lineBytes > input.maxBytes) {
            truncatedBy = "bytes";
            break;
        }
        outputLinesArr.push(line);
        outputBytesCount += lineBytes;
    }
    if (input.totalLines > input.maxLines &&
        outputLinesArr.length >= input.maxLines &&
        outputBytesCount <= input.maxBytes) {
        truncatedBy = "lines";
    }
    const outputContent = outputLinesArr.join("\n");
    return buildTruncationResult(input, {
        content: outputContent,
        truncated: true,
        truncatedBy,
        outputLines: outputLinesArr.length,
    });
}
/**
 * Keep the end of content while respecting independent line and byte ceilings.
 *
 * Tail truncation preserves recent output for command errors and may keep a
 * partial first line when one final line alone exceeds the byte ceiling.
 */
export function truncateTail(content, options = {}) {
    const input = resolveTruncationInput(content, options);
    if (input.totalLines <= input.maxLines && input.totalBytes <= input.maxBytes) {
        return buildTruncationResult(input, {
            content,
            truncated: false,
            truncatedBy: null,
            outputLines: input.totalLines,
            outputBytes: input.totalBytes,
        });
    }
    const outputLinesArr = [];
    let outputBytesCount = 0;
    let truncatedBy = input.totalLines > input.maxLines ? "lines" : "bytes";
    let lastLinePartial = false;
    for (let i = input.lines.length - 1; i >= 0 && outputLinesArr.length < input.maxLines; i--) {
        const line = input.lines.at(i);
        if (line === undefined) {
            continue;
        }
        const lineBytes = utf8ByteLength(line) + (outputLinesArr.length > 0 ? 1 : 0); // +1 for newline
        if (outputBytesCount + lineBytes > input.maxBytes) {
            truncatedBy = "bytes";
            // Edge case: if we haven't added ANY lines yet and this line exceeds maxBytes,
            // take the end of the line (partial)
            if (outputLinesArr.length === 0) {
                const truncatedLine = truncateStringToBytesFromEnd(line, input.maxBytes);
                outputLinesArr.unshift(truncatedLine);
                outputBytesCount = utf8ByteLength(truncatedLine);
                lastLinePartial = true;
            }
            break;
        }
        outputLinesArr.unshift(line);
        outputBytesCount += lineBytes;
    }
    if (input.totalLines > input.maxLines &&
        outputLinesArr.length >= input.maxLines &&
        outputBytesCount <= input.maxBytes) {
        truncatedBy = "lines";
    }
    const outputContent = outputLinesArr.join("\n");
    return buildTruncationResult(input, {
        content: outputContent,
        truncated: true,
        truncatedBy,
        outputLines: outputLinesArr.length,
        lastLinePartial,
    });
}
/**
 * Truncate a string to fit within a byte limit (from the end).
 * Handles multi-byte UTF-8 characters correctly.
 */
function truncateStringToBytesFromEnd(str, maxBytes) {
    if (maxBytes <= 0) {
        return "";
    }
    let outputBytes = 0;
    let start = str.length;
    let needsReplacement = false;
    for (let i = str.length; i > 0;) {
        let characterStart = i - 1;
        const code = str.charCodeAt(characterStart);
        let characterBytes;
        let unpairedSurrogate = false;
        if (code >= 0xdc00 && code <= 0xdfff && characterStart > 0) {
            const previous = str.charCodeAt(characterStart - 1);
            if (previous >= 0xd800 && previous <= 0xdbff) {
                characterStart--;
                characterBytes = 4;
            }
            else {
                characterBytes = 3;
                unpairedSurrogate = true;
            }
        }
        else if (code >= 0xd800 && code <= 0xdfff) {
            characterBytes = 3;
            unpairedSurrogate = true;
        }
        else {
            characterBytes = code <= 0x7f ? 1 : code <= 0x7ff ? 2 : 3;
        }
        if (outputBytes + characterBytes > maxBytes) {
            break;
        }
        outputBytes += characterBytes;
        start = characterStart;
        needsReplacement ||= unpairedSurrogate;
        i = characterStart;
    }
    const output = str.slice(start);
    return needsReplacement ? replaceUnpairedSurrogates(output) : output;
}
/**
 * Trim a single display line and mark it with the grep-style truncation suffix.
 *
 * The cut point is backed off by one code unit when it would otherwise split a
 * surrogate pair, so emoji / CJK Extension B characters crossing the boundary
 * stay intact instead of rendering as replacement characters.
 */
export function truncateLine(line, maxChars = GREP_MAX_LINE_LENGTH) {
    if (line.length <= maxChars) {
        return { text: line, wasTruncated: false };
    }
    let cut = maxChars;
    // Avoid splitting a surrogate pair at the truncation boundary.
    if (cut < line.length) {
        const lastCode = line.charCodeAt(cut - 1);
        if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
            const nextCode = line.charCodeAt(cut);
            if (nextCode >= 0xdc00 && nextCode <= 0xdfff) {
                cut -= 1;
            }
        }
    }
    return { text: `${line.slice(0, cut)}... [truncated]`, wasTruncated: true };
}
