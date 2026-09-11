// Selector components adapt Pi TUI list controls for OpenClaw settings.
import { SettingsList } from "@earendil-works/pi-tui";
import { filterableSelectListTheme, searchableSelectListTheme, settingsListTheme, } from "../theme/theme.js";
import { FilterableSelectList } from "./filterable-select-list.js";
import { SearchableSelectList } from "./searchable-select-list.js";
/** Creates a themed searchable select list for TUI overlays. */
export function createSearchableSelectList(items, maxVisible = 7) {
    return new SearchableSelectList(items, maxVisible, searchableSelectListTheme);
}
/** Creates a themed filterable select list for TUI overlays. */
export function createFilterableSelectList(items, maxVisible = 7) {
    return new FilterableSelectList(items, maxVisible, filterableSelectListTheme);
}
/** Creates a themed settings list with change and cancel callbacks. */
export function createSettingsList(items, onChange, onCancel, maxVisible = 7) {
    return new SettingsList(items, maxVisible, settingsListTheme, onChange, onCancel);
}
