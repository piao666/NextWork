import { type EditorModule, resolveEditorModules } from '@docx-editor.dev/core/editor';

/** Optional editor modules registered with the live Word editor. None are registered. */
export const WORD_EDITOR_MODULES: readonly EditorModule[] = [];

/**
 * Report whether the editor actually registers a review contribution. The Word agent does not
 * offer tracked edits or revision resolution unless this returns true.
 */
export function wordReviewAvailable(): boolean {
  return resolveEditorModules(WORD_EDITOR_MODULES).review !== null;
}
