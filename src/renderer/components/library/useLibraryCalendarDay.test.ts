import { afterEach, describe, expect, test, vi } from 'vitest';

import { subscribeLibraryCalendarDay } from './useLibraryCalendarDay';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('library calendar day refresh', () => {
  test('refreshes at local midnight without a file or session update', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 14, 23, 59, 59));
    vi.stubGlobal('window', new EventTarget());
    const refresh = vi.fn();
    const unsubscribe = subscribeLibraryCalendarDay(refresh);
    refresh.mockClear();
    vi.advanceTimersByTime(1000);
    expect(refresh).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(1);
    unsubscribe();
    expect(vi.getTimerCount()).toBe(0);
  });

  test('refreshes after sleep on focus and removes the listener on unmount', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 13, 12));
    const target = new EventTarget();
    vi.stubGlobal('window', target);
    const refresh = vi.fn();
    const unsubscribe = subscribeLibraryCalendarDay(refresh);
    refresh.mockClear();
    vi.setSystemTime(new Date(2026, 9, 15, 9));
    target.dispatchEvent(new Event('focus'));
    expect(refresh).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(1);
    unsubscribe();
    target.dispatchEvent(new Event('focus'));
    expect(refresh).toHaveBeenCalledOnce();
  });
});
