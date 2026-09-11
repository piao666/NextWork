// Interactive payload helpers normalize structured interactive UI payloads.
import { asOptionalRecord as toRecord } from "@openclaw/normalization-core/record-coerce";
import { normalizeOptionalLowercaseString, normalizeOptionalString, } from "@openclaw/normalization-core/string-coerce";
import { isWellFormedApprovalId } from "../../packages/gateway-protocol/src/schema/approval-id.js";
const PRESENTATION_FALLBACK_CONTINUATION = Symbol.for("openclaw.presentation.fallback-continuation");
export function resolveMessagePresentationActionValue(action) {
    if (action?.type === "command") {
        return action.command;
    }
    if (action?.type === "callback") {
        return action.value;
    }
    return undefined;
}
export function resolveMessagePresentationControlValue(control) {
    if (control.action !== undefined) {
        const action = normalizePresentationAction(control.action);
        return action ? resolveMessagePresentationActionValue(action) : undefined;
    }
    return control.value;
}
export function resolveMessagePresentationButtonAction(button, options) {
    if (button.action !== undefined) {
        const action = normalizePresentationAction(button.action);
        return action?.type === "model-picker" && options?.modelPicker !== true ? undefined : action;
    }
    if (button.url) {
        return { type: "url", url: button.url };
    }
    const webAppUrl = button.webApp?.url ?? button.web_app?.url;
    if (webAppUrl) {
        return { type: "web-app", url: webAppUrl };
    }
    return button.value ? { type: "callback", value: button.value } : undefined;
}
export function resolveMessagePresentationOptionAction(option, options) {
    if (option.action !== undefined) {
        const action = normalizePresentationAction(option.action);
        if (action?.type === "model-picker" && options?.modelPicker !== true) {
            return undefined;
        }
        return action?.type === "command" ||
            action?.type === "callback" ||
            action?.type === "model-picker"
            ? action
            : undefined;
    }
    return option.value ? { type: "callback", value: option.value } : undefined;
}
export function reduceLegacyInteractiveReply(interactive, initialState, reduce) {
    let state = initialState;
    for (const [index, block] of (interactive?.blocks ?? []).entries()) {
        state = reduce(state, block, index);
    }
    return state;
}
function normalizeButtonStyle(value) {
    const style = normalizeOptionalLowercaseString(value);
    return style === "primary" || style === "secondary" || style === "success" || style === "danger"
        ? style
        : undefined;
}
function normalizePresentationTone(value) {
    const tone = normalizeOptionalLowercaseString(value);
    return tone === "info" ||
        tone === "success" ||
        tone === "warning" ||
        tone === "danger" ||
        tone === "neutral"
        ? tone
        : undefined;
}
const MODEL_PICKER_TOKEN_MAX_LENGTH = 128;
const MODEL_PICKER_TOKEN_PATTERN = /^[A-Za-z0-9_-]+$/u;
function normalizeModelPickerToken(value) {
    const token = normalizeOptionalString(value);
    return token &&
        token.length <= MODEL_PICKER_TOKEN_MAX_LENGTH &&
        MODEL_PICKER_TOKEN_PATTERN.test(token)
        ? token
        : undefined;
}
function normalizeOptionalModelPickerCursor(record) {
    if (record.cursor === undefined) {
        return { valid: true };
    }
    const cursor = normalizeModelPickerToken(record.cursor);
    return cursor ? { valid: true, cursor } : { valid: false };
}
function normalizeModelPickerAction(record) {
    if (record.type !== "model-picker" || record.version !== 1) {
        return undefined;
    }
    const snapshotToken = normalizeModelPickerToken(record.snapshotToken);
    if (!snapshotToken) {
        return undefined;
    }
    const intent = record.intent;
    if (intent === "show-providers" || intent === "show-recents") {
        const cursor = normalizeOptionalModelPickerCursor(record);
        return cursor.valid
            ? {
                type: "model-picker",
                version: 1,
                snapshotToken,
                intent,
                ...(cursor.cursor ? { cursor: cursor.cursor } : {}),
            }
            : undefined;
    }
    if (intent === "show-models") {
        const providerToken = normalizeModelPickerToken(record.providerToken);
        const cursor = normalizeOptionalModelPickerCursor(record);
        return providerToken && cursor.valid
            ? {
                type: "model-picker",
                version: 1,
                snapshotToken,
                intent,
                providerToken,
                ...(cursor.cursor ? { cursor: cursor.cursor } : {}),
            }
            : undefined;
    }
    if (intent === "choose-model") {
        const providerToken = normalizeModelPickerToken(record.providerToken);
        const modelToken = normalizeModelPickerToken(record.modelToken);
        return providerToken && modelToken
            ? { type: "model-picker", version: 1, snapshotToken, intent, providerToken, modelToken }
            : undefined;
    }
    if (intent === "choose-runtime") {
        const providerToken = normalizeModelPickerToken(record.providerToken);
        const modelToken = normalizeModelPickerToken(record.modelToken);
        const runtimeToken = normalizeModelPickerToken(record.runtimeToken);
        return providerToken && modelToken && runtimeToken
            ? {
                type: "model-picker",
                version: 1,
                snapshotToken,
                intent,
                providerToken,
                modelToken,
                runtimeToken,
            }
            : undefined;
    }
    return intent === "reset" || intent === "cancel"
        ? { type: "model-picker", version: 1, snapshotToken, intent }
        : undefined;
}
function normalizePresentationAction(raw) {
    const record = toRecord(raw);
    if (!record) {
        return undefined;
    }
    const type = normalizeOptionalLowercaseString(record.type);
    if (type === "command") {
        const command = normalizeOptionalString(record.command);
        return command ? { type: "command", command } : undefined;
    }
    if (type === "callback") {
        const value = normalizeOptionalString(record.value);
        return value ? { type: "callback", value } : undefined;
    }
    if (type === "model-picker") {
        return normalizeModelPickerAction(record);
    }
    if (type === "approval") {
        if (record.type !== "approval") {
            return undefined;
        }
        const approvalId = record.approvalId;
        const approvalKind = record.approvalKind;
        const decision = record.decision;
        if (typeof approvalId !== "string" ||
            !isWellFormedApprovalId(approvalId) ||
            (approvalKind !== "exec" && approvalKind !== "plugin") ||
            (decision !== "allow-once" && decision !== "allow-always" && decision !== "deny")) {
            return undefined;
        }
        return { type: "approval", approvalId, approvalKind, decision };
    }
    if (type === "question") {
        if (record.type !== "question") {
            return undefined;
        }
        const questionId = record.questionId;
        const optionValue = record.optionValue;
        if (typeof questionId !== "string" || !isWellFormedApprovalId(questionId)) {
            return undefined;
        }
        const intent = record.intent;
        if (intent === undefined) {
            return typeof optionValue === "string" && optionValue.trim()
                ? { type: "question", questionId, optionValue }
                : undefined;
        }
        if (intent === "custom-input") {
            return { type: "question", questionId, intent };
        }
        return undefined;
    }
    if (type === "url") {
        const url = normalizeOptionalString(record.url);
        return url ? { type: "url", url } : undefined;
    }
    if (type === "web-app") {
        const url = normalizeOptionalString(record.url);
        const widgetId = normalizeOptionalString(record.widgetId);
        if (url) {
            return { type: "web-app", url, ...(widgetId ? { widgetId } : {}) };
        }
        return widgetId ? { type: "web-app", widgetId } : undefined;
    }
    return undefined;
}
function normalizeButton(raw) {
    const record = toRecord(raw);
    if (!record) {
        return undefined;
    }
    const label = normalizeOptionalString(record.label) ?? normalizeOptionalString(record.text);
    const value = normalizeOptionalString(record.value) ??
        normalizeOptionalString(record.callbackData) ??
        normalizeOptionalString(record.callback_data);
    const url = normalizeOptionalString(record.url);
    const webAppRecord = toRecord(record.webApp) ?? toRecord(record.web_app);
    const webAppUrl = normalizeOptionalString(webAppRecord?.url);
    const action = record.action !== undefined ? normalizePresentationAction(record.action) : undefined;
    if (!label ||
        (record.action !== undefined && !action) ||
        (!action && !value && !url && !webAppUrl)) {
        return undefined;
    }
    const priority = typeof record.priority === "number" && Number.isFinite(record.priority)
        ? record.priority
        : undefined;
    return {
        label,
        ...(action ? { action } : {}),
        ...(value ? { value } : {}),
        ...(url ? { url } : {}),
        ...(webAppUrl ? { webApp: { url: webAppUrl } } : {}),
        ...(priority !== undefined ? { priority } : {}),
        ...(record.disabled === true ? { disabled: true } : {}),
        ...(record.reusable === true ? { reusable: true } : {}),
        style: normalizeButtonStyle(record.style),
    };
}
function normalizeOption(raw) {
    const record = toRecord(raw);
    if (!record) {
        return undefined;
    }
    const label = normalizeOptionalString(record.label) ?? normalizeOptionalString(record.text);
    const value = normalizeOptionalString(record.value);
    const normalizedAction = record.action !== undefined ? normalizePresentationAction(record.action) : undefined;
    const action = normalizedAction?.type === "command" ||
        normalizedAction?.type === "callback" ||
        normalizedAction?.type === "model-picker"
        ? normalizedAction
        : undefined;
    if (!label || (record.action !== undefined && !action) || (!action && !value)) {
        return undefined;
    }
    return { label, ...(action ? { action } : {}), ...(value ? { value } : {}) };
}
function normalizeList(value, normalizeEntry) {
    return Array.isArray(value)
        ? value.map((entry) => normalizeEntry(entry)).filter((entry) => Boolean(entry))
        : [];
}
function normalizeInteractiveBlock(raw) {
    const record = toRecord(raw);
    if (!record) {
        return undefined;
    }
    const type = normalizeOptionalLowercaseString(record.type);
    if (type === "text") {
        const text = normalizeOptionalString(record.text);
        return text ? { type: "text", text } : undefined;
    }
    if (type === "buttons") {
        const buttons = normalizeList(record.buttons, normalizeButton);
        return buttons.length > 0 ? { type: "buttons", buttons } : undefined;
    }
    if (type === "select") {
        const options = normalizeList(record.options, normalizeOption);
        return options.length > 0
            ? {
                type: "select",
                placeholder: normalizeOptionalString(record.placeholder),
                options,
            }
            : undefined;
    }
    return undefined;
}
function normalizeChartSegments(value) {
    if (!Array.isArray(value) || value.length === 0) {
        return undefined;
    }
    const segments = value.map((entry) => {
        const record = toRecord(entry);
        const label = normalizeOptionalString(record?.label);
        const segmentValue = record?.value;
        return label && typeof segmentValue === "number" && Number.isFinite(segmentValue)
            ? { label, value: segmentValue }
            : undefined;
    });
    return segments.every((segment) => Boolean(segment && segment.value > 0))
        ? segments
        : undefined;
}
function normalizeChartCategories(value) {
    if (!Array.isArray(value) || value.length === 0) {
        return undefined;
    }
    const categories = value.map((entry) => normalizeOptionalString(entry));
    if (categories.some((entry) => !entry)) {
        return undefined;
    }
    const normalized = categories;
    return new Set(normalized).size === normalized.length ? normalized : undefined;
}
function normalizeChartSeries(params) {
    if (!Array.isArray(params.value) || params.value.length === 0) {
        return undefined;
    }
    const series = params.value.map((entry) => {
        const record = toRecord(entry);
        const name = normalizeOptionalString(record?.name);
        const values = record?.values;
        if (!name ||
            !Array.isArray(values) ||
            values.length !== params.categoryCount ||
            !values.every((value) => typeof value === "number" && Number.isFinite(value))) {
            return undefined;
        }
        return { name, values: values };
    });
    if (!series.every((entry) => Boolean(entry)) ||
        new Set(series.map((entry) => entry.name)).size !== series.length) {
        return undefined;
    }
    return series;
}
function normalizeChartBlock(record) {
    const title = normalizeOptionalString(record.title);
    const chartType = normalizeOptionalLowercaseString(record.chartType);
    if (!title) {
        return undefined;
    }
    if (chartType === "pie") {
        const segments = normalizeChartSegments(record.segments);
        return segments ? { type: "chart", chartType, title, segments } : undefined;
    }
    if (chartType !== "bar" && chartType !== "area" && chartType !== "line") {
        return undefined;
    }
    const categories = normalizeChartCategories(record.categories);
    if (!categories) {
        return undefined;
    }
    const series = normalizeChartSeries({ value: record.series, categoryCount: categories.length });
    if (!series) {
        return undefined;
    }
    const xLabel = normalizeOptionalString(record.xLabel);
    const yLabel = normalizeOptionalString(record.yLabel);
    return {
        type: "chart",
        chartType,
        title,
        categories,
        series,
        ...(xLabel ? { xLabel } : {}),
        ...(yLabel ? { yLabel } : {}),
    };
}
function normalizeTableBlock(record) {
    const caption = normalizeOptionalString(record.caption);
    if (!caption || !Array.isArray(record.headers) || record.headers.length === 0) {
        return undefined;
    }
    const headers = record.headers.map((header) => normalizeOptionalString(header));
    if (!headers.every((header) => Boolean(header)) ||
        new Set(headers).size !== headers.length ||
        !Array.isArray(record.rows) ||
        record.rows.length === 0) {
        return undefined;
    }
    const rows = record.rows.map((row) => {
        if (!Array.isArray(row) || row.length !== headers.length) {
            return undefined;
        }
        const cells = row.map((cell) => {
            if (typeof cell === "number") {
                return Number.isFinite(cell) ? cell : undefined;
            }
            return normalizeOptionalString(cell);
        });
        return cells.every((cell) => cell !== undefined)
            ? cells
            : undefined;
    });
    if (!rows.every((row) => Boolean(row))) {
        return undefined;
    }
    const rowHeaderColumnIndex = record.rowHeaderColumnIndex;
    if (rowHeaderColumnIndex !== undefined &&
        (typeof rowHeaderColumnIndex !== "number" ||
            !Number.isInteger(rowHeaderColumnIndex) ||
            rowHeaderColumnIndex < 0 ||
            rowHeaderColumnIndex >= headers.length)) {
        return undefined;
    }
    return {
        type: "table",
        caption,
        headers,
        rows,
        ...(typeof rowHeaderColumnIndex === "number" ? { rowHeaderColumnIndex } : {}),
    };
}
export function normalizeLegacyInteractiveReply(raw) {
    const record = toRecord(raw);
    if (!record) {
        return undefined;
    }
    const blocks = normalizeList(record.blocks, normalizeInteractiveBlock);
    return blocks.length > 0 ? { blocks } : undefined;
}
/** @deprecated Use normalizeMessagePresentation. */
export const normalizeInteractiveReply = normalizeLegacyInteractiveReply;
function isPresentationContinuation(raw) {
    const record = toRecord(raw);
    return Boolean(record &&
        Object.getOwnPropertyDescriptor(record, PRESENTATION_FALLBACK_CONTINUATION)?.value === true);
}
function normalizePresentationBlock(raw, followedByContinuation) {
    const record = toRecord(raw);
    if (!record) {
        return undefined;
    }
    const type = normalizeOptionalLowercaseString(record.type);
    if (type === "text" || type === "context") {
        const continuation = isPresentationContinuation(record);
        // Adapted fragments share one authored paragraph; trimming either side loses
        // whitespace at the split, and dropping the marker changes fallback layout.
        const text = (continuation || followedByContinuation) && typeof record.text === "string"
            ? record.text
            : normalizeOptionalString(record.text);
        const block = text ? { type, text } : undefined;
        if (block && continuation) {
            Object.defineProperty(block, PRESENTATION_FALLBACK_CONTINUATION, { value: true });
        }
        return block;
    }
    if (type === "divider") {
        return { type: "divider" };
    }
    if (type === "buttons") {
        const buttons = normalizeList(record.buttons, normalizeButton);
        return buttons.length > 0 ? { type: "buttons", buttons } : undefined;
    }
    if (type === "select") {
        const options = normalizeList(record.options, normalizeOption);
        return options.length > 0
            ? {
                type: "select",
                placeholder: normalizeOptionalString(record.placeholder),
                options,
            }
            : undefined;
    }
    if (type === "chart") {
        return normalizeChartBlock(record);
    }
    if (type === "table") {
        return normalizeTableBlock(record);
    }
    return undefined;
}
export function normalizeMessagePresentation(raw) {
    const record = toRecord(raw);
    if (!record) {
        return undefined;
    }
    const rawBlocks = Array.isArray(record.blocks) ? record.blocks : [];
    const blocks = rawBlocks.flatMap((block, index) => {
        const normalized = normalizePresentationBlock(block, isPresentationContinuation(rawBlocks[index + 1]));
        return normalized ? [normalized] : [];
    });
    const title = isPresentationContinuation(rawBlocks[0]) && typeof record.title === "string"
        ? record.title
        : normalizeOptionalString(record.title);
    if (!title && blocks.length === 0) {
        return undefined;
    }
    return {
        ...(title ? { title } : {}),
        tone: normalizePresentationTone(record.tone),
        blocks,
    };
}
/**
 * @deprecated Use hasMessagePresentationBlocks.
 */
