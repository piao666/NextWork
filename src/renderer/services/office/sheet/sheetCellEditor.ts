import {
  DOCS_FORMULA_BAR_EDITOR_UNIT_ID_KEY,
  DOCS_NORMAL_EDITOR_UNIT_ID_KEY,
  FOCUSING_FX_BAR_EDITOR,
  ICommandService,
  IContextService,
  type IDisposable,
  IUniverInstanceService,
  type Univer,
  UniverInstanceType,
} from '@univerjs/core';
import { DocSelectionRenderService, IEditorService } from '@univerjs/docs-ui';
import { DeviceInputEventType } from '@univerjs/engine-render';
import { IEditorBridgeService, SetCellEditVisibleOperation } from '@univerjs/sheets-ui';

/** The hidden contenteditable that receives keys while the in-cell editor is open. */
const cellEditorElementId = `__editor_${DOCS_NORMAL_EDITOR_UNIT_ID_KEY}`;

/**
 * Give keyboard input back to Univer's in-cell editor when it is open. Formula range picking moves
 * focus to the grid canvas; without restoring it, Backspace/Delete no longer reaches the formula.
 */
export function focusActiveCellEditor(univer: Univer, ownerDocument: Document = document): boolean {
  const injector = univer.__getInjector();
  if (!injector.get(IEditorBridgeService).isVisible().visible
    || injector.get(IContextService).getContextValue(FOCUSING_FX_BAR_EDITOR)) return false;

  const editor = injector.get(IEditorService).getEditor(DOCS_NORMAL_EDITOR_UNIT_ID_KEY);
  const selection = editor?.render.with(DocSelectionRenderService);
  if (!selection?.isFocusing) selection?.focus();

  const element = ownerDocument.getElementById(cellEditorElementId);
  if (!element) return false;
  if (!element.hasAttribute('tabindex')) element.tabIndex = -1;
  if (ownerDocument.activeElement !== element) element.focus({ preventScroll: true });
  return ownerDocument.activeElement === element;
}

/**
 * Formula references are selected on Univer's canvas. Re-focus the hidden editor after those
 * pointer gestures so the user can immediately edit or delete the formula again.
 */
export function installCellEditorPointerRefocus(univer: Univer, root: HTMLElement): IDisposable {
  const ownerDocument = root.ownerDocument;
  const ownerWindow = ownerDocument.defaultView;
  let firstFrame = 0;
  let secondFrame = 0;
  const refocus = () => {
    firstFrame = 0;
    focusActiveCellEditor(univer, ownerDocument);
    secondFrame = ownerWindow?.requestAnimationFrame(() => {
      secondFrame = 0;
      focusActiveCellEditor(univer, ownerDocument);
    }) ?? 0;
  };
  const onPointerUp = (event: Event) => {
    const Canvas = ownerWindow?.HTMLCanvasElement;
    if (!Canvas || !event.composedPath().some(target => target instanceof Canvas)) return;
    if (firstFrame) ownerWindow?.cancelAnimationFrame(firstFrame);
    if (secondFrame) ownerWindow?.cancelAnimationFrame(secondFrame);
    firstFrame = ownerWindow?.requestAnimationFrame(refocus) ?? 0;
  };
  root.addEventListener('pointerup', onPointerUp, true);
  return {
    dispose: () => {
      root.removeEventListener('pointerup', onPointerUp, true);
      if (firstFrame) ownerWindow?.cancelAnimationFrame(firstFrame);
      if (secondFrame) ownerWindow?.cancelAnimationFrame(secondFrame);
    },
  };
}

/**
 * Start entering `text` into the active cell, as if it had been typed: Enter keeps it, Escape
 * drops it. Used for Excel's date and time shortcuts and to retry a refused entry.
 */
export function enterIntoActiveCell(univer: Univer, text: string): boolean {
  const injector = univer.__getInjector();
  const unitId = injector.get(IUniverInstanceService).getCurrentUnitOfType(UniverInstanceType.UNIVER_SHEET)?.getUnitId();
  if (!unitId) return false;
  injector.get(ICommandService).syncExecuteCommand(SetCellEditVisibleOperation.id, { visible: true, unitId, eventType: DeviceInputEventType.Keyboard });
  const editors = injector.get(IEditorService);
  editors.getEditor(DOCS_NORMAL_EDITOR_UNIT_ID_KEY)?.replaceText(text);
  editors.getEditor(DOCS_FORMULA_BAR_EDITOR_UNIT_ID_KEY)?.replaceText(text, false);
  return true;
}
