import { describe, expect, test } from 'vitest';

import { isImageAttachmentLike, isVisionCapableAttachment, shouldShowImageVisionHint } from './imageVisionHint';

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
    ], false)).toBe(false);
  });

  // 2026-10-29：路径型 PDF（模型不可读图时添加的那份）必须算「本该走视觉通道」，
  // 否则横幅一旦被命令式置 true 就再也没有派生值能把它熄掉 —— 切到可读图模型也
  // 不会消失，正是用户报的那个症状。
  test('treats path-only pdf as a vision-capable attachment', () => {
    const pathOnlyPdf = { path: 'C:\\tmp\\report.pdf', isImage: false };
    expect(isVisionCapableAttachment(pathOnlyPdf)).toBe(true);
    expect(shouldShowImageVisionHint([pathOnlyPdf], false)).toBe(true);
    // 切到可读图模型 → 派生值 false，effect 才会真的跑起来把横幅熄掉。
    expect(shouldShowImageVisionHint([pathOnlyPdf], true)).toBe(false);
  });

  test('treats pdf by extension case-insensitively', () => {
    expect(isVisionCapableAttachment({ path: 'C:\\docs\\需求.PDF', isImage: false })).toBe(true);
  });

  test('treats explicit image flags as image attachments even without file extensions', () => {
    expect(isImageAttachmentLike({ path: 'inline:annotation', isImage: true })).toBe(true);
    expect(isVisionCapableAttachment({ path: 'inline:annotation', isImage: true })).toBe(true);
  });
});
