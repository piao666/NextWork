import { useSyncExternalStore } from 'react';

import { getLibraryDateGroupKey } from './libraryDateGrouping';

const getCalendarDay = (): string => getLibraryDateGroupKey(Date.now());

export const subscribeLibraryCalendarDay = (onChange: () => void): (() => void) => {
  let timer: ReturnType<typeof setTimeout>;
  const refresh = () => {
    clearTimeout(timer);
    onChange();
    const now = new Date();
    const midnight = new Date(now);
    midnight.setHours(24, 0, 0, 0);
    timer = setTimeout(refresh, midnight.getTime() - now.getTime());
  };
  refresh();
  window.addEventListener('focus', refresh);
  return () => {
    clearTimeout(timer);
    window.removeEventListener('focus', refresh);
  };
};

export const useLibraryCalendarDay = (): string => useSyncExternalStore(
  subscribeLibraryCalendarDay, getCalendarDay, getCalendarDay,
);
