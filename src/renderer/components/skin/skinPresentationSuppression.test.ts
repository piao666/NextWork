import { describe, expect, test } from 'vitest';

import {
  isSkinPresentationSuppressed,
  suppressActiveSkinPresentation,
  synchronizeSkinPresentationSuppression,
} from './skinPresentationSuppression';

describe('skin presentation suppression', () => {
  test('hides a stale active skin as soon as the default theme changes', () => {
    const state = suppressActiveSkinPresentation({
      activeSkinId: 'pink-skin',
      suppressedSkinId: null,
    });

    expect(isSkinPresentationSuppressed(state)).toBe(true);
  });

  test('keeps the old skin hidden until IPC reports it inactive', () => {
    const state = suppressActiveSkinPresentation({
      activeSkinId: 'pink-skin',
      suppressedSkinId: null,
    });

    expect(synchronizeSkinPresentationSuppression(state, 'pink-skin')).toEqual(state);
    expect(synchronizeSkinPresentationSuppression(state, null)).toEqual({
      activeSkinId: null,
      suppressedSkinId: null,
    });
  });

  test('allows a newly applied skin to present normally', () => {
    const suppressed = suppressActiveSkinPresentation({
      activeSkinId: 'pink-skin',
      suppressedSkinId: null,
    });
    const next = synchronizeSkinPresentationSuppression(suppressed, 'blue-skin');

    expect(isSkinPresentationSuppressed(next)).toBe(false);
  });
});
