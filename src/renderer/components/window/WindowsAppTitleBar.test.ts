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
    const captionButton = (label: string): string => {
      const match = html.match(new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`));
      expect(match, `caption button ${label} missing`).not.toBeNull();
      return match![0];
    };

    // 标题栏已从 Windows 原生方角 caption（w-[46px]、关闭键 hover 纯红）改成统一的
    // 圆角小方块按钮；这里保的是"三个键尺寸/字形/圆角一致"，不是旧的像素值。
    // 注意标题栏里还有别的 h-8 w-8 按钮（侧边栏开关），所以按 aria-label 逐个取，
    // 不能对整个 HTML 计数。
    for (const label of ['Minimize', 'Maximize', 'Close']) {
      const button = captionButton(label);
      expect(button).toContain('h-8 w-8');
      expect(button).toContain('rounded-lg');
      expect(button).toContain('non-draggable');
      expect(button).toContain('hover:bg-');
    }
    expect(html.match(/h-3 w-3/g)).toHaveLength(3);
    expect(html).toContain('bg-surface-raised pl-3');
  });
});
