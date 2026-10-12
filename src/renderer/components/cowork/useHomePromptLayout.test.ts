import { afterEach, describe, expect, test, vi } from 'vitest';

import { HOME_PROMPT_HEIGHT_PROPERTY, observeHomePromptHeight } from './useHomePromptLayout';

afterEach(() => {
  vi.unstubAllGlobals();
});

function createPrompt(height: number) {
  const style = {
    setProperty: vi.fn(),
    removeProperty: vi.fn(),
  };
  const element = { offsetHeight: height, parentElement: { style } };
  return { element, style };
}

describe('observeHomePromptHeight', () => {
  test('measures restored content immediately and tracks expansion and contraction', () => {
    let notifyResize = () => {};
    const observe = vi.fn();
    const disconnect = vi.fn();
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) {
        notifyResize = callback;
      }
      observe = observe;
      disconnect = disconnect;
    });
    const { element, style } = createPrompt(260);

    const cleanup = observeHomePromptHeight(element as unknown as HTMLDivElement);
    expect(style.setProperty).toHaveBeenLastCalledWith(HOME_PROMPT_HEIGHT_PROPERTY, '260px');
    expect(observe).toHaveBeenCalledExactlyOnceWith(element);

    element.offsetHeight = 360;
    notifyResize();
    expect(style.setProperty).toHaveBeenLastCalledWith(HOME_PROMPT_HEIGHT_PROPERTY, '360px');

    element.offsetHeight = 180;
    notifyResize();
    expect(style.setProperty).toHaveBeenLastCalledWith(HOME_PROMPT_HEIGHT_PROPERTY, '180px');

    cleanup();
    expect(disconnect).toHaveBeenCalledOnce();
    expect(style.removeProperty).toHaveBeenCalledExactlyOnceWith(HOME_PROMPT_HEIGHT_PROPERTY);
  });

  test('still measures when ResizeObserver is unavailable', () => {
    vi.stubGlobal('ResizeObserver', undefined);
    const { element, style } = createPrompt(180);
    const cleanup = observeHomePromptHeight(element as unknown as HTMLDivElement);
    expect(style.setProperty).toHaveBeenCalledExactlyOnceWith(HOME_PROMPT_HEIGHT_PROPERTY, '180px');
    cleanup();
    expect(style.removeProperty).toHaveBeenCalledExactlyOnceWith(HOME_PROMPT_HEIGHT_PROPERTY);
  });

  test('ignores a detached prompt', () => {
    const element = { parentElement: null } as HTMLDivElement;
    expect(() => observeHomePromptHeight(element)()).not.toThrow();
  });
});