export const hasInteractiveReplyBlocks = hasLegacyInteractiveReplyBlocks;
export function hasLegacyInteractiveReplyBlocks(value) {
    return Boolean(normalizeLegacyInteractiveReply(value));
}
export function hasMessagePresentationBlocks(value) {
    return Boolean(normalizeMessagePresentation(value));
}
/**
 * @deprecated Avoid producing InteractiveReply payloads; send MessagePresentation directly.
 */
export function presentationToInteractiveReply(presentation) {
    const blocks = [];
    if (presentation.title) {
        blocks.push({ type: "text", text: presentation.title });
    }
    for (const block of presentation.blocks) {
        if (block.type === "text" || block.type === "context") {
            blocks.push({ type: "text", text: block.text });
            continue;
        }
        if (block.type === "buttons") {
            const buttons = block.buttons
                .filter((button) => resolveMessagePresentationButtonAction(button, { modelPicker: true }))
                .map((button) => {
                const interactiveButton = {
                    label: button.label,
                    style: button.style,
                };
                if (button.action) {
                    interactiveButton.action = button.action;
                    const actionValue = resolveMessagePresentationActionValue(button.action);
                    if (actionValue) {
                        interactiveButton.value = actionValue;
                    }
                    else if (button.action.type === "url") {
                        interactiveButton.url = button.action.url;
                    }
                    else if (button.action.type === "web-app" && button.action.url) {
                        interactiveButton.webApp = { url: button.action.url };
                    }
                }
                else {
                    if (button.value) {
                        interactiveButton.value = button.value;
                    }
                    if (button.url) {
                        interactiveButton.url = button.url;
                    }
                    const webApp = button.webApp ?? button.web_app;
                    if (webApp) {
                        interactiveButton.webApp = webApp;
                    }
                }
                if (button.priority !== undefined) {
                    interactiveButton.priority = button.priority;
                }
                if (button.disabled === true) {
                    interactiveButton.disabled = true;
                }
                if (button.reusable === true) {
                    interactiveButton.reusable = true;
                }
                return interactiveButton;
            });
            if (buttons.length > 0) {
                blocks.push({ type: "buttons", buttons });
            }
            continue;
        }
        if (block.type === "chart") {
            blocks.push({ type: "text", text: renderMessagePresentationChartFallbackText(block) });
            continue;
        }
        if (block.type === "table") {
            blocks.push({ type: "text", text: renderMessagePresentationTableFallbackText(block) });
            continue;
        }
        if (block.type === "select") {
            blocks.push({
                type: "select",
                placeholder: block.placeholder,
                options: block.options.map((option) => {
                    const interactiveOption = {
                        label: option.label,
                    };
                    if (option.action !== undefined) {
                        const action = resolveMessagePresentationOptionAction(option, { modelPicker: true });
                        if (action) {
                            interactiveOption.action = action;
                            const actionValue = resolveMessagePresentationActionValue(action);
                            if (actionValue) {
                                interactiveOption.value = actionValue;
                            }
                        }
                    }
                    else if (option.value) {
                        interactiveOption.value = option.value;
                    }
                    return interactiveOption;
                }),
            });
        }
    }
    return blocks.length > 0 ? { blocks } : undefined;
}
export function isMessagePresentationInteractiveBlock(block) {
    return block.type === "buttons" || block.type === "select";
}
/**
 * @deprecated Avoid producing InteractiveReply payloads; send MessagePresentation directly.
 */
