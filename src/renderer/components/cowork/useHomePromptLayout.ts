import { useCallback, useRef } from 'react';

export const HOME_PROMPT_HEIGHT_PROPERTY = '--cowork-home-prompt-height';

export function observeHomePromptHeight(element: HTMLDivElement): () => void {
  const layout = element.parentElement;
  if (!layout) return () => {};

  const syncHeight = () => {
    layout.style.setProperty(HOME_PROMPT_HEIGHT_PROPERTY, `${element.offsetHeight}px`);
  };
  syncHeight();

  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(syncHeight);
  observer?.observe(element);

  return () => {
    observer?.disconnect();
    layout.style.removeProperty(HOME_PROMPT_HEIGHT_PROPERTY);
  };
}

export function useHomePromptLayout() {
  const cleanupRef = useRef<(() => void) | null>(null);

  return useCallback((element: HTMLDivElement | null) => {
    cleanupRef.current?.();
    cleanupRef.current = element ? observeHomePromptHeight(element) : null;
  }, []);
}
