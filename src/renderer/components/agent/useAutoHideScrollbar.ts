import { type UIEventHandler, useCallback, useEffect, useRef } from 'react';

export function useAutoHideScrollbar(): UIEventHandler<HTMLElement> {
  const timers = useRef(new Map<HTMLElement, ReturnType<typeof setTimeout>>());

  useEffect(() => {
    const activeTimers = timers.current;
    return () => {
      activeTimers.forEach((timer, element) => {
        clearTimeout(timer);
        element.removeAttribute('data-scroll-active');
      });
      activeTimers.clear();
    };
  }, []);

  return useCallback(event => {
    const element = event.target;
    if (!(element instanceof HTMLElement)) return;
    clearTimeout(timers.current.get(element));
    element.setAttribute('data-scroll-active', 'true');
    timers.current.set(element, setTimeout(() => {
      element.removeAttribute('data-scroll-active');
      timers.current.delete(element);
    }, 800));
  }, []);
}
