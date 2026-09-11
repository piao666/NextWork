// Filterable select list component supports filtered keyboard selection.
import { fuzzyFilter, Input, matchesKey, SelectList, truncateToWidth, visibleWidth, } from "@earendil-works/pi-tui";
import chalk from "chalk";
import { sanitizeRenderableLine } from "../tui-formatters.js";
/**
 * Combines text input filtering with a select list.
 * User types to filter, arrows or Ctrl+P/Ctrl+N navigate, and Escape clears or cancels.
 */
export class FilterableSelectList {
    input;
    selectList;
    allItems;
    maxVisible;
    theme;
    filterText = "";
    onSelect;
    onCancel;
    constructor(items, maxVisible, theme) {
        this.allItems = items;
        this.maxVisible = maxVisible;
        this.theme = theme;
        this.input = new Input();
        this.selectList = this.createSelectList(this.allItems);
    }
    get focused() {
        return this.input.focused;
    }
    set focused(value) {
        this.input.focused = value;
    }
    applyFilter() {
        if (!this.filterText.trim()) {
            this.selectList = this.createSelectList(this.allItems);
            return;
        }
        const filtered = fuzzyFilter(this.allItems, this.filterText, (item) => [item.label, item.description, item.searchText].filter(Boolean).join(" "));
        this.selectList = this.createSelectList(filtered);
    }
    createSelectList(items) {
        return new SelectList(items.map((item) => ({
            ...item,
            label: sanitizeRenderableLine(item.label || item.value) ||
                sanitizeRenderableLine(item.value) ||
                "(unnamed)",
            description: sanitizeRenderableLine(item.description ?? ""),
        })), this.maxVisible, this.theme);
    }
    invalidate() {
        this.input.invalidate();
        this.selectList.invalidate();
    }
    render(width) {
        const lines = [];
        const safeWidth = Math.max(0, width);
        // Filter input row
        const filterLabel = this.theme.filterLabel("Filter: ");
        const inputLines = this.input.render(Math.max(0, safeWidth - visibleWidth(filterLabel)));
        const inputText = inputLines[0] ?? "";
        lines.push(truncateToWidth(filterLabel + inputText, safeWidth, ""));
        // Separator
        lines.push(chalk.dim("─".repeat(safeWidth)));
        // Select list
        const listLines = this.selectList.render(safeWidth);
        lines.push(...listLines.map((line) => truncateToWidth(line, safeWidth, "")));
        return lines;
    }
    handleInput(keyData) {
        // Printable keys must reach the filter; arrows and Ctrl keys own navigation.
        if (matchesKey(keyData, "up") || matchesKey(keyData, "ctrl+p")) {
            this.selectList.handleInput("\x1b[A");
            return;
        }
        if (matchesKey(keyData, "down") || matchesKey(keyData, "ctrl+n")) {
            this.selectList.handleInput("\x1b[B");
            return;
        }
        // Enter selects
        if (matchesKey(keyData, "enter")) {
            const selected = this.selectList.getSelectedItem();
            if (selected) {
                this.onSelect?.(selected);
            }
            return;
        }
        // Escape: clear filter or cancel
        if (matchesKey(keyData, "escape") || keyData === "\u0003") {
            if (this.filterText) {
                this.filterText = "";
                this.input.setValue("");
                this.applyFilter();
            }
            else {
                this.onCancel?.();
            }
            return;
        }
        // All other input goes to filter
        const prevValue = this.input.getValue();
        this.input.handleInput(keyData);
        const newValue = this.input.getValue();
        if (newValue !== prevValue) {
            this.filterText = newValue;
            this.applyFilter();
        }
    }
    getSelectedItem() {
        return this.selectList.getSelectedItem();
    }
    getFilterText() {
        return this.filterText;
    }
}
