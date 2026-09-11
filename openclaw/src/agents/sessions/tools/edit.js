/**
 * Built-in edit session tool.
 *
 * Applies exact targeted replacements with queued file mutation, diff previews, and TUI renderers.
 */
import { constants } from "node:fs";
import { access as fsAccess, readFile as fsReadFile, stat as fsStat, writeFile as fsWriteFile, } from "node:fs/promises";
import { Box, Container, Spacer, Text } from "@earendil-works/pi-tui";
import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
import { Type } from "typebox";
import { normalizeToLF } from "../../line-endings.js";
import { renderDiff } from "../../modes/interactive/components/diff.js";
import { textResult } from "../../tools/common.js";
import { decodeUtf8File } from "../../utf8-file.js";
import { applyEditsPreservingLineEndings, computeEditsDiff, EditNoChangeError, generateDiffString, generateUnifiedPatch, splitNoOpEdits, stripBom, validateNoOpEditTargets, } from "./edit-diff.js";
import { resolveFileMutationQueueKey, withFileMutationQueueKeyResolution, } from "./file-mutation-queue.js";
import { verifyPersistedUtf8File } from "./file-write-verification.js";
import { resolveToCwd } from "./path-utils.js";
import { invalidArgText, shortenPath, str } from "./render-utils.js";
import { wrapToolDefinition } from "./tool-definition-wrapper.js";
const replaceEditSchema = Type.Object({
    oldText: Type.String({
        description: "Exact original text; unique and non-overlapping in this call.",
    }),
    newText: Type.String({
        description: "Replacement text.",
    }),
}, {});
const editSchema = Type.Object({
    path: Type.String({
        description: "File path; relative/absolute.",
    }),
    edits: Type.Array(replaceEditSchema, {
        description: "Targeted replacements against original file; no overlap/nesting. Merge nearby changes.",
    }),
}, {});
const EditToolOutputSchema = Type.Union([
    Type.Object({ changed: Type.Literal(false) }, { additionalProperties: false }),
    Type.Object({
        changed: Type.Literal(true),
        diff: Type.String(),
        patch: Type.String(),
        firstChangedLine: Type.Optional(Type.Integer({ minimum: 1 })),
    }, { additionalProperties: false }),
]);
const EDIT_MISMATCH_MESSAGE = "Could not find the exact text in";
const EDIT_MISMATCH_HINT_LIMIT = 800;
const defaultEditOperations = {
    readFile: (path) => fsReadFile(path),
    writeFile: (path, content) => fsWriteFile(path, content, "utf-8"),
    statFile: async (path) => {
        try {
            const stat = await fsStat(path);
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
    },
    access: (path) => fsAccess(path, constants.R_OK | constants.W_OK),
};
function prepareEditArguments(input) {
    if (!input || typeof input !== "object") {
        return input;
    }
    const args = { ...input };
    // Some models (Opus 4.6, GLM-5.1) send edits as a JSON string instead of an array
    if (typeof args.edits === "string") {
        try {
            const parsed = JSON.parse(args.edits);
            if (Array.isArray(parsed)) {
                args.edits = parsed;
            }
        }
        catch { }
    }
    const legacy = args;
    if (typeof legacy.oldText === "string" && typeof legacy.newText === "string") {
        const edits = Array.isArray(legacy.edits) ? [...legacy.edits] : [];
        edits.push({ oldText: legacy.oldText, newText: legacy.newText });
        args.edits = edits;
    }
    const edits = Array.isArray(args.edits)
        ? args.edits.map((edit) => {
            if (!edit || typeof edit !== "object" || Array.isArray(edit)) {
                return edit;
            }
            const candidate = edit;
            return { oldText: candidate.oldText, newText: candidate.newText };
        })
        : args.edits;
    // Keep the strict provider schema while tolerating model-added metadata.
    return { path: args.path, edits };
}
function validateEditInput(input) {
    if (!Array.isArray(input.edits) || input.edits.length === 0) {
        throw new Error("Edit tool input is invalid. edits must contain at least one replacement.");
    }
    return { path: input.path, edits: input.edits };
}
function appendMismatchHint(error, currentContent) {
    const snippet = currentContent.length <= EDIT_MISMATCH_HINT_LIMIT
        ? currentContent
        : `${truncateUtf16Safe(currentContent, EDIT_MISMATCH_HINT_LIMIT)}\n... (truncated)`;
    const enhanced = new Error(`${error.message}\nCurrent file contents:\n${snippet}`, {
        cause: error,
    });
    enhanced.stack = error.stack;
    return enhanced;
}
function createEditCallRenderComponent() {
    return Object.assign(new Box(1, 1, (text) => text), {
        preview: undefined,
        previewArgsKey: undefined,
        previewPending: false,
        settledError: false,
    });
}
function getEditCallRenderComponent(state, lastComponent) {
    if (lastComponent instanceof Box) {
        const component = lastComponent;
        state.callComponent = component;
        return component;
    }
    if (state.callComponent) {
        return state.callComponent;
    }
    const component = createEditCallRenderComponent();
    state.callComponent = component;
    return component;
}
function getRenderablePreviewInput(args) {
    if (!args) {
        return null;
    }
    const path = typeof args.path === "string"
        ? args.path
        : typeof args.file_path === "string"
            ? args.file_path
            : null;
    if (!path) {
        return null;
    }
    if (Array.isArray(args.edits) &&
        args.edits.length > 0 &&
        args.edits.every((edit) => typeof edit?.oldText === "string" && typeof edit?.newText === "string")) {
        return { path, edits: args.edits };
    }
    if (typeof args.oldText === "string" && typeof args.newText === "string") {
        return { path, edits: [{ oldText: args.oldText, newText: args.newText }] };
    }
    return null;
}
function formatEditCall(args, theme) {
    const invalidArg = invalidArgText(theme);
    const rawPath = str(args?.file_path ?? args?.path);
    const path = rawPath !== null ? shortenPath(rawPath) : null;
    const pathDisplay = path === null ? invalidArg : path ? theme.fg("accent", path) : theme.fg("toolOutput", "...");
    return `${theme.fg("toolTitle", theme.bold("edit"))} ${pathDisplay}`;
}
function formatEditResult(preview, result, theme, isError) {
    const previewDiff = preview && !("error" in preview) ? preview.diff : undefined;
    const previewError = preview && "error" in preview ? preview.error : undefined;
    if (isError) {
        const errorText = result.content
            .filter((c) => c.type === "text")
            .map((c) => c.text || "")
            .join("\n");
        if (!errorText || errorText === previewError) {
            return undefined;
        }
        return theme.fg("error", errorText);
    }
    const resultDiff = result.details?.changed === true ? result.details.diff : undefined;
    if (resultDiff && resultDiff !== previewDiff) {
        return renderDiff(resultDiff);
    }
    return undefined;
}
function getEditHeaderBg(preview, settledError, theme) {
    if (preview) {
        if ("error" in preview) {
            return (text) => theme.bg("toolErrorBg", text);
        }
        return (text) => theme.bg("toolSuccessBg", text);
    }
    if (settledError) {
        return (text) => theme.bg("toolErrorBg", text);
    }
    return (text) => theme.bg("toolPendingBg", text);
}
function buildEditCallComponent(component, args, theme) {
    component.setBgFn(getEditHeaderBg(component.preview, component.settledError, theme));
    component.clear();
    component.addChild(new Text(formatEditCall(args, theme), 0, 0));
    if (!component.preview) {
        return component;
    }
    const body = "error" in component.preview
        ? theme.fg("error", component.preview.error)
        : renderDiff(component.preview.diff);
    component.addChild(new Spacer(1));
    component.addChild(new Text(body, 0, 0));
    return component;
}
function setEditPreview(component, preview, argsKey) {
    const current = component.preview;
    const changed = current === undefined ||
        ("error" in current && "error" in preview
            ? current.error !== preview.error
            : "error" in current !== "error" in preview) ||
        (!("error" in current) &&
            !("error" in preview) &&
            (current.diff !== preview.diff || current.firstChangedLine !== preview.firstChangedLine));
    component.preview = preview;
    component.previewArgsKey = argsKey;
    component.previewPending = false;
    return changed;
}
export function createEditToolDefinition(cwd, options) {
    const ops = options?.operations ?? defaultEditOperations;
    return {
        name: "edit",
        label: "edit",
        description: "Exact single-file replacements. oldText unique/non-overlapping against original. Merge nearby changes; omit large unchanged spans.",
        promptSnippet: "Exact file edits; multiple disjoint edits per call",
        promptGuidelines: [
            "oldText must match exactly",
            "Multiple disjoint locations: one call, multiple edits[]",
            "Match original file; no overlap/nesting; merge nearby",
            "oldText minimal but unique; no padding",
        ],
        parameters: editSchema,
        outputSchema: EditToolOutputSchema,
        renderShell: "self",
        prepareArguments: prepareEditArguments,
        async execute(toolCallId, input, signal, onUpdate, ctx) {
            void toolCallId;
            void onUpdate;
            void ctx;
            const { path, edits: originalEdits } = validateEditInput(input);
            const absolutePath = resolveToCwd(path, cwd);
            const queueKey = resolveFileMutationQueueKey(absolutePath, ops.resolveQueueKey, signal);
            return withFileMutationQueueKeyResolution(queueKey, async () => {
                if (signal?.aborted) {
                    throw new Error("Operation aborted");
                }
                let realEdits = [];
                let expectedContent;
                try {
                    await ops.access(absolutePath);
                }
                catch (error) {
                    const errorMessage = error instanceof Error && "code" in error
                        ? `Error code: ${String(error.code)}`
                        : String(error);
                    throw new Error(`Could not edit file: ${path}. ${errorMessage}.`, {
                        cause: error,
                    });
                }
                const buffer = await ops.readFile(absolutePath);
                const rawContent = decodeUtf8File(buffer, absolutePath);
                try {
                    if (signal?.aborted) {
                        throw new Error("Operation aborted");
                    }
                    const { bom, text: content } = stripBom(rawContent);
                    const normalizedContent = normalizeToLF(content);
                    const editSets = splitNoOpEdits(normalizedContent, originalEdits, path);
                    const noOpEdits = editSets.noOpEdits;
                    realEdits = editSets.realEdits;
                    validateNoOpEditTargets(normalizedContent, noOpEdits, realEdits, path);
                    if (realEdits.length === 0) {
                        return {
                            ...textResult(`No changes made to ${path}. The replacement text is identical to the original.`, { changed: false }),
                            terminate: true,
                        };
                    }
                    const { baseContent, newContent, finalContent } = applyEditsPreservingLineEndings(content, realEdits, path);
                    expectedContent = bom + finalContent;
                    await ops.writeFile(absolutePath, expectedContent);
                    if (signal?.aborted) {
                        throw new Error("Operation aborted");
                    }
                    if (!(await verifyPersistedUtf8File(absolutePath, expectedContent, ops))) {
                        throw new Error(`Edit verification failed for ${path}: the persisted regular file does not match the requested content. Inspect the target and retry.`);
                    }
                    const diffResult = generateDiffString(baseContent, newContent);
                    const patch = generateUnifiedPatch(path, baseContent, newContent);
                    return {
                        content: [
                            {
                                type: "text",
                                text: `Successfully replaced ${realEdits.length} block(s) in ${path}.`,
                            },
                        ],
                        details: {
                            changed: true,
                            diff: diffResult.diff,
                            patch,
                            ...(diffResult.firstChangedLine === undefined
                                ? {}
                                : { firstChangedLine: diffResult.firstChangedLine }),
                        },
                    };
                }
                catch (error) {
                    const normalizedError = error instanceof Error ? error : new Error(String(error));
                    const currentContent = await ops
                        .readFile(absolutePath)
                        .then((current) => current.toString("utf-8"))
                        .catch(() => rawContent);
                    if (expectedContent !== undefined &&
                        (await verifyPersistedUtf8File(absolutePath, expectedContent, ops))) {
                        return {
                            content: [
                                {
                                    type: "text",
                                    text: `Successfully replaced ${realEdits.length} block(s) in ${path}.`,
                                },
                            ],
                            details: { changed: true, diff: "", patch: "" },
                        };
                    }
                    if (normalizedError.message.includes(EDIT_MISMATCH_MESSAGE)) {
                        throw appendMismatchHint(normalizedError, currentContent);
                    }
                    // Terminal no-op: the edit matched but produced identical content.
                    if (normalizedError instanceof EditNoChangeError) {
                        return {
                            ...textResult(`No changes made to ${path}. The replacement produced identical content.`, { changed: false }),
                            terminate: true,
                        };
                    }
                    throw normalizedError;
                }
            });
        },
        renderCall(args, theme, context) {
            const component = getEditCallRenderComponent(context.state, context.lastComponent);
            const previewInput = getRenderablePreviewInput(args);
            const argsKey = previewInput
                ? JSON.stringify({ path: previewInput.path, edits: previewInput.edits })
                : undefined;
            if (component.previewArgsKey !== argsKey) {
                component.preview = undefined;
                component.previewArgsKey = argsKey;
                component.previewPending = false;
                component.settledError = false;
            }
            if (context.argsComplete && previewInput && !component.preview && !component.previewPending) {
                component.previewPending = true;
                const requestKey = argsKey;
                void computeEditsDiff(previewInput.path, previewInput.edits, context.cwd, ops).then((preview) => {
                    if (component.previewArgsKey === requestKey) {
                        setEditPreview(component, preview, requestKey);
                        context.invalidate();
                    }
                });
            }
            return buildEditCallComponent(component, args, theme);
        },
        renderResult(result, optionsLocal, theme, context) {
            void optionsLocal;
            const callComponent = context.state.callComponent;
            const previewInput = getRenderablePreviewInput(context.args);
            const argsKey = previewInput
                ? JSON.stringify({ path: previewInput.path, edits: previewInput.edits })
                : undefined;
            const typedResult = result;
            const resultDiff = !context.isError && typedResult.details?.changed === true
                ? typedResult.details.diff
                : undefined;
            let changed = false;
            if (callComponent) {
                if (typeof resultDiff === "string") {
                    changed =
                        setEditPreview(callComponent, {
                            diff: resultDiff,
                            firstChangedLine: typedResult.details?.changed === true
                                ? typedResult.details.firstChangedLine
                                : undefined,
                        }, argsKey) || changed;
                }
                if (callComponent.settledError !== context.isError) {
                    callComponent.settledError = context.isError;
                    changed = true;
                }
                if (changed) {
                    buildEditCallComponent(callComponent, context.args, theme);
                }
            }
            const output = formatEditResult(callComponent?.preview, typedResult, theme, context.isError);
            const component = context.lastComponent ?? new Container();
            component.clear();
            if (!output) {
                return component;
            }
            component.addChild(new Spacer(1));
            component.addChild(new Text(output, 1, 0));
            return component;
        },
    };
}
export function createEditTool(cwd, options) {
    return wrapToolDefinition(createEditToolDefinition(cwd, options));
}
