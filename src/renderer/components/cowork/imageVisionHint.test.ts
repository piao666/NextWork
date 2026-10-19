import { describe, expect, test } from 'vitest';

import { isImageAttachmentLike, shouldShowImageVisionHint } from './imageVisionHint';

describe('imageVisionHint', () => {
  test('shows hint when non-vision model has image attachments', () => {
    expect(shouldShowImageVisionHint([
      { path: 'C:\\tmp\\photo.png', isImage: false },
    ], false)).toBe(true);
  });

  test('hides hint when switching to a vision-capable model', () => {
    expect(shouldShowImageVisionHint([
      { path: 'C:\\tmp\\photo.png', isImage: true },
    ], true)).toBe(false);
  });

  test('shows hint again when switching back to a non-vision model with existing image attachments', () => {
    expect(shouldShowImageVisionHint([
      { path: 'inline:clipboard-image', isImage: true },
    ], false)).toBe(true);
  });

  test('ignores non-image attachments', () => {
    expect(shouldShowImageVisionHint([
      { path: 'C:\\tmp\\notes.txt', isImage: false },
      { path: 'C:\\tmp\\report.pdf', isImage: false },
    ], false)).toBe(false);
  });

  test('treats explicit image flags as image attachments even without file extensions', () => {
    expect(isImageAttachmentLike({ path: 'inline:annotation', isImage: true })).toBe(true);
  });
});
