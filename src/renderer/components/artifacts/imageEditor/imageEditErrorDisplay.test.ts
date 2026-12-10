import { describe, expect, test } from 'vitest';

import { localizeImageEditFailureReason } from './imageEditErrorDisplay';

const t = (key: string) => `t(${key})`;

describe('localizeImageEditFailureReason', () => {
  test('empty or blank reasons fall back to the generic Chinese copy', () => {
    expect(localizeImageEditFailureReason('', t)).toBe('t(imageEditUnknownFailureReason)');
    expect(localizeImageEditFailureReason('   ', t)).toBe('t(imageEditUnknownFailureReason)');
  });

  test('strips engine error prefixes before giving up on the reason', () => {
    expect(localizeImageEditFailureReason('TypeError:   ', t)).toBe('t(imageEditUnknownFailureReason)');
    expect(localizeImageEditFailureReason('Error: 图片编辑失败，请重试。', t)).toBe('图片编辑失败，请重试。');
  });

  test('a coworkError i18n key is translated instead of shown raw', () => {
    expect(localizeImageEditFailureReason('coworkErrorNetworkError', t)).toBe('t(coworkErrorNetworkError)');
  });

  test('a reason matching a known error rule is translated', () => {
    expect(localizeImageEditFailureReason('fetch failed', t)).toBe('t(coworkErrorNetworkError)');
  });

  test('the engine image-size rejection shown in the failure card is translated', () => {
    // 实测原文：卡片第二行原样透出这一整句英文。
    expect(localizeImageEditFailureReason('Error: attachment image: image exceeds size limit (7381552 > ...', t))
      .toBe('t(coworkErrorImageAttachmentTooLarge)');
    expect(localizeImageEditFailureReason('attachment image: image exceeds size limit (7381552 > 5242880)', t))
      .toBe('t(coworkErrorImageAttachmentTooLarge)');
  });

  test('already localized Chinese copy is shown as-is', () => {
    expect(localizeImageEditFailureReason('图片编辑失败，请重试。', t)).toBe('图片编辑失败，请重试。');
    expect(localizeImageEditFailureReason('模型未返回可用的主体蒙版，请重试。', t))
      .toBe('模型未返回可用的主体蒙版，请重试。');
  });

  test('an unrecognized English reason never leaks to the user', () => {
    expect(localizeImageEditFailureReason('some totally unknown failure', t))
      .toBe('t(imageEditUnknownFailureReason)');
    expect(localizeImageEditFailureReason('ENOSPC: no space left on device', t))
      .toBe('t(imageEditUnknownFailureReason)');
  });
});
