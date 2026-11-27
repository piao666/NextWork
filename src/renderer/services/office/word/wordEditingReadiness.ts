import type { EditorSnapshot } from '@docx-editor.dev/core/contracts/editor';

interface WordFontMeasurementState {
  measurer: 'fixed' | 'shaped';
  resolving: boolean;
}

export function isWordEditorReadyForEditing(
  snapshot: Pick<EditorSnapshot, 'editable'>,
  measurement: WordFontMeasurementState,
): boolean {
  return snapshot.editable && !measurement.resolving;
}
