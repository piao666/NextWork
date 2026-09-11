import { constants } from "node:fs";
import { access as fsAccess, readdir as fsReaddir, stat as fsStat } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve as resolvePath, sep } from "node:path";
import { Text } from "@earendil-works/pi-tui";
import { hasErrnoCode, toErrorObject } from "../../../infra/errors.js";
import { readRegularFile } from "../../../infra/regular-file.js";
import { decodeWindowsTextFileBuffer } from "../../../infra/windows-encoding.js";
import { classifyMediaReferenceSource, normalizeMediaReferenceSource, resolveMediaReferenceLocalPath, } from "../../../media/media-reference.js";
/**
 * Built-in read session tool.
 *
 * Reads text and image files through local or injected operations with highlighting, resizing, and bounded output.
 */
import { normalizeNativePathSeparators } from "../../../shared/ignore-rules.js";
import { levenshteinDistance } from "../../../shared/levenshtein-distance.js";
import { getReadmePath } from "../../config.js";
import { keyHint, keyText } from "../../modes/interactive/components/keybinding-hints.js";
import { getLanguageFromPath, highlightCode, } from "../../modes/interactive/theme/theme.js";
import { processImage } from "../../utils/image-resize.js";
import { detectSupportedImageMimeType } from "../../utils/mime.js";
import { formatPathRelativeToCwdOrAbsolute } from "../../utils/paths.js";
import { resolveFileMutationQueueKey, withFileMutationQueueKeysResolution, } from "./file-mutation-queue.js";
import { normalizePositiveLimit } from "./limits.js";
import { getReadPathVariants, getReadQueuePaths, resolveToCwd } from "./path-utils.js";
import { createBoundedReadTextPage } from "./read-page.js";
import { createReadToolDetails, readToolInputSchema, readToolOutputSchema, } from "./read-tool-contract.js";
import { getTextOutput, invalidArgText, replaceTabs, shortenPath, str } from "./render-utils.js";
import { wrapToolDefinition } from "./tool-definition-wrapper.js";
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, formatSize } from "./truncate.js";
function normalizeReadError(error, filePath) {
    if (hasErrnoCode(error, "EISDIR")) {
        return new Error(`Read requires a file path, but ${filePath} is a directory. List the directory, then read a specific file.`);
    }
    return toErrorObject(error, "Non-Error rejection");
}
function regularFileReadError(filePath) {
    return new Error(`Read only supports regular files; no read was attempted: ${filePath}`);
}
async function assertLocalReadableFile(filePath) {
    const stat = await fsStat(filePath);
    if (stat.isDirectory()) {
        throw Object.assign(new Error(`Read requires a file: ${filePath}`), { code: "EISDIR" });
    }
    if (!stat.isFile()) {
        throw regularFileReadError(filePath);
    }
    await fsAccess(filePath, constants.R_OK);
}
async function suggestLocalReadPaths(filePath) {
    let entries;
    try {
        entries = await fsReaddir(dirname(filePath));
    }
    catch (error) {
        if (hasErrnoCode(error, "ENOENT") || hasErrnoCode(error, "ENOTDIR")) {
            return [];
        }
        throw error;
    }
    const requested = basename(filePath).toLowerCase();
    const maxDistance = Math.max(1, Math.floor(requested.length * 0.4));
    return entries
        .map((entry) => ({ entry, distance: levenshteinDistance(requested, entry.toLowerCase()) }))
        .filter(({ entry, distance }) => entry !== basename(filePath) && distance <= maxDistance)
        .toSorted((left, right) => left.distance - right.distance || left.entry.localeCompare(right.entry))
        .slice(0, 3)
        .map(({ entry }) => entry);
}
const COMPACT_RESOURCE_FILE_NAMES = new Set(["AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"]);
const defaultReadOperations = {
    resolvePath: resolveLocalReadPath,
    decodeText: ({ buffer }) => decodeWindowsTextFileBuffer({ buffer }),
    readFile: async (filePath) => (await readRegularFile({ filePath })).buffer,
    access: assertLocalReadableFile,
};
async function detectReadImageMimeType(ops, buffer, absolutePath) {
    if (ops.detectImageMimeType) {
        return await ops.detectImageMimeType(absolutePath, buffer);
    }
    return detectSupportedImageMimeType(buffer);
}
function formatReadLineRange(args, theme) {
    if (args?.offset === undefined && args?.limit === undefined) {
        return "";
    }
    const startLine = args.offset ?? 1;
    const normalizedLimit = args.limit !== undefined ? normalizePositiveLimit(args.limit, DEFAULT_MAX_LINES) : undefined;
    const endLine = normalizedLimit !== undefined ? startLine + normalizedLimit - 1 : "";
    return theme.fg("warning", `:${startLine}${endLine ? `-${endLine}` : ""}`);
}
function formatReadCall(args, theme) {
    const rawPath = str(args?.file_path ?? args?.path);
    const path = rawPath !== null ? shortenPath(rawPath) : null;
    const invalidArg = invalidArgText(theme);
    const pathDisplay = path === null ? invalidArg : path ? theme.fg("accent", path) : theme.fg("toolOutput", "...");
    return `${theme.fg("toolTitle", theme.bold("read"))} ${pathDisplay}${formatReadLineRange(args, theme)}`;
}
function trimTrailingEmptyLines(lines) {
    let end = lines.length;
    while (end > 0 && lines[end - 1] === "") {
        end--;
    }
    return lines.slice(0, end);
}
function getOpenClawDocsClassification(absolutePath) {
    const packageRoot = dirname(getReadmePath());
    const relativePath = relative(resolvePath(packageRoot), resolvePath(absolutePath));
    if (relativePath === "" ||
        relativePath === ".." ||
        relativePath.startsWith(`..${sep}`) ||
        isAbsolute(relativePath)) {
        return undefined;
    }
    const label = normalizeNativePathSeparators(relativePath);
    if (label === "README.md" || label.startsWith("docs/") || label.startsWith("examples/")) {
        return { kind: "docs", label };
    }
    return undefined;
}
function getCompactReadClassification(args, cwd) {
    const rawPath = str(args?.file_path ?? args?.path);
    if (!rawPath) {
        return undefined;
    }
    const absolutePath = resolveToCwd(rawPath, cwd);
    const fileName = basename(absolutePath);
    if (fileName === "SKILL.md") {
        return { kind: "skill", label: basename(dirname(absolutePath)) || fileName };
    }
    const docsClassification = getOpenClawDocsClassification(absolutePath);
    if (docsClassification) {
        return docsClassification;
    }
    if (COMPACT_RESOURCE_FILE_NAMES.has(fileName)) {
        return { kind: "resource", label: formatPathRelativeToCwdOrAbsolute(absolutePath, cwd) };
    }
    return undefined;
}
async function resolveLocalReadPath(filePath, cwd) {
    const normalizedMediaSource = normalizeMediaReferenceSource(filePath);
    if (classifyMediaReferenceSource(normalizedMediaSource).isMediaStoreUrl) {
        return await resolveMediaReferenceLocalPath(normalizedMediaSource);
    }
    return resolveToCwd(filePath, cwd);
}
async function resolveReadToolInputPath(ops, filePath, cwd) {
    return await (ops.resolvePath?.(filePath, cwd) ?? resolveToCwd(filePath, cwd));
}
async function resolveReadToolPathFromAbsolute(ops, absolutePath) {
    try {
        await ops.access(absolutePath);
        return { absolutePath };
    }
    catch (error) {
        if (!hasErrnoCode(error, "ENOENT") && !hasErrnoCode(error, "ENOTDIR")) {
            throw error;
        }
        const matches = [];
        for (const candidate of getReadPathVariants(absolutePath)) {
            try {
                await ops.access(candidate);
                matches.push(candidate);
            }
            catch (candidateError) {
                if (!hasErrnoCode(candidateError, "ENOENT") && !hasErrnoCode(candidateError, "ENOTDIR")) {
                    throw candidateError;
                }
            }
        }
        if (matches.length > 1) {
            throw new Error(`Read path is ambiguous: ${basename(absolutePath)} matches ${matches.map((match) => basename(match)).join(", ")}.`, { cause: error });
        }
        const match = matches[0];
        if (match !== undefined) {
            return {
                absolutePath: match,
                note: `[Resolved filename: ${basename(absolutePath)} -> ${basename(match)}.]`,
            };
        }
        const suggestions = ops === defaultReadOperations ? await suggestLocalReadPaths(absolutePath) : [];
        const suggestion = suggestions.length > 0 ? ` Did you mean: ${suggestions.join(", ")}?` : "";
        throw Object.assign(new Error(`File not found: ${absolutePath}.${suggestion}`, { cause: error }), {
            code: "ENOENT",
        });
    }
}
function formatCompactReadCall(classification, args, theme) {
    const expandHint = theme.fg("dim", ` (${keyText("app.tools.expand")} to expand)`);
    if (classification.kind === "skill") {
        return (theme.fg("customMessageLabel", `\u001b[1m[skill]\u001b[22m `) +
            theme.fg("customMessageText", classification.label) +
            formatReadLineRange(args, theme) +
            expandHint);
    }
    return (theme.fg("toolTitle", theme.bold(`read ${classification.kind}`)) +
        " " +
        theme.fg("accent", classification.label) +
        formatReadLineRange(args, theme) +
        expandHint);
}
function formatReadResult(args, result, options, theme, showImages, cwd, isError) {
    if (!options.expanded && !isError && getCompactReadClassification(args, cwd)) {
        return "";
    }
    const rawPath = str(args?.file_path ?? args?.path);
    const output = getTextOutput(result, showImages);
    const lang = rawPath ? getLanguageFromPath(rawPath) : undefined;
    const renderedLines = lang ? highlightCode(replaceTabs(output), lang) : output.split("\n");
    const lines = trimTrailingEmptyLines(renderedLines);
    const maxLines = options.expanded ? lines.length : 10;
    const displayLines = lines.slice(0, maxLines);
    const remaining = lines.length - maxLines;
    let text = `\n${displayLines.map((line) => (lang ? replaceTabs(line) : theme.fg("toolOutput", replaceTabs(line)))).join("\n")}`;
    if (remaining > 0) {
        text += `${theme.fg("muted", `\n... (${remaining} more lines,`)} ${keyHint("app.tools.expand", "to expand")})`;
    }
    const truncation = result.details?.kind === "truncated" ? result.details.truncation : undefined;
    if (truncation?.truncated) {
        if (truncation.firstLineExceedsLimit) {
            text += `\n${theme.fg("warning", `[First line exceeds ${formatSize(truncation.maxBytes ?? DEFAULT_MAX_BYTES)} limit]`)}`;
        }
        else if (truncation.truncatedBy === "lines") {
            text += `\n${theme.fg("warning", `[Truncated: showing ${truncation.outputLines} of ${truncation.totalLines} lines (${truncation.maxLines ?? DEFAULT_MAX_LINES} line limit)]`)}`;
        }
        else {
            text += `\n${theme.fg("warning", `[Truncated: ${truncation.outputLines} lines shown (${formatSize(truncation.maxBytes ?? DEFAULT_MAX_BYTES)} limit)]`)}`;
        }
    }
    return text;
}
export function createReadToolDefinition(cwd, options) {
    const autoResizeImages = options?.autoResizeImages ?? true;
    const ops = options?.operations ?? defaultReadOperations;
    const maxBytes = options?.maxBytes ?? DEFAULT_MAX_BYTES;
    return {
        name: "read",
        label: "read",
        description: `Read text/image file (jpg/png/gif/webp/bmp); images attach to model context. Text caps ${DEFAULT_MAX_LINES} lines or ${DEFAULT_MAX_BYTES / 1024}KB. Continue with offset/limit, or cursor within a long line.`,
        promptSnippet: "Read file contents",
        promptGuidelines: ["Use read to examine files and its offset, limit, or cursor to continue."],
        parameters: readToolInputSchema,
        outputSchema: readToolOutputSchema,
        async execute(toolCallId, { path, offset, limit, cursor, optional, }, signal, onUpdate, ctx) {
            void toolCallId;
            void onUpdate;
            if (offset !== undefined && (!Number.isSafeInteger(offset) || offset < 1)) {
                throw new Error("Offset must be an integer at least 1");
            }
            if (cursor !== undefined && (!Number.isSafeInteger(cursor) || cursor < 0)) {
                throw new Error("Cursor must be an integer at least 0");
            }
            return new Promise((resolve, reject) => {
                if (signal?.aborted) {
                    reject(new Error("Operation aborted"));
                    return;
                }
                let aborted = false;
                const onAbort = () => {
                    aborted = true;
                    reject(new Error("Operation aborted"));
                };
                signal?.addEventListener("abort", onAbort, { once: true });
                void (async () => {
                    try {
                        let absolutePath;
                        let note;
                        let buffer;
                        try {
                            // Share write/edit ordering through byte capture only. Decode the
                            // immutable snapshot below after releasing the path queue.
                            const inputPathResolution = resolveReadToolInputPath(ops, path, cwd);
                            const queueKeysResolution = inputPathResolution.then(async (absoluteInputPath) => await Promise.all(getReadQueuePaths(absoluteInputPath).map(async (candidate) => await resolveFileMutationQueueKey(candidate, ops.resolveQueueKey, signal))));
                            const snapshot = await withFileMutationQueueKeysResolution(queueKeysResolution, async () => {
                                const absoluteInputPath = await inputPathResolution;
                                const resolved = await resolveReadToolPathFromAbsolute(ops, absoluteInputPath);
                                if (aborted) {
                                    return undefined;
                                }
                                return {
                                    ...resolved,
                                    buffer: await ops.readFile(resolved.absolutePath),
                                };
                            });
                            if (!snapshot) {
                                return;
                            }
                            ({ absolutePath, note, buffer } = snapshot);
                        }
                        catch (error) {
                            if (aborted) {
                                return;
                            }
                            if (optional !== true ||
                                (!hasErrnoCode(error, "ENOENT") && !hasErrnoCode(error, "ENOTDIR"))) {
                                throw error;
                            }
                            signal?.removeEventListener("abort", onAbort);
                            resolve({
                                content: [{ type: "text", text: `Optional file not found: ${path}.` }],
                                details: {
                                    kind: "not_found",
                                    status: "not_found",
                                    path,
                                    optional: true,
                                },
                            });
                            return;
                        }
                        const mimeType = await detectReadImageMimeType(ops, buffer, absolutePath);
                        let content;
                        let truncated;
                        const modelHasVision = options?.modelHasVision ?? ctx?.model?.input.includes("image");
                        const nonVisionImageNote = modelHasVision === false
                            ? "[Current model does not support images. The image will be omitted from this request.]"
                            : undefined;
                        if (mimeType) {
                            const base64 = buffer.toString("base64");
                            const processed = await processImage({ type: "image", data: base64, mimeType }, { autoResizeImages });
                            if (!processed.ok) {
                                let textNote = `Read image file [${mimeType}]\n${processed.message}`;
                                if (nonVisionImageNote) {
                                    textNote += `\n${nonVisionImageNote}`;
                                }
                                content = [{ type: "text", text: textNote }];
                            }
                            else {
                                let textNote = `Read image file [${processed.image.mimeType}]`;
                                if (processed.hints.length > 0) {
                                    textNote += `\n${processed.hints.join("\n")}`;
                                }
                                if (nonVisionImageNote) {
                                    textNote += `\n${nonVisionImageNote}`;
                                }
                                content = [{ type: "text", text: textNote }];
                                if (!nonVisionImageNote) {
                                    content.push(processed.image);
                                }
                            }
                        }
                        else {
                            const decodedText = ops.decodeText?.({ buffer, absolutePath }) ?? buffer.toString("utf8");
                            const textContent = (decodedText.startsWith("\uFEFF") ? decodedText.slice(1) : decodedText).replaceAll("\r\n", "\n");
                            const allLines = textContent.split("\n");
                            if (allLines.at(-1) === "") {
                                allLines.pop();
                            }
                            const totalFileLines = allLines.length;
                            // Apply offset if specified. Convert from 1-indexed input to 0-indexed array access.
                            const startLine = offset === undefined ? 0 : offset - 1;
                            const startLineDisplay = startLine + 1;
                            let outputText;
                            if (totalFileLines === 0) {
                                outputText =
                                    buffer.length === 0
                                        ? "File is empty (0 bytes)."
                                        : `File contains no readable text (${buffer.length} bytes).`;
                            }
                            else if (startLine >= totalFileLines) {
                                outputText = `Offset ${offset} is beyond end of file (${totalFileLines} lines total). Retry with offset <= ${totalFileLines}.`;
                            }
                            else if (cursor !== undefined && cursor >= allLines[startLine].length) {
                                const nextLine = startLine + 1 < totalFileLines
                                    ? ` Use offset=${startLineDisplay + 1} to continue.`
                                    : "";
                                outputText = `Cursor ${cursor} is at or beyond the end of line ${startLineDisplay} (${allLines[startLine].length} characters).${nextLine}`;
                            }
                            else {
                                const firstLine = allLines[startLine];
                                if (cursor !== undefined &&
                                    cursor > 0 &&
                                    firstLine.codePointAt(cursor - 1) > 0xffff) {
                                    throw new Error(`Cursor ${cursor} splits a UTF-16 surrogate pair; retry with cursor=${cursor - 1} or cursor=${cursor + 1}.`);
                                }
                                const endLine = limit === undefined
                                    ? totalFileLines
                                    : Math.min(startLine + normalizePositiveLimit(limit, DEFAULT_MAX_LINES), totalFileLines);
                                const selectedLines = allLines.slice(startLine, endLine);
                                if (cursor !== undefined) {
                                    selectedLines[0] = firstLine.slice(cursor);
                                }
                                const userLimitedLines = limit === undefined ? undefined : endLine - startLine;
                                if (selectedLines.every((line) => line.length === 0)) {
                                    const selectedLineCount = selectedLines.length;
                                    const subject = startLine === 0 && endLine === totalFileLines ? "File" : "Selected range";
                                    outputText = `${subject} contains ${selectedLineCount} blank line${selectedLineCount === 1 ? "" : "s"}.`;
                                    if (userLimitedLines !== undefined && endLine < totalFileLines) {
                                        const remaining = totalFileLines - endLine;
                                        outputText += `\n\n[${remaining} more line${remaining === 1 ? "" : "s"} in file. Use offset=${endLine + 1} to continue.]`;
                                    }
                                }
                                else {
                                    let selectedContent = selectedLines.join("\n");
                                    if (endLine === totalFileLines && textContent.endsWith("\n")) {
                                        selectedContent += "\n";
                                    }
                                    const noteBytes = note ? Buffer.byteLength(`${note}\n`, "utf8") : 0;
                                    const page = createBoundedReadTextPage({
                                        content: selectedContent,
                                        startLine: startLineDisplay,
                                        endLine,
                                        totalLines: totalFileLines,
                                        cursor,
                                        limit: userLimitedLines,
                                        maxBytes,
                                        modelBudget: options?.modelBudget,
                                        prefix: note ? `${note}\n` : undefined,
                                        pageMaxBytes: Math.min(DEFAULT_MAX_BYTES, maxBytes) - noteBytes,
                                        adaptive: options?.maxBytes !== undefined,
                                    });
                                    outputText = page.content;
                                    if (page.kind === "truncated") {
                                        truncated = page;
                                    }
                                }
                            }
                            content = [{ type: "text", text: outputText }];
                        }
                        if (note && content[0]?.type === "text") {
                            content = [
                                { ...content[0], text: `${note}\n${content[0].text}` },
                                ...content.slice(1),
                            ];
                        }
                        if (aborted) {
                            return;
                        }
                        signal?.removeEventListener("abort", onAbort);
                        resolve({ content, details: createReadToolDetails(content, truncated) });
                    }
                    catch (error) {
                        signal?.removeEventListener("abort", onAbort);
                        if (!aborted) {
                            reject(normalizeReadError(error, path));
                        }
                    }
                })();
            });
        },
        renderCall(args, theme, context) {
            const text = context.lastComponent ?? new Text("", 0, 0);
            const classification = !context.expanded
                ? getCompactReadClassification(args, context.cwd)
                : undefined;
            text.setText(classification
                ? formatCompactReadCall(classification, args, theme)
                : formatReadCall(args, theme));
            return text;
        },
        renderResult(result, optionsLocal, theme, context) {
            const text = context.lastComponent ?? new Text("", 0, 0);
            text.setText(formatReadResult(context.args, result, optionsLocal, theme, context.showImages, context.cwd, context.isError));
            return text;
        },
    };
}
export function createReadTool(cwd, options) {
    return wrapToolDefinition(createReadToolDefinition(cwd, options));
}
