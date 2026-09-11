/**
 * Built-in ls session tool.
 *
 * Lists directory entries through local or injected operations with bounded output rendering.
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import nodePath from "node:path";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { toErrorObject } from "../../../infra/errors.js";
import { normalizePositiveLimit } from "./limits.js";
import { resolveToCwd } from "./path-utils.js";
import { appendSessionToolTruncationWarning, formatSessionToolOutput, invalidArgText, shortenPath, str, } from "./render-utils.js";
import { wrapToolDefinition } from "./tool-definition-wrapper.js";
import { DEFAULT_MAX_BYTES, formatSize, truncateHead } from "./truncate.js";
const lsSchema = Type.Object({
    path: Type.Optional(Type.String({ description: "Directory; default cwd." })),
    limit: Type.Optional(Type.Number({ description: "Max entries; default 500." })),
});
const DEFAULT_LIMIT = 500;
const defaultLsOperations = {
    exists: existsSync,
    stat: statSync,
    readdir: readdirSync,
};
function formatLsCall(args, theme) {
    const rawPath = str(args?.path);
    const path = rawPath !== null ? shortenPath(rawPath || ".") : null;
    const limit = args?.limit;
    const invalidArg = invalidArgText(theme);
    let text = `${theme.fg("toolTitle", theme.bold("ls"))} ${path === null ? invalidArg : theme.fg("accent", path)}`;
    if (limit !== undefined) {
        text += theme.fg("toolOutput", ` (limit ${limit})`);
    }
    return text;
}
function formatLsResult(result, options, theme, showImages) {
    const entryLimit = result.details?.entryLimitReached;
    return appendSessionToolTruncationWarning(formatSessionToolOutput(result, options, theme, showImages, 20), theme, {
        limit: entryLimit ? { count: entryLimit, noun: "entries" } : undefined,
        truncation: result.details?.truncation,
    });
}
export function createLsToolDefinition(cwd, options) {
    const ops = options?.operations ?? defaultLsOperations;
    return {
        name: "ls",
        label: "ls",
        description: `List dir alphabetically; / marks dirs; includes dotfiles. Caps ${DEFAULT_LIMIT} entries/${DEFAULT_MAX_BYTES / 1024}KB.`,
        promptSnippet: "List directory contents",
        parameters: lsSchema,
        async execute(toolCallId, { path, limit }, signal, onUpdate, ctx) {
            void toolCallId;
            void onUpdate;
            void ctx;
            if (signal?.aborted) {
                throw new Error("Operation aborted");
            }
            const runListing = async () => {
                try {
                    const dirPath = resolveToCwd(path || ".", cwd);
                    const effectiveLimit = normalizePositiveLimit(limit, DEFAULT_LIMIT);
                    // Check if path exists.
                    if (!(await ops.exists(dirPath))) {
                        throw new Error(`Path not found: ${dirPath}`);
                    }
                    // Check if path is a directory.
                    const stat = await ops.stat(dirPath);
                    if (!stat.isDirectory()) {
                        throw new Error(`Not a directory: ${dirPath}`);
                    }
                    // Read directory entries.
                    let entries;
                    try {
                        entries = await ops.readdir(dirPath);
                    }
                    catch (error) {
                        const message = error instanceof Error ? error.message : String(error);
                        throw new Error(`Cannot read directory: ${message}`, { cause: error });
                    }
                    // Sort alphabetically, case-insensitive.
                    entries.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
                    // Format entries with directory indicators.
                    const results = [];
                    let entryLimitReached = false;
                    for (const entry of entries) {
                        if (results.length >= effectiveLimit) {
                            entryLimitReached = true;
                            break;
                        }
                        const fullPath = nodePath.join(dirPath, entry);
                        let suffix = "";
                        try {
                            const entryStat = await ops.stat(fullPath);
                            if (entryStat.isDirectory()) {
                                suffix = "/";
                            }
                        }
                        catch {
                            // Directory metadata is optional; keep names even when a symlink target is missing.
                        }
                        results.push(entry + suffix);
                    }
                    if (results.length === 0) {
                        return {
                            content: [{ type: "text", text: "(empty directory)" }],
                            details: undefined,
                        };
                    }
                    const rawOutput = results.join("\n");
                    // Apply byte truncation. There is no separate line limit because entry count is already capped.
                    const truncation = truncateHead(rawOutput, { maxLines: Number.MAX_SAFE_INTEGER });
                    let output = truncation.content;
                    const details = {};
                    // Build actionable notices for truncation and entry limits.
                    const notices = [];
                    if (entryLimitReached) {
                        notices.push(`${effectiveLimit} entries limit reached. Use limit=${effectiveLimit * 2} for more`);
                        details.entryLimitReached = effectiveLimit;
                    }
                    if (truncation.truncated) {
                        notices.push(`${formatSize(DEFAULT_MAX_BYTES)} limit reached`);
                        details.truncation = truncation;
                    }
                    if (notices.length > 0) {
                        output += `\n\n[${notices.join(". ")}]`;
                    }
                    return {
                        content: [{ type: "text", text: output }],
                        details: Object.keys(details).length > 0 ? details : undefined,
                    };
                }
                catch (e) {
                    throw toErrorObject(e, "Non-Error rejection");
                }
            };
            if (!signal) {
                return await runListing();
            }
            // Race the listing with cancellation, but always detach the listener when either wins.
            let onAbort;
            const abortPromise = new Promise((_resolve, reject) => {
                onAbort = () => reject(new Error("Operation aborted"));
                signal.addEventListener("abort", onAbort, { once: true });
                if (signal.aborted) {
                    onAbort();
                }
            });
            try {
                return await Promise.race([runListing(), abortPromise]);
            }
            finally {
                if (onAbort) {
                    signal.removeEventListener("abort", onAbort);
                }
            }
        },
        renderCall(args, theme, context) {
            const text = context.lastComponent ?? new Text("", 0, 0);
            text.setText(formatLsCall(args, theme));
            return text;
        },
        renderResult(result, optionsLocal, theme, context) {
            const text = context.lastComponent ?? new Text("", 0, 0);
            text.setText(formatLsResult(result, optionsLocal, theme, context.showImages));
            return text;
        },
    };
}
export function createLsTool(cwd, options) {
    return wrapToolDefinition(createLsToolDefinition(cwd, options));
}
