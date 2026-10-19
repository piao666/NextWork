import { describe, expect, test } from 'vitest';

import { resolveSplitMediaPickerState } from './mediaModelPickerInteraction';

describe('resolveSplitMediaPickerState', () => {
  test('opens a closed picker on the requested tab', () => {
    expect(resolveSplitMediaPickerState({ activeTab: 'image', isOpen: false }, 'video')).toEqual({
      activeTab: 'video',
      isOpen: true,
    });
  });

  test('closes the picker when the active trigger is pressed again', () => {
    expect(resolveSplitMediaPickerState({ activeTab: 'image', isOpen: true }, 'image')).toEqual({
      activeTab: 'image',
      isOpen: false,
    });
  });

  test('keeps the picker open while switching triggers', () => {
    expect(resolveSplitMediaPickerState({ activeTab: 'image', isOpen: true }, 'video')).toEqual({
      activeTab: 'video',
      isOpen: true,
    });
  });
});
