import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, test } from 'vitest';

import WindowsAppTitleBar from './WindowsAppTitleBar';

const originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');

afterEach(() => {
  if (originalWindowDescriptor) {
    Object.defineProperty(globalThis, 'window', originalWindowDescriptor);
    return;
  }
  Reflect.deleteProperty(globalThis, 'window');
});

const renderTitleBar = (
  platform: string,
  props: Partial<React.ComponentProps<typeof WindowsAppTitleBar>> = {},
) => {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { electron: { platform } },
  });

  return renderToStaticMarkup(React.createElement(WindowsAppTitleBar, {
    onToggleSidebar: () => undefined,
    ...props,
  }));
};

describe('WindowsAppTitleBar', () => {
  test('collapsed: no enterprise logo; keeps collapsed actions at content width', () => {
    const html = renderTitleBar('win32', {
      isSidebarCollapsed: true,
      onNewChat: () => undefined,
      updateBadge: React.createElement('button', null, 'Restart to update'),
    });

    expect(html).not.toContain('secondaryhomeicon');
    expect(html).not.toContain('style="width:220px"');
  });

  test.each([
    { sidebarWidth: 220, titleBarWidth: 196 },
    { sidebarWidth: 244, titleBarWidth: 220 },
    { sidebarWidth: 420, titleBarWidth: 396 },
  ])('keeps the expanded title bar aligned at sidebar width $sidebarWidth with fallback icon', ({ sidebarWidth, titleBarWidth }) => {
    const html = renderTitleBar('win32', { sidebarWidth });

    expect(html).toContain(`style="width:${titleBarWidth}px`);
    expect(html).toContain('secondaryhomeicon');
  });

  test.each(['darwin', 'linux'])('does not render on %s', (platform) => {
    expect(renderTitleBar(platform)).toBe('');
  });

  test('uses uniform Windows caption glyphs with full-size hit targets', () => {
    const html = renderTitleBar('win32');

    expect(html.match(/w-\[46px\]/g)).toHaveLength(3);
    expect(html.match(/h-3 w-3/g)).toHaveLength(3);
    expect(html.match(/hover:bg-surface/g)).toHaveLength(3);
    expect(html).toContain('aria-label="Minimize"');
    expect(html).toContain('aria-label="Maximize"');
    expect(html).toContain('aria-label="Close"');
    expect(html).toContain('bg-surface-raised pl-3');
  });
});
