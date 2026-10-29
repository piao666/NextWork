import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { copyTextToClipboard } from '../../services/clipboard';
import CopyButton from './CopyButton';

const hooks = vi.hoisted(() => ({
  state: [] as boolean[],
  stateIndex: 0,
  timerRef: { current: null as ReturnType<typeof setTimeout> | null },
  cleanup: undefined as (() => void) | undefined,
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useId: () => 'copy-tooltip-test',
    useRef: () => hooks.timerRef,
    useState: (initialState: boolean) => {
      const stateIndex = hooks.stateIndex++;
      hooks.state[stateIndex] ??= initialState;
      return [hooks.state[stateIndex], (nextState: boolean) => { hooks.state[stateIndex] = nextState; }];
    },
    useEffect: (effect: () => (() => void)) => { hooks.cleanup = effect(); },
  };
});

vi.mock('../../services/clipboard', () => ({
  copyTextToClipboard: vi.fn(),
}));

const customProps: React.ComponentProps<typeof CopyButton> = {
  value: '7235427543625',
  ariaLabel: '复制ID',
  hoverTooltipText: '点击复制ID',
  tooltipText: '复制成功',
  tooltipClassName: 'bg-[#2B2B2B] text-white after:border-t-[#2B2B2B]',
  icon: React.createElement('img', { src: '/new/NW_icon_copy.svg', alt: '' }),
};

const renderButton = (props: React.ComponentProps<typeof CopyButton> = customProps) => {
  hooks.stateIndex = 0;
  const tree = CopyButton(props) as React.ReactElement<{ children: React.ReactNode }>;
  const button = React.Children.toArray(tree.props.children).find(
    (child): child is React.ReactElement<React.ButtonHTMLAttributes<HTMLButtonElement>> => (
      React.isValidElement(child) && child.type === 'button'
    ),
  );
  if (!button) throw new Error('Copy button is missing');
  return { button: button.props, html: renderToStaticMarkup(tree) };
};

const mouseEvent = {} as React.MouseEvent<HTMLButtonElement>;
const focusEvent = {} as React.FocusEvent<HTMLButtonElement>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  hooks.state = [];
  hooks.stateIndex = 0;
  hooks.timerRef.current = null;
  hooks.cleanup = undefined;
  vi.stubGlobal('window', { setTimeout, clearTimeout });
  vi.mocked(copyTextToClipboard).mockResolvedValue(true);
});

afterEach(() => {
  hooks.cleanup?.();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('CopyButton', () => {
  test('keeps the legacy icon and does not add a hover tooltip by default', () => {
    const props = { value: 'enterprise-id' };
    const initial = renderButton(props);
    initial.button.onMouseEnter?.(mouseEvent);
    initial.button.onFocus?.(focusEvent);
    const html = renderButton(props).html;

    expect(html).toContain('icon-ico_fuzhi1 copy-button-icon');
    expect(html).not.toContain('role="tooltip"');
    expect(html).not.toContain('aria-describedby');
  });

  test('shows the custom tooltip and supplied icon on hover and hides it on leave', () => {
    const initial = renderButton();
    expect(initial.html).toContain('src="/new/NW_icon_copy.svg"');
    expect(initial.html).not.toContain('role="tooltip"');

    initial.button.onMouseEnter?.(mouseEvent);
    const hovered = renderButton();
    expect(hovered.html).toContain('role="tooltip"');
    expect(hovered.html).toContain('aria-describedby="copy-tooltip-test"');
    expect(hovered.html).toContain('bg-[#2B2B2B] text-white after:border-t-[#2B2B2B]');
    expect(hovered.html).toContain('>点击复制ID</span>');
    expect(hovered.html).not.toContain('icon-ico_fuzhi1');

    hovered.button.onMouseLeave?.(mouseEvent);
    expect(renderButton().html).not.toContain('role="tooltip"');
  });

  test('supports keyboard focus, blur, and Escape dismissal', () => {
    renderButton().button.onFocus?.(focusEvent);
    expect(renderButton().html).toContain('>点击复制ID</span>');

    renderButton().button.onBlur?.(focusEvent);
    expect(renderButton().html).not.toContain('role="tooltip"');

    renderButton().button.onFocus?.(focusEvent);
    renderButton().button.onKeyDown?.({ key: 'Escape' } as React.KeyboardEvent<HTMLButtonElement>);
    expect(renderButton().html).not.toContain('role="tooltip"');
  });

  test('copies only the ID, temporarily shows success, and restores the hover hint', async () => {
    renderButton().button.onMouseEnter?.(mouseEvent);
    renderButton().button.onClick?.(mouseEvent);
    await Promise.resolve();

    expect(copyTextToClipboard).toHaveBeenCalledWith('7235427543625');
    const copied = renderButton().html;
    expect(copied).toContain('>复制成功</span>');
    expect(copied).not.toContain('>点击复制ID</span>');
    expect(copied.match(/role="tooltip"/g)).toHaveLength(1);

    vi.advanceTimersByTime(1200);
    expect(renderButton().html).toContain('>点击复制ID</span>');
  });

  test('preserves the legacy success message and tooltip appearance', async () => {
    const props = { value: 'enterprise-id' };
    renderButton(props).button.onClick?.(mouseEvent);
    await Promise.resolve();

    expect(renderButton(props).html).toContain('class="copy-tooltip absolute bottom-full');
    expect(renderButton(props).html).toContain('>复制成功</span>');
    vi.advanceTimersByTime(1200);
    expect(renderButton(props).html).not.toContain('role="tooltip"');
  });

  test('does not report success when copying fails', async () => {
    vi.mocked(copyTextToClipboard).mockResolvedValue(false);
    renderButton().button.onMouseEnter?.(mouseEvent);
    renderButton().button.onClick?.(mouseEvent);
    await Promise.resolve();

    expect(renderButton().html).toContain('>点击复制ID</span>');
    expect(renderButton().html).not.toContain('>复制成功</span>');
    expect(vi.getTimerCount()).toBe(0);
  });

  test('does not copy or show a hint while disabled', () => {
    const props = { ...customProps, disabled: true };
    const initial = renderButton(props);
    initial.button.onClick?.(mouseEvent);
    initial.button.onMouseEnter?.(mouseEvent);
    initial.button.onFocus?.(focusEvent);

    expect(copyTextToClipboard).not.toHaveBeenCalled();
    expect(renderButton(props).html).toContain('disabled=""');
    expect(renderButton(props).html).not.toContain('role="tooltip"');
  });

  test('restarts the success timeout after repeated copies', async () => {
    renderButton().button.onClick?.(mouseEvent);
    await Promise.resolve();
    vi.advanceTimersByTime(600);
    renderButton().button.onClick?.(mouseEvent);
    await Promise.resolve();

    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(600);
    expect(renderButton().html).toContain('>复制成功</span>');
    vi.advanceTimersByTime(600);
    expect(renderButton().html).not.toContain('role="tooltip"');
  });

  test('clears the success timer when the menu unmounts', async () => {
    renderButton().button.onClick?.(mouseEvent);
    await Promise.resolve();
    expect(vi.getTimerCount()).toBe(1);

    hooks.cleanup?.();
    expect(vi.getTimerCount()).toBe(0);
  });
});
