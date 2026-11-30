/** Stable Univer DOM hook; the scoped cancellation is handled by our sheets-ui patch. */
export const SHEET_TAB_BAR_SELECTOR = '[data-u-comp="slide-tab-bar"]';

/** Restore dragged tabs before a live workbook is parked or disposed, without reordering it. */
export function cancelSheetTabDrag(host: HTMLElement): void {
  for (const bar of host.querySelectorAll(SHEET_TAB_BAR_SELECTOR)) {
    bar.dispatchEvent(new Event('pointercancel'));
  }
}
