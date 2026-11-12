import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { i18nService } from '../../services/i18n';
import { DEFAULT_SIDEBAR_WIDTH } from '../agentSidebar/constants';
import SidebarMenuIcon, { SidebarMenuIconName } from '../icons/SidebarMenuIcon';
import WindowsAppTitleBar from './WindowsAppTitleBar';

const originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');

afterEach(() => {
  vi.unstubAllEnvs();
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
  test.each([true, false])('does not show simulated traffic lights in development=%s', (isDevelopment) => {
    vi.stubEnv('DEV', isDevelopment);
    const html = renderTitleBar('win32');
    expect(html).not.toContain('data-sidebar-traffic-lights-preview');
    expect(html).not.toContain('bg-[#FF5F57]');
    expect(html).not.toContain('bg-[#FEBC2E]');
    expect(html).not.toContain('bg-[#28C840]');
    expect(html).toContain('flex shrink-0 items-center gap-4');
    expect(html).toContain('bg-[var(--sidebar-background)] px-5');
    expect(renderTitleBar('win32', { isSidebarCollapsed: true })).not.toContain('data-sidebar-traffic-lights-preview');
    expect(renderTitleBar('darwin')).toBe('');
  });

  test('defaults to a 260px sidebar with a 64px control row and bold enterprise name', () => {
    const html = renderTitleBar('win32', { systemName: 'Example Enterprise' });

    expect(DEFAULT_SIDEBAR_WIDTH).toBe(260);
    expect(html).toContain(`style="width:${DEFAULT_SIDEBAR_WIDTH}px"`);
    expect(html).toContain('flex h-16 w-full shrink-0 items-center');
    expect(html).toContain('h-[102px]');
    expect(html).toContain('text-[18px] font-bold');
  });

  test('collapsed: no enterprise name; keeps collapsed actions at content width', () => {
    const html = renderTitleBar('win32', {
      isSidebarCollapsed: true,
      onNewChat: () => undefined,
      updateBadge: React.createElement('button', null, 'Restart to update'),
    });

    expect(html).not.toContain('Example Enterprise');
    expect(html).not.toContain('style="width:220px"');
    const expectedIcon = renderToStaticMarkup(React.createElement(SidebarMenuIcon, {
      name: SidebarMenuIconName.NewTask,
      className: 'h-4 w-4',
    }));
    expect(html).toContain(expectedIcon);
  });

  test.each([
    { sidebarWidth: 220, titleBarWidth: 220 },
    { sidebarWidth: 244, titleBarWidth: 244 },
    { sidebarWidth: 420, titleBarWidth: 420 },
  ])('keeps the expanded title bar aligned at sidebar width $sidebarWidth with enterprise name', ({ sidebarWidth, titleBarWidth }) => {
    const html = renderTitleBar('win32', {
      sidebarWidth,
      systemName: 'Example Enterprise',
      appVersion: '0.3.10',
    });

    expect(html).toContain(`style="width:${titleBarWidth}px`);
    expect(html).toContain('Example Enterprise');
    expect(html).toContain('0.3.10');
    expect(html).toContain(`aria-label="${i18nService.t('search')}"`);
    expect(html).not.toContain('secondaryhomeicon');
  });

  test.each(['darwin', 'linux'])('does not render on %s', (platform) => {
    expect(renderTitleBar(platform)).toBe('');
  });

  test('uses uniform Windows caption glyphs with full-size hit targets', () => {
    const html = renderTitleBar('win32', { appVersion: '0.3.10' });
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
    expect(html).toContain('h-16 shrink-0 items-center justify-end bg-surface-raised px-3');
    expect(html).toContain('absolute left-0 top-0 z-10 flex shrink-0 h-[102px]');
    expect(html).toContain('bg-[var(--sidebar-background)] px-5');
    expect(html).toContain('h-16 w-full shrink-0 items-center justify-end');
    expect(html).toContain('flex h-[38px] min-w-0 flex-col gap-1 self-stretch');
    expect(html).toContain('text-[18px] font-bold leading-[22px] text-[#181818]');
    expect(html).toContain('text-xs font-normal leading-3 text-[#797979]');
  });
});
