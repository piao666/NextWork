// Read/write/edit tool wrappers for host and sandbox workspaces.
// Adds workspace-root guards, adaptive read paging, image validation, memory
// append-only writes, and parameter cleanup around the session file tools.
import fs from "node:fs/promises";
import path from "node:path";
import { URL } from "node:url";
import { detectMime } from "@openclaw/media-core/mime";
import { Value } from "typebox/value";
import { isWindowsDrivePath } from "../infra/archive-path.js";
import { toErrorObject } from "../infra/errors.js";
import { canonicalPathFromExistingAncestor, root as fsRoot, FsSafeError, } from "../infra/fs-safe.js";
import { hasEncodedFileUrlSeparator, trySafeFileURLToPath } from "../infra/local-file-access.js";
import { decodeWindowsTextFileBuffer } from "../infra/windows-encoding.js";
import { redactSecrets } from "../logging/redact.js";
import { classifyMediaReferenceSource, normalizeMediaReferenceSource, resolveMediaReferenceSandboxPath, } from "../media/media-reference.js";
import { sniffMimeFromBase64 } from "../media/sniff-mime-from-base64.js";
import { clampNumber } from "../utils.js";
import { REQUIRED_PARAM_GROUPS, assertRequiredParams, getToolParamsRecord, normalizeFileToolPathParam, normalizeFileToolPathParamsFromKeys, wrapToolParamValidation, } from "./agent-tools.params.js";
import { writeHostFile } from "./host-file-write.js";
import { withMemoryWriteProvenance, } from "./memory-write-provenance.js";
import { toRelativeWorkspacePath } from "./path-policy.js";
import { assertSandboxPath } from "./sandbox-paths.js";
import { resolveSandboxFileMutationQueueKey } from "./sandbox/file-mutation-identity.js";
import { createEditTool, createReadTool, createWriteTool, } from "./sessions/tools/index.js";
import { expandOsHomePrefix, resolveToCwd } from "./sessions/tools/path-utils.js";
import { createBoundedReadTextPage, formatReadContinuationNotice, } from "./sessions/tools/read-page.js";
import { ReadToolContinuationSchema, } from "./sessions/tools/tool-contracts.js";
import { sanitizeToolResultImages } from "./tool-images.js";
import { resolveToolResultBudget, toolResultFitsBudget, } from "./tool-result-limits.js";
const DEFAULT_READ_PAGE_MAX_BYTES = 32 * 1024;
const MAX_ADAPTIVE_READ_MAX_BYTES = 128 * 1024;
const ADAPTIVE_READ_CONTEXT_SHARE = 0.1;
const CHARS_PER_TOKEN_ESTIMATE = 4;
const MAX_ADAPTIVE_READ_PAGES = 4;
// `.env` files are credential stores; `.envrc` and general config files remain source-shaped.
const ENV_FILE_PATH_RE = /(?:^|[/\\])(?:\.env(?:\.[^/\\]+)?|[^/\\]+\.env)$/i;
export function createSkillInstructionDeliveryCache() {
    return new Map();
}
/** Erase a schema-specific session tool only after its input passes that owned schema. */
function eraseSessionFileTool(tool) {
    return {
        ...tool,
        execute: async (toolCallId, params, signal, onUpdate) => {
            if (!Value.Check(tool.parameters, params)) {
                throw new Error(`Invalid parameters for ${tool.name}`);
            }
            const typedParams = params;
            return await tool.execute(toolCallId, typedParams, signal, onUpdate ? (update) => onUpdate(update) : undefined);
        },
    };
}
const READ_CONTINUATION_NOTICE_RE = /\n\n\[(?:Showing (?:lines|part of line) [^\]]*|Read output capped [^\]]*|\d+ more lines? in file\. [^\]]*)\]\s*$/;
export function resolveAdaptiveReadMaxBytes(options) {
    const contextWindowTokens = options?.modelContextWindowTokens;
    if (typeof contextWindowTokens !== "number" ||
        !Number.isFinite(contextWindowTokens) ||
        contextWindowTokens <= 0) {
        return DEFAULT_READ_PAGE_MAX_BYTES;
    }
    const fromContext = Math.floor(contextWindowTokens * CHARS_PER_TOKEN_ESTIMATE * ADAPTIVE_READ_CONTEXT_SHARE);
    return clampNumber(fromContext, DEFAULT_READ_PAGE_MAX_BYTES, MAX_ADAPTIVE_READ_MAX_BYTES);
}
function malformedXmlArgValuePathError(key) {
    return new Error(`Malformed path parameter: ${key}. Supply correct parameters before retrying.`);
}
function getToolResultText(result) {
    const content = Array.isArray(result.content) ? result.content : [];
    const textBlocks = content
        .map((block) => {
        if (block &&
            typeof block === "object" &&
            block.type === "text" &&
            typeof block.text === "string") {
            return block.text;
        }
        return undefined;
    })
        .filter((value) => typeof value === "string");
    if (textBlocks.length === 0) {
        return undefined;
    }
    return textBlocks.join("\n");
}
function withToolResultText(result, text) {
    const content = Array.isArray(result.content) ? result.content : [];
    let replaced = false;
    const nextContent = content.map((block) => {
        if (!replaced &&
            block &&
            typeof block === "object" &&
            block.type === "text") {
            replaced = true;
            return Object.assign({}, block, { text });
        }
        return block;
    });
    if (replaced) {
        return {
            ...result,
            content: nextContent,
        };
    }
    const textBlock = { type: "text", text };
    return {
        ...result,
        content: [textBlock],
    };
}
function extractReadTruncationDetails(result) {
    const details = result.details;
    if (!details || typeof details !== "object") {
        return null;
    }
    const truncation = details.truncation;
    if (!truncation || typeof truncation !== "object") {
        return null;
    }
    const record = truncation;
    if (record.truncated !== true) {
        return null;
    }
    const outputLinesRaw = record.outputLines;
    const outputLines = typeof outputLinesRaw === "number" && Number.isFinite(outputLinesRaw)
        ? Math.max(0, Math.floor(outputLinesRaw))
        : 0;
    const totalLinesRaw = record.totalLines;
    const totalLines = typeof totalLinesRaw === "number" && Number.isFinite(totalLinesRaw)
        ? Math.max(0, Math.floor(totalLinesRaw))
        : 0;
    return {
        truncated: true,
        outputLines,
        totalLines,
        continuation: extractReadContinuation(details),
    };
}
function extractReadContinuation(details) {
    const candidate = "continuation" in details ? details.continuation : undefined;
    return Value.Check(ReadToolContinuationSchema, candidate) ? candidate : undefined;
}
function withReadContinuation(result, text, continuation, outputBytes, initialOffset, truncation) {
    const details = result.details && typeof result.details === "object" ? result.details : {};
    const authoritative = ("truncation" in details ? details.truncation : undefined) ?? truncation;
    if (!authoritative || typeof authoritative !== "object") {
        return withToolResultText(result, text);
    }
    return {
        ...withToolResultText(result, text),
        details: {
            kind: "truncated",
            content: text,
            truncation: {
                ...authoritative,
                outputLines: continuation.offset - initialOffset,
                outputBytes,
                lastLinePartial: continuation.kind === "cursor",
            },
            continuation,
        },
    };
}
function stripReadContinuationNotice(text) {
    return text.replace(READ_CONTINUATION_NOTICE_RE, "");
}
function stripReadTruncationContentDetails(result) {
    const details = result.details;
    if (!details || typeof details !== "object") {
        return result;
    }
    const detailsRecord = details;
    const truncationRaw = detailsRecord.truncation;
    if (!truncationRaw || typeof truncationRaw !== "object") {
        return result;
    }
    const truncation = truncationRaw;
    if (!Object.hasOwn(truncation, "content")) {
        return result;
    }
    const { content: _content, ...restTruncation } = truncation;
    return {
        ...result,
        details: {
            ...detailsRecord,
            truncation: restTruncation,
        },
    };
}
async function executeReadWithAdaptivePaging(params) {
    const userLimit = params.args.limit;
    const hasExplicitLimit = typeof userLimit === "number" && Number.isFinite(userLimit) && userLimit > 0;
    const offsetRaw = params.args.offset;
    const initialOffset = typeof offsetRaw === "number" && Number.isFinite(offsetRaw) && offsetRaw > 0
        ? Math.floor(offsetRaw)
        : 1;
    const initialLimit = hasExplicitLimit ? { limit: Math.max(1, Math.floor(userLimit)) } : {};
    let next = typeof params.args.cursor === "number"
        ? { kind: "cursor", offset: initialOffset, cursor: params.args.cursor, ...initialLimit }
        : { kind: "line", offset: initialOffset, ...initialLimit };
    let firstResult;
    let aggregatedText = "";
    let aggregatedBytes = 0;
    let previousNotice = "";
    for (let page = 0; page < MAX_ADAPTIVE_READ_PAGES; page += 1) {
        const pageArgs = {
            ...params.args,
            offset: next.offset,
            ...(next.kind === "cursor" ? { cursor: next.cursor } : {}),
            ...(next.limit === undefined ? {} : { limit: next.limit }),
        };
        if (next.kind === "line") {
            delete pageArgs.cursor;
        }
        const pageResult = await params.base.execute(params.toolCallId, pageArgs, params.signal);
        firstResult ??= pageResult;
        const rawText = getToolResultText(pageResult);
        if (typeof rawText !== "string") {
            return pageResult;
        }
        const truncation = extractReadTruncationDetails(pageResult);
        const pageEndLine = next.offset - 1 + (truncation?.outputLines ?? 0);
        const reachedEof = Boolean(truncation?.truncated) && pageEndLine >= (truncation?.totalLines ?? 0);
        const pageContinuation = truncation?.continuation;
        const pageText = pageContinuation || reachedEof ? stripReadContinuationNotice(rawText) : rawText;
        const delimiter = aggregatedText && pageText && next.kind === "line" ? "\n" : "";
        const candidateBytes = aggregatedBytes + delimiter.length + Buffer.byteLength(pageText, "utf8");
        const continuationNotice = pageContinuation
            ? formatReadContinuationNotice(pageContinuation, params.maxBytes)
            : "";
        if (candidateBytes + Buffer.byteLength(continuationNotice, "utf8") > params.maxBytes ||
            !toolResultFitsBudget(`${aggregatedText}${delimiter}${pageText}${continuationNotice}`, params.modelBudget)) {
            if (aggregatedText) {
                return withReadContinuation(firstResult, `${aggregatedText}${previousNotice}`, next, aggregatedBytes, initialOffset);
            }
            const lineCount = pageText.split("\n").length;
            const bounded = createBoundedReadTextPage({
                content: pageText,
                startLine: next.offset,
                endLine: next.offset + lineCount - 1,
                totalLines: truncation?.totalLines ?? next.offset + lineCount - 1,
                ...(next.kind === "cursor" ? { cursor: next.cursor } : {}),
                limit: next.limit,
                maxBytes: params.maxBytes,
                modelBudget: params.modelBudget,
                adaptive: true,
            });
            if (bounded.kind === "text") {
                return withToolResultText(pageResult, bounded.content);
            }
            return withReadContinuation(firstResult, bounded.content, bounded.continuation, bounded.truncation.outputBytes, initialOffset, bounded.truncation);
        }
        aggregatedText += `${delimiter}${pageText}`;
        aggregatedBytes = candidateBytes;
        if (!pageContinuation || reachedEof) {
            return withToolResultText(pageResult, aggregatedText);
        }
        if (hasExplicitLimit || page === MAX_ADAPTIVE_READ_PAGES - 1) {
            return withReadContinuation(firstResult, `${aggregatedText}${continuationNotice}`, pageContinuation, aggregatedBytes, initialOffset);
        }
        previousNotice = continuationNotice;
        next = pageContinuation;
    }
    return firstResult;
}
function rewriteReadImageHeader(text, mimeType) {
    // session runtime uses: "Read image file [image/png]"
    if (text.startsWith("Read image file [") && text.endsWith("]")) {
        return `Read image file [${mimeType}]`;
    }
    return text;
}
async function normalizeReadImageResult(result, filePath) {
    const content = Array.isArray(result.content) ? result.content : [];
    const image = content.find((b) => Boolean(b) &&
        typeof b === "object" &&
        b.type === "image" &&
        typeof b.data === "string" &&
        typeof b.mimeType === "string");
    if (!image) {
        return result;
    }
    if (!image.data.trim()) {
        throw new Error(`read: image payload is empty (${filePath})`);
    }
    const sniffed = await sniffMimeFromBase64(image.data);
    if (!sniffed) {
        return result;
    }
    if (!sniffed.startsWith("image/")) {
        throw new Error(`read: file looks like ${sniffed} but was treated as ${image.mimeType} (${filePath})`);
    }
    if (sniffed === image.mimeType) {
        return result;
    }
    const nextContent = content.map((block) => {
        if (block && typeof block === "object" && block.type === "image") {
            const b = block;
            return Object.assign({}, b, { mimeType: sniffed });
        }
        if (block &&
            typeof block === "object" &&
            block.type === "text" &&
            typeof block.text === "string") {
            const b = block;
            return Object.assign({}, b, {
                text: rewriteReadImageHeader(b.text, sniffed),
            });
        }
        return block;
    });
    return { ...result, content: nextContent };
}
function normalizeReadResultDetails(result) {
    const currentDetails = result.details && typeof result.details === "object"
        ? result.details
        : undefined;
    if (currentDetails?.status === "not_found" &&
        typeof currentDetails.path === "string" &&
        currentDetails.optional === true) {
        return {
            ...result,
            details: {
                kind: "not_found",
                status: "not_found",
                path: currentDetails.path,
                optional: true,
            },
        };
    }
    const content = Array.isArray(result.content) ? result.content : [];
    const text = getToolResultText(result) ?? "";
    const image = content.find((block) => Boolean(block) &&
        typeof block === "object" &&
        block.type === "image" &&
        typeof block.mimeType === "string");
    if (image) {
        return { ...result, details: { kind: "image", content: text, mimeType: image.mimeType } };
    }
    const truncation = currentDetails?.truncation;
    if (currentDetails && truncation && typeof truncation === "object") {
        const continuation = extractReadContinuation(currentDetails);
        if (!continuation) {
            return { ...result, details: { kind: "text", content: text } };
        }
        return {
            ...result,
            details: {
                kind: "truncated",
                content: text,
                truncation: truncation,
                continuation,
            },
        };
    }
    return { ...result, details: { kind: "text", content: text } };
}
function mapContainerPathToWorkspaceRoot(params) {
    return mapContainerPathToRoot({
        filePath: params.filePath,
        root: params.root,
        containerRoot: params.containerWorkdir,
    }).filePath;
}
function resolveContainerPathCandidate(filePath) {
    let candidate = filePath.startsWith("@") ? filePath.slice(1) : filePath;
    if (/^file:\/\//i.test(candidate)) {
        const localFilePath = trySafeFileURLToPath(candidate);
        if (localFilePath) {
            candidate = localFilePath;
        }
        else {
            // Windows rejects posix-style file:///workspace/... in fileURLToPath; map via URL pathname
            // when it clearly refers to the container workdir (same idea as sandbox-paths).
            let parsed;
            try {
                parsed = new URL(candidate);
            }
            catch {
                return filePath;
            }
            if (parsed.protocol !== "file:") {
                return filePath;
            }
            const host = parsed.hostname.trim().toLowerCase();
            if (host && host !== "localhost") {
                return filePath;
            }
            if (hasEncodedFileUrlSeparator(parsed.pathname)) {
                return filePath;
            }
            let normalizedPathname;
            try {
                normalizedPathname = decodeURIComponent(parsed.pathname).replace(/\\/g, "/");
            }
            catch {
                return filePath;
            }
            candidate = normalizedPathname;
        }
    }
    return candidate;
}
function mapContainerPathToRoot(params) {
    const containerRoot = params.containerRoot?.trim();
    if (!containerRoot) {
        return { filePath: params.filePath, matched: false };
    }
    const normalizedRoot = containerRoot.replace(/\\/g, "/").replace(/\/+$/, "");
    if (!normalizedRoot.startsWith("/") || !normalizedRoot) {
        return { filePath: params.filePath, matched: false };
    }
    const candidate = resolveContainerPathCandidate(params.filePath);
    if (candidate === null) {
        return { filePath: params.filePath, matched: false };
    }
    const normalizedCandidate = path.posix.normalize(candidate.replace(/\\/g, "/"));
    if (normalizedCandidate === normalizedRoot) {
        return { filePath: path.resolve(params.root), matched: true };
    }
    const prefix = `${normalizedRoot}/`;
    if (!normalizedCandidate.startsWith(prefix)) {
        return { filePath: candidate, matched: false };
    }
    const relative = normalizedCandidate.slice(prefix.length);
    if (!relative) {
        return { filePath: path.resolve(params.root), matched: true };
    }
    return {
        filePath: path.resolve(params.root, ...relative.split("/").filter(Boolean)),
        matched: true,
    };
}
/** Resolve a model-supplied file path against the host workspace root. */
function resolveToolPathAgainstWorkspaceRoot(params) {
    const mapped = mapContainerPathToWorkspaceRoot(params);
    const candidate = mapped.startsWith("@") ? mapped.slice(1) : mapped;
    if (isWindowsDrivePath(candidate)) {
        return path.win32.normalize(candidate);
    }
    if (path.isAbsolute(candidate)) {
        return path.resolve(candidate);
    }
    return path.resolve(params.root, candidate || ".");
}
async function readOptionalUtf8File(params) {
    try {
        if (params.sandbox) {
            const stat = await params.sandbox.bridge.stat({
                filePath: params.relativePath,
                cwd: params.sandbox.root,
                signal: params.signal,
            });
            if (!stat) {
                return "";
            }
            const buffer = await params.sandbox.bridge.readFile({
                filePath: params.relativePath,
                cwd: params.sandbox.root,
                signal: params.signal,
            });
            return buffer.toString("utf-8");
        }
        return await fs.readFile(params.absolutePath, "utf-8");
    }
    catch (error) {
        if (error?.code === "ENOENT") {
            return "";
        }
        throw error;
    }
}
async function appendMemoryFlushContent(params) {
    if (!params.sandbox) {
        const root = await fsRoot(params.root);
        await root.append(params.relativePath, params.content, {
            mkdir: true,
            prependNewlineIfNeeded: true,
        });
        return;
    }
    const existing = await readOptionalUtf8File({
        absolutePath: params.absolutePath,
        relativePath: params.relativePath,
        sandbox: params.sandbox,
        signal: params.signal,
    });
    const separator = existing.length > 0 && !existing.endsWith("\n") && !params.content.startsWith("\n") ? "\n" : "";
    const next = `${existing}${separator}${params.content}`;
    if (params.sandbox) {
        const parent = path.posix.dirname(params.relativePath);
        if (parent && parent !== ".") {
            await params.sandbox.bridge.mkdirp({
                filePath: parent,
                cwd: params.sandbox.root,
                signal: params.signal,
            });
        }
        await params.sandbox.bridge.writeFile({
            filePath: params.relativePath,
            cwd: params.sandbox.root,
            data: next,
            mkdir: true,
            signal: params.signal,
        });
        return;
    }
    await fs.mkdir(path.dirname(params.absolutePath), { recursive: true });
    await fs.writeFile(params.absolutePath, next, "utf-8");
}
/** Restrict a write tool to appending memory-flush content to one path. */
export function wrapToolMemoryFlushAppendOnlyWrite(tool, options) {
    const allowedAbsolutePath = path.resolve(options.root, options.relativePath);
    return {
        ...tool,
        description: `${tool.description} During memory flush, this tool may only append to ${options.relativePath}.`,
        execute: async (toolCallId, args, signal, onUpdate) => {
            const record = getToolParamsRecord(args);
            const normalizedRecord = record
                ? await normalizeFileToolPathParamsFromKeys(record, ["path"], options.root, options.sandbox?.bridge)
                : undefined;
            assertRequiredParams(normalizedRecord, REQUIRED_PARAM_GROUPS.write, tool.name);
            const filePath = typeof normalizedRecord?.path === "string" && normalizedRecord.path.trim()
                ? normalizedRecord.path
                : undefined;
            const content = typeof record?.content === "string" ? record.content : undefined;
            if (!filePath || content === undefined) {
                return tool.execute(toolCallId, args, signal, onUpdate);
            }
            const resolvedPath = resolveToolPathAgainstWorkspaceRoot({
                filePath,
                root: options.root,
                containerWorkdir: options.containerWorkdir,
            });
            if (filePath.startsWith("@") || resolvedPath !== allowedAbsolutePath) {
                throw new Error(`Memory flush writes are restricted to ${options.relativePath}; use that path only.`);
            }
            const contentBefore = await readOptionalUtf8File({
                absolutePath: allowedAbsolutePath,
                relativePath: options.relativePath,
                sandbox: options.sandbox,
                signal,
            });
            const separator = contentBefore.length > 0 && !contentBefore.endsWith("\n") && !content.startsWith("\n")
                ? "\n"
                : "";
            const commit = () => appendMemoryFlushContent({
                absolutePath: allowedAbsolutePath,
                root: options.root,
                relativePath: options.relativePath,
                content,
                sandbox: options.sandbox,
                signal,
            });
            if (options.memoryWriteProvenance?.classifies(allowedAbsolutePath)) {
                await options.memoryWriteProvenance.write({
                    absolutePath: allowedAbsolutePath,
                    contentBefore,
                    contentAfter: `${contentBefore}${separator}${content}`,
                    commit,
                });
            }
            else {
                await commit();
            }
            // This wrapper inherits the write tool's output schema, so report only
            // the authoritative `changed`; deriving `created` before append is racy.
            return {
                content: [{ type: "text", text: `Appended content to ${options.relativePath}.` }],
                details: { changed: true },
            };
        },
    };
}
function isSandboxRootEscapeError(error) {
    return error instanceof Error && /^Path escapes sandbox root \(/i.test(error.message);
}
function withWorkspaceSafeTempHint(error) {
    if (!isSandboxRootEscapeError(error)) {
        return error;
    }
    const message = error.message.includes(".openclaw/tmp/")
        ? error.message
        : `${error.message}. Use a relative path under \`.openclaw/tmp/\` inside the workspace for scratch/temp/meta files that file tools need to read or write later.`;
    return new Error(message, { cause: error });
}
async function assertSandboxPathWithinAnyRoot(params) {
    let firstRootEscapeError;
    const seen = new Set();
    for (const [index, candidateRoot] of params.roots.entries()) {
        const trimmedRoot = candidateRoot.trim();
        if (!trimmedRoot) {
            continue;
        }
        const root = path.resolve(trimmedRoot);
        if (seen.has(root)) {
            continue;
        }
        seen.add(root);
        try {
            return await assertSandboxPath({
                filePath: params.filePath,
                cwd: index === 0 ? (params.cwd ?? root) : root,
                root,
            });
        }
        catch (error) {
            if (!isSandboxRootEscapeError(error)) {
                throw error;
            }
            firstRootEscapeError ??= error;
        }
    }
    throw toErrorObject(firstRootEscapeError ?? new Error("Path guard has no configured roots."), "Non-Error thrown");
}
/** Wrap a file tool with workspace guards and optional container path mapping. */
export function wrapToolWorkspaceRootGuardWithOptions(tool, root, options) {
    const pathParamKeys = options?.pathParamKeys && options.pathParamKeys.length > 0 ? options.pathParamKeys : ["path"];
    return {
        ...tool,
        execute: async (toolCallId, args, signal, onUpdate) => {
            const record = getToolParamsRecord(args);
            let normalizedRecord;
            for (const key of pathParamKeys) {
                const rawFilePath = record?.[key];
                if (typeof rawFilePath !== "string" || !rawFilePath.trim()) {
                    continue;
                }
                const filePath = await normalizeFileToolPathParam(rawFilePath, options?.resolutionCwd ?? root, options?.bridge);
                if (!filePath.trim()) {
                    throw malformedXmlArgValuePathError(key);
                }
                if (filePath !== rawFilePath && record) {
                    normalizedRecord ??= { ...record };
                    normalizedRecord[key] = filePath;
                }
                let guardedRoot = root;
                let workspaceMapping;
                let sandboxPath = filePath;
                for (const mount of [...(options?.additionalContainerMounts ?? [])].toSorted((a, b) => b.containerRoot.length - a.containerRoot.length)) {
                    const mountMapping = mapContainerPathToRoot({
                        filePath,
                        root: mount.hostRoot,
                        containerRoot: mount.containerRoot,
                    });
                    if (mountMapping.matched) {
                        guardedRoot = path.resolve(mount.hostRoot);
                        sandboxPath = mountMapping.filePath;
                        break;
                    }
                }
                if (guardedRoot === root) {
                    workspaceMapping = mapContainerPathToRoot({
                        filePath,
                        root,
                        containerRoot: options?.containerWorkdir,
                    });
                    sandboxPath = workspaceMapping.filePath;
                }
                const additionalRoots = guardedRoot === root && !workspaceMapping?.matched
                    ? (options?.additionalRoots ?? [])
                    : [];
                let sandboxResult;
                try {
                    sandboxResult = await assertSandboxPathWithinAnyRoot({
                        cwd: guardedRoot === root && !workspaceMapping?.matched
                            ? options?.resolutionCwd
                            : undefined,
                        filePath: sandboxPath,
                        roots: [guardedRoot, ...additionalRoots],
                    });
                }
                catch (error) {
                    throw withWorkspaceSafeTempHint(error);
                }
                if (options?.normalizeGuardedPathParams && record) {
                    normalizedRecord ??= { ...record };
                    normalizedRecord[key] = sandboxResult.resolved;
                }
            }
            return tool.execute(toolCallId, normalizedRecord ?? args, signal, onUpdate);
        },
    };
}
/** Create a sandbox-backed read tool with OpenClaw result normalization. */
export function createSandboxedReadTool(params) {
    const base = eraseSessionFileTool((params.createTool ?? createReadTool)(params.root, {
        operations: createSandboxReadOperations(params),
        maxBytes: resolveAdaptiveReadMaxBytes(params),
        modelBudget: resolveToolResultBudget(params.modelContextWindowTokens),
        modelHasVision: params.modelHasVision,
    }));
    return createOpenClawReadTool(base, {
        modelContextWindowTokens: params.modelContextWindowTokens,
        imageSanitization: params.imageSanitization,
        cwd: params.root,
        bridge: params.bridge,
    });
}
/** Create a sandbox-backed write tool with required-parameter validation. */
export function createSandboxedWriteTool(params) {
    const base = eraseSessionFileTool((params.createTool ?? createWriteTool)(params.root, {
        operations: createSandboxWriteOperations(params),
    }));
    return wrapToolParamValidation(base, REQUIRED_PARAM_GROUPS.write, params.root, params.bridge);
}
/** Create a sandbox-backed edit tool with required-parameter validation. */
export function createSandboxedEditTool(params) {
    const base = eraseSessionFileTool((params.createTool ?? createEditTool)(params.root, {
        operations: createSandboxEditOperations(params),
    }));
    return wrapToolParamValidation(base, REQUIRED_PARAM_GROUPS.edit, params.root, params.bridge);
}
/** Create a host workspace write tool using guarded filesystem operations. */
export function createHostWorkspaceWriteTool(root, options) {
    const base = eraseSessionFileTool((options?.createTool ?? createWriteTool)(root, {
        operations: createHostWriteOperations(options?.containmentRoot ?? root, options),
    }));
    return wrapToolParamValidation(base, REQUIRED_PARAM_GROUPS.write, root);
}
/** Create a host workspace edit tool using guarded filesystem operations. */
export function createHostWorkspaceEditTool(root, options) {
    const base = eraseSessionFileTool((options?.createTool ?? createEditTool)(root, {
        operations: createHostEditOperations(options?.containmentRoot ?? root, options),
    }));
    return wrapToolParamValidation(base, REQUIRED_PARAM_GROUPS.edit, root);
}
/** Wrap the base read tool with OpenClaw paging, MIME, and image handling. */
export function createOpenClawReadTool(base, options) {
    const modelBudget = resolveToolResultBudget(options?.modelContextWindowTokens);
    return {
        ...base,
        execute: async (toolCallId, params, signal) => {
            const record = getToolParamsRecord(params);
            const normalizedRecord = record
                ? await normalizeFileToolPathParamsFromKeys(record, ["path"], options?.cwd, options?.bridge)
                : undefined;
            assertRequiredParams(normalizedRecord, REQUIRED_PARAM_GROUPS.read, base.name);
            const filePath = typeof normalizedRecord?.path === "string" ? normalizedRecord.path : "<unknown>";
            const dailyMemoryPath = process.platform === "win32" ? filePath.replace(/\\/g, "/") : filePath;
            // Daily journals may not exist yet; let the concrete reader own filesystem errors.
            const implicitlyOptional = normalizedRecord?.optional === undefined &&
                /^(?:\.\/)*memory\/\d{4}-\d{2}-\d{2}\.md$/u.test(dailyMemoryPath);
            const result = await executeReadWithAdaptivePaging({
                base,
                toolCallId,
                args: implicitlyOptional
                    ? { ...normalizedRecord, optional: true }
                    : (normalizedRecord ?? {}),
                signal,
                maxBytes: resolveAdaptiveReadMaxBytes(options),
                modelBudget,
            });
            const strippedDetailsResult = stripReadTruncationContentDetails(result);
            const normalizedResult = await normalizeReadImageResult(strippedDetailsResult, filePath);
            const sanitizedResult = await sanitizeToolResultImages(normalizedResult, `read:${filePath}`, options?.imageSanitization);
            const modelVisibleResult = ENV_FILE_PATH_RE.test(filePath)
                ? { ...sanitizedResult, content: redactSecrets(sanitizedResult.content) }
                : sanitizedResult;
            return normalizeReadResultDetails(modelVisibleResult);
        },
    };
}
/** Serve exact non-filesystem skill locators before workspace path guards run. */
export function wrapReadToolWithSkillContent(tool, skills, options) {
    const cwd = options?.cwd ?? process.cwd();
    const resolveInstructionPath = (filePath) => {
        if (filePath.startsWith("node://")) {
            return filePath;
        }
        const mapped = mapContainerPathToWorkspaceRoot({
            filePath,
            root: cwd,
            containerWorkdir: options?.containerWorkdir,
        });
        return resolveToCwd(mapped, cwd);
    };
    const instructionContent = new Map((options?.instructionPaths ?? []).map((filePath) => [
        resolveInstructionPath(filePath),
        undefined,
    ]));
    for (const skill of skills ?? []) {
        instructionContent.set(resolveInstructionPath(skill.filePath), skill.filePath.startsWith("node://") ? skill.readContent : undefined);
    }
    if (instructionContent.size === 0) {
        return tool;
    }
    const instructionDeliveryCache = options?.instructionDeliveryCache;
    const alreadyDeliveredResult = () => {
        const text = "Skill instructions were already served whole earlier in the current model context. Reuse that content; the full document will be served again if compaction removes it.";
        return {
            content: [{ type: "text", text }],
            details: { kind: "text", content: text },
        };
    };
    const readContent = (filePath) => {
        const content = instructionContent.get(filePath);
        if (content === undefined) {
            throw Object.assign(new Error(`Virtual skill file not found: ${filePath}`), {
                code: "ENOENT",
            });
        }
        return content;
    };
    let virtualRead;
    return {
        ...tool,
        execute: async (toolCallId, args, signal, onUpdate) => {
            const record = getToolParamsRecord(args);
            const rawPath = record?.path;
            const normalizedPath = typeof rawPath === "string" ? normalizeFileToolPathParam(rawPath) : undefined;
            const instructionPath = normalizedPath ? resolveInstructionPath(normalizedPath) : undefined;
            if (!normalizedPath || !instructionPath || !instructionContent.has(instructionPath)) {
                return tool.execute(toolCallId, args, signal, onUpdate);
            }
            for (;;) {
                const priorDelivery = instructionDeliveryCache?.get(instructionPath);
                if (!priorDelivery) {
                    break;
                }
                const delivered = await priorDelivery;
                if (instructionDeliveryCache?.get(instructionPath) !== priorDelivery) {
                    continue;
                }
                if (delivered) {
                    return alreadyDeliveredResult();
                }
                instructionDeliveryCache?.delete(instructionPath);
            }
            let settleDelivery = (_delivered) => undefined;
            let delivery;
            if (instructionDeliveryCache) {
                delivery = new Promise((resolve) => {
                    settleDelivery = resolve;
                });
                // The resolved promise covers sequential and concurrent reads without
                // changing prior transcript bytes. The compaction owner clears it.
                instructionDeliveryCache.set(instructionPath, delivery);
            }
            const resetDelivery = () => {
                settleDelivery(false);
                if (delivery && instructionDeliveryCache?.get(instructionPath) === delivery) {
                    instructionDeliveryCache.delete(instructionPath);
                }
            };
            const instructionTool = typeof instructionContent.get(instructionPath) === "string"
                ? (virtualRead ??= createOpenClawReadTool(eraseSessionFileTool(createReadTool("/", {
                    maxBytes: resolveAdaptiveReadMaxBytes(options),
                    modelBudget: resolveToolResultBudget(options?.modelContextWindowTokens),
                    operations: {
                        resolvePath: (filePath) => filePath,
                        access: async (filePath) => void readContent(filePath),
                        readFile: async (filePath) => Buffer.from(readContent(filePath), "utf8"),
                    },
                })), options))
                : tool;
            // Skill instructions are served whole. Some models still send paging arguments,
            // so windows are dropped rather than rejected.
            const instructionArgs = { ...record, path: normalizedPath };
            for (const key of ["offset", "limit", "cursor"]) {
                delete instructionArgs[key];
            }
            try {
                const result = await instructionTool.execute(toolCallId, instructionArgs, signal, onUpdate);
                const details = result.details;
                const detailsKind = details &&
                    typeof details === "object" &&
                    "kind" in details &&
                    typeof details.kind === "string"
                    ? details.kind
                    : undefined;
                if (detailsKind === "truncated") {
                    resetDelivery();
                    const text = "Skill instructions cannot be partially served: the whole document exceeds this call's read or model-context budget. Ask the operator to reduce the document or increase the model context.";
                    return {
                        content: [{ type: "text", text }],
                        details: { kind: "text", content: text },
                    };
                }
                if (detailsKind !== "text") {
                    resetDelivery();
                    return result;
                }
                settleDelivery(true);
                return result;
            }
            catch (error) {
                resetDelivery();
                throw error;
            }
        },
    };
}
function createSandboxReadOperations(params) {
    return {
        resolveQueueKey: (absolutePath, signal) => resolveSandboxFileQueueKey(params, absolutePath, signal),
        resolvePath: (filePath) => {
            const normalizedMediaSource = normalizeMediaReferenceSource(filePath);
            if (classifyMediaReferenceSource(normalizedMediaSource).isMediaStoreUrl) {
                return resolveMediaReferenceSandboxPath(normalizedMediaSource, "media/inbound").resolved;
            }
            return resolveContainerPathCandidate(filePath) ?? filePath;
        },
        decodeText: ({ buffer, absolutePath }) => params.bridge.resolvePath({ filePath: absolutePath, cwd: params.root }).hostPath
            ? decodeWindowsTextFileBuffer({ buffer })
            : buffer.toString("utf8"),
        readFile: (absolutePath) => params.bridge.readFile({ filePath: absolutePath, cwd: params.root }),
        access: (absolutePath) => assertSandboxFileExists(params, absolutePath),
        detectImageMimeType: async (absolutePath, buffer) => {
            const mime = await detectMime({ buffer, filePath: absolutePath });
            return mime?.startsWith("image/") ? mime : undefined;
        },
    };
}
function createSandboxWriteOperations(params) {
    return withMemoryWriteProvenance({
        resolveQueueKey: (absolutePath, signal) => resolveSandboxFileQueueKey(params, absolutePath, signal),
        mkdir: async (dir) => {
            await params.bridge.mkdirp({ filePath: dir, cwd: params.root });
        },
        writeFile: async (absolutePath, content) => {
            await params.bridge.writeFile({ filePath: absolutePath, cwd: params.root, data: content });
        },
        readFile: (absolutePath) => params.bridge.readFile({ filePath: absolutePath, cwd: params.root }),
        statFile: (absolutePath) => params.bridge.stat({ filePath: absolutePath, cwd: params.root }),
    }, params.memoryWriteProvenance);
}
function createSandboxEditOperations(params) {
    return withMemoryWriteProvenance({
        resolveQueueKey: (absolutePath, signal) => resolveSandboxFileQueueKey(params, absolutePath, signal),
        readFile: (absolutePath) => params.bridge.readFile({ filePath: absolutePath, cwd: params.root }),
        writeFile: (absolutePath, content) => params.bridge.writeFile({ filePath: absolutePath, cwd: params.root, data: content }),
        statFile: (absolutePath) => params.bridge.stat({ filePath: absolutePath, cwd: params.root }),
        access: (absolutePath) => assertSandboxFileExists(params, absolutePath),
    }, params.memoryWriteProvenance);
}
async function resolveSandboxFileQueueKey(params, absolutePath, signal) {
    return await resolveSandboxFileMutationQueueKey({
        bridge: params.bridge,
        root: params.root,
        filePath: absolutePath,
        cwd: params.root,
        signal,
    });
}
async function assertSandboxFileExists(params, absolutePath) {
    const stat = await params.bridge.stat({ filePath: absolutePath, cwd: params.root });
    if (!stat) {
        throw createFsAccessError("ENOENT", absolutePath);
    }
    if (stat.type === "directory") {
        throw createFsAccessError("EISDIR", absolutePath);
    }
}
function resolveHostPath(filePath) {
    return path.resolve(expandOsHomePrefix(filePath));
}
async function statHostFile(absolutePath) {
    try {
        const stat = await fs.stat(absolutePath);
        return {
            type: stat.isFile() ? "file" : stat.isDirectory() ? "directory" : "other",
            size: stat.size,
            mtimeMs: stat.mtimeMs,
        };
    }
    catch (error) {
        if (error &&
            typeof error === "object" &&
            "code" in error &&
            error.code === "ENOENT") {
            return null;
        }
        throw error;
    }
}
async function writeWorkspaceFile(root, getRoot, absolutePath, content) {
    // Validate the path before starting the fs-safe root: call getRoot() (which opens the
    // root dir, rejecting if the workspace is missing) only after toCanonicalRelativeWorkspacePath
    // succeeds. Eagerly starting it would orphan a rejecting root promise as an unhandled
    // rejection when validation fails first — the readFile/access paths already defer the same way.
    const relative = await toCanonicalRelativeWorkspacePath(root, absolutePath);
    // fs-safe 0.5.2 atomically replaces a final symlink on write. The workspace
    // contract rejects symlink write targets so the link and its target survive.
    const rootReal = await fs.realpath(root);
    const targetStat = await fs.lstat(path.resolve(rootReal, relative)).catch(() => undefined);
    if (targetStat?.isSymbolicLink()) {
        throw new FsSafeError("symlink", `refusing to write to symlink: ${absolutePath}`);
    }
    await (await getRoot()).write(relative, content, { mkdir: true });
}
function createHostWriteOperations(root, options) {
    const workspaceOnly = options?.workspaceOnly ?? false;
    if (!workspaceOnly) {
        // When workspaceOnly is false, allow writes anywhere on the host
        return withMemoryWriteProvenance({
            mkdir: async (dir) => {
                const resolved = resolveHostPath(dir);
                await fs.mkdir(resolved, { recursive: true });
            },
            writeFile: writeHostFile,
            readFile: async (absolutePath) => fs.readFile(path.resolve(expandOsHomePrefix(absolutePath))),
            statFile: (absolutePath) => statHostFile(path.resolve(expandOsHomePrefix(absolutePath))),
        }, options?.memoryWriteProvenance);
    }
    // When workspaceOnly is true, enforce workspace boundary. Resolve the fs-safe
    // root lazily on first use: constructing the tool (e.g. doctor projecting tool
    // schemas) must not open an fs handle, and a missing workspace dir must not
    // orphan a rejecting promise as "Unhandled promise rejection: root dir not found".
    let rootPromise;
    const getRoot = () => (rootPromise ??= fsRoot(root));
    return withMemoryWriteProvenance({
        mkdir: async (dir) => {
            const relative = toRelativeWorkspacePath(root, dir, { allowRoot: true });
            const resolved = relative ? path.resolve(root, relative) : path.resolve(root);
            await assertSandboxPath({ filePath: resolved, cwd: root, root });
            await fs.mkdir(resolved, { recursive: true });
        },
        writeFile: (absolutePath, content) => writeWorkspaceFile(root, getRoot, absolutePath, content),
        readFile: async (absolutePath) => {
            // Canonicalize symlink parents like the write path: fs-safe 0.5.2
            // rejects intermediate symlinks by default, but in-workspace symlink
            // parents are part of the workspace contract.
            const relative = await toCanonicalRelativeWorkspacePath(root, absolutePath);
            return (await (await getRoot()).read(relative)).buffer;
        },
        statFile: async (absolutePath) => {
            const relative = toRelativeWorkspacePath(root, absolutePath);
            return statHostFile(path.resolve(root, relative));
        },
    }, options?.memoryWriteProvenance);
}
function createHostEditOperations(root, options) {
    const workspaceOnly = options?.workspaceOnly ?? false;
    if (!workspaceOnly) {
        // When workspaceOnly is false, allow edits anywhere on the host
        return withMemoryWriteProvenance({
            readFile: async (absolutePath) => {
                return await fs.readFile(resolveHostPath(absolutePath));
            },
            writeFile: writeHostFile,
            statFile: (absolutePath) => statHostFile(resolveHostPath(absolutePath)),
            access: async (absolutePath) => {
                await fs.access(resolveHostPath(absolutePath));
            },
        }, options?.memoryWriteProvenance);
    }
    // When workspaceOnly is true, enforce workspace boundary. Resolve the fs-safe
    // root lazily on first use: constructing the tool (e.g. doctor projecting tool
    // schemas) must not open an fs handle, and a missing workspace dir must not
    // orphan a rejecting promise as "Unhandled promise rejection: root dir not found".
    let rootPromise;
    const getRoot = () => (rootPromise ??= fsRoot(root));
    return withMemoryWriteProvenance({
        readFile: async (absolutePath) => {
            // Canonicalize symlink parents like the write path: fs-safe 0.5.2
            // rejects intermediate symlinks by default, but in-workspace symlink
            // parents are part of the workspace contract.
            const relative = await toCanonicalRelativeWorkspacePath(root, absolutePath);
            const safeRead = await (await getRoot()).read(relative);
            return safeRead.buffer;
        },
        writeFile: (absolutePath, content) => writeWorkspaceFile(root, getRoot, absolutePath, content),
        statFile: async (absolutePath) => {
            const relative = toRelativeWorkspacePath(root, absolutePath);
            return statHostFile(path.resolve(root, relative));
        },
        access: async (absolutePath) => {
            let relative;
            try {
                // Canonicalized like readFile so in-workspace symlink parents pass.
                relative = await toCanonicalRelativeWorkspacePath(root, absolutePath);
            }
            catch {
                // Path escapes workspace root.  Don't throw here – the upstream
                // library replaces any `access` error with a misleading "File not
                // found" message.  By returning silently the subsequent `readFile`
                // call will throw the same "Path escapes workspace root" error
                // through a code-path that propagates the original message.
                return;
            }
            try {
                const opened = await (await getRoot()).open(relative);
                await opened.handle.close().catch(() => { });
            }
            catch (error) {
                if (error instanceof FsSafeError && error.code === "not-found") {
                    throw createFsAccessError("ENOENT", absolutePath);
                }
                if (error instanceof FsSafeError && error.code === "outside-workspace") {
                    // Don't throw here – see the comment above about the upstream
                    // library swallowing access errors as "File not found".
                    return;
                }
                throw error;
            }
        },
    }, options?.memoryWriteProvenance);
}
async function toCanonicalRelativeWorkspacePath(root, absolutePath) {
    const lexicalRelative = toRelativeWorkspacePath(root, absolutePath);
    const lexicalPath = path.resolve(root, lexicalRelative);
    const parentPath = path.dirname(lexicalPath);
    const [rootReal, canonicalParentPath] = await Promise.all([
        fs.realpath(root),
        canonicalPathFromExistingAncestor(parentPath),
    ]);
    const canonicalPath = path.join(canonicalParentPath, path.basename(lexicalPath));
    return toRelativeWorkspacePath(rootReal, canonicalPath);
}
function createFsAccessError(code, filePath) {
    const error = new Error(`Sandbox FS error (${code}): ${filePath}`);
    error.code = code;
    return error;
}
/* oxlint-disable max-lines -- TODO: split this grandfathered oversized file. */
