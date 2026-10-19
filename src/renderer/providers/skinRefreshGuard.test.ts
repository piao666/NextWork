import { describe, expect, test } from 'vitest';

import { SkinRefreshGuard } from './skinRefreshGuard';

describe('SkinRefreshGuard', () => {
  test('rejects an in-flight skin refresh after the active skin is cleared', () => {
    const guard = new SkinRefreshGuard();
    const staleRefresh = guard.begin();

    guard.invalidate();

    expect(guard.isCurrent(staleRefresh)).toBe(false);
  });

  test('accepts only the latest refresh', () => {
    const guard = new SkinRefreshGuard();
    const olderRefresh = guard.begin();
    const latestRefresh = guard.begin();

    expect(guard.isCurrent(olderRefresh)).toBe(false);
    expect(guard.isCurrent(latestRefresh)).toBe(true);
  });
});