export function presentationToInteractiveControlsReply(presentation) {
    return presentationToInteractiveReply({
        blocks: presentation.blocks.filter(isMessagePresentationInteractiveBlock),
    });
}
export function legacyInteractiveReplyToPresentation(interactive) {
    const blocks = interactive.blocks.map((block) => {
        if (block.type === "text") {
            return { type: "text", text: block.text };
        }
        if (block.type === "buttons") {
            return { type: "buttons", buttons: block.buttons };
        }
        return {
            type: "select",
            placeholder: block.placeholder,
            options: block.options,
        };
    });
    return blocks.length > 0 ? { blocks } : undefined;
}
/**
 * @deprecated Legacy bridge for old InteractiveReply payloads. New producers should send MessagePresentation.
 */
export const interactiveReplyToPresentation = legacyInteractiveReplyToPresentation;
/**
 * Render presentation blocks as plain-text fallback for channels that do not
 * support native interactive controls.
 *
 * Text and context blocks are rendered as-is. Buttons with a `command`-typed
 * action render as `label: \`command\`` so the value is copyable. URL and web
 * app actions include their user-facing URL. Approval, question, callback,
 * legacy value, and select actions render label-only to keep transport data
 * private. Disabled buttons render label-only regardless of action type.
 *
 * Downstream consumers should not claim a manual command is available unless
 * they verify one was actually rendered.
 *
 * Exported through the plugin SDK for channel adapters.
 */
export function renderMessagePresentationChartFallbackText(block) {
    const lines = [`${block.title} (${block.chartType} chart)`];
    if (block.chartType === "pie") {
        lines.push(...block.segments.map((segment) => `- ${segment.label}: ${String(segment.value)}`));
        return lines.join("\n");
    }
    if (block.xLabel) {
        lines.push(`X axis: ${block.xLabel}`);
    }
    if (block.yLabel) {
        lines.push(`Y axis: ${block.yLabel}`);
    }
    lines.push(...block.series.map((series) => `- ${series.name}: ${block.categories
        .map((category, index) => `${category}: ${String(series.values[index])}`)
        .join("; ")}`));
    return lines.join("\n");
}
function renderTableFallbackValue(value) {
    return String(value).replace(/\s+/g, " ").trim();
}
export function renderMessagePresentationTableFallbackText(block) {
    const headers = block.headers.map(renderTableFallbackValue);
    const lines = [`${renderTableFallbackValue(block.caption)} (table)`];
    lines.push(...block.rows.map((row) => `- ${row
        .map((cell, index) => `${headers[index]}: ${renderTableFallbackValue(cell)}`)
        .join("; ")}`));
    return lines.join("\n");
}
/** Keep only operator-visible navigation and public command text in control fallbacks. */
export function renderMessagePresentationControlFallbackLabel(control) {
    if (control.disabled) {
        return control.label;
    }
    const action = resolveMessagePresentationButtonAction(control);
    if (action?.type === "url" || (action?.type === "web-app" && action.url)) {
        return `${control.label}: ${action.url}`;
    }
    if (action?.type === "command") {
        return `${control.label}: \`${action.command}\``;
    }
    return control.label;
}
export function renderMessagePresentationFallbackText(params) {
    const lines = [];
    const text = normalizeOptionalString(params.text);
    if (text) {
        lines.push(text);
    }
    const presentation = params.presentation;
    if (!presentation) {
        return lines.join("\n\n");
    }
    if (presentation.title) {
        lines.push(presentation.title);
    }
    for (const block of presentation.blocks) {
        if (block.type === "text" || block.type === "context") {
            // Generated continuation blocks are bounded native fragments, not new paragraphs.
            if (isPresentationContinuation(block) && lines.length) {
                lines[lines.length - 1] += block.text;
            }
            else {
                lines.push(block.text);
            }
            continue;
        }
        if (block.type === "buttons") {
            const labels = block.buttons
                .map(renderMessagePresentationControlFallbackLabel)
                .filter(Boolean);
            if (labels.length > 0) {
                lines.push(labels.map((label) => `- ${label}`).join("\n"));
            }
            continue;
        }
        if (block.type === "chart") {
            lines.push(renderMessagePresentationChartFallbackText(block));
            continue;
        }
        if (block.type === "table") {
            lines.push(renderMessagePresentationTableFallbackText(block));
            continue;
        }
        if (block.type === "select") {
            const labels = block.options
                .map(renderMessagePresentationControlFallbackLabel)
                .filter(Boolean);
            if (labels.length > 0) {
                const heading = block.placeholder ? `${block.placeholder}:` : "Options:";
                lines.push(`${heading}\n${labels.map((label) => `- ${label}`).join("\n")}`);
            }
        }
    }
    const rendered = lines.join("\n\n");
    return rendered || normalizeOptionalString(params.emptyFallback) || "";
}
export function hasReplyChannelData(value) {
    return Boolean(value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length > 0);
}
export function hasReplyContent(params) {
    const text = normalizeOptionalString(params.text);
    const mediaUrl = normalizeOptionalString(params.mediaUrl);
    return Boolean(text ||
        mediaUrl ||
        params.mediaUrls?.some((entry) => Boolean(normalizeOptionalString(entry))) ||
        hasMessagePresentationBlocks(params.presentation) ||
        hasLegacyInteractiveReplyBlocks(params.interactive) ||
        params.hasChannelData ||
        params.extraContent);
}
export function hasReplyPayloadContent(payload, options) {
    return hasReplyContent({
        text: options?.trimText ? payload.text?.trim() : payload.text,
        mediaUrl: payload.mediaUrl,
        mediaUrls: payload.mediaUrls,
        interactive: payload.interactive,
        presentation: payload.presentation,
        hasChannelData: options?.hasChannelData ?? hasReplyChannelData(payload.channelData),
        extraContent: options?.extraContent ?? payload.location != null,
    });
}
export function resolveLegacyInteractiveTextFallback(params) {
    const text = normalizeOptionalString(params.text);
    if (text) {
        return params.text;
    }
    const interactiveText = (params.interactive?.blocks ?? [])
        .filter((block) => block.type === "text")
        .map((block) => block.text.trim())
        .filter(Boolean)
        .join("\n\n");
    return interactiveText || params.text;
}
/** @deprecated Use renderMessagePresentationFallbackText with MessagePresentation. */
export const resolveInteractiveTextFallback = resolveLegacyInteractiveTextFallback;
/* oxlint-disable max-lines -- TODO: split this grandfathered oversized file. */
