import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';

import { i18nService } from '../../services/i18n';
import { CoworkSessionStatusValue } from '../../types/cowork';
import { SidebarMenuIconName } from '../icons/SidebarMenuIcon';
import AgentTaskRow from './AgentTaskRow';
import { AgentSidebarIndicator } from './constants';
import type { AgentSidebarTaskNode } from './types';

const makeTask = (
  isScheduledTask: boolean,
  overrides: Partial<AgentSidebarTaskNode> = {},
): AgentSidebarTaskNode => ({
  id: isScheduledTask ? 'scheduled-session' : 'regular-session',
  agentId: 'main',
  title: isScheduledTask ? '[定时] Daily summary' : 'Regular task',
  isScheduledTask,
  status: 'completed',
  pinned: false,
  pinOrder: null,
  updatedAt: 200,
  createdAt: 100,
  indicator: AgentSidebarIndicator.None,
  isSelected: false,
  ...overrides,
});

const renderTask = (
  isScheduledTask: boolean,
  overrides: Partial<AgentSidebarTaskNode> = {},
  isSelectionDisabled = false,
) => renderToStaticMarkup(
  React.createElement(AgentTaskRow, {
    task: makeTask(isScheduledTask, overrides),
    isBatchMode: false,
    isSelected: false,
    isSelectionDisabled,
    onSelect: vi.fn(),
    onDelete: vi.fn(async () => {}),
    onShare: vi.fn(async () => {}),
    onTogglePin: vi.fn(async () => {}),
    onRename: vi.fn(async () => {}),
    onToggleSelection: vi.fn(),
    onEnterBatchMode: vi.fn(),
  }),
);

test('scheduled task rows show a localized accessible clock marker without marking regular rows', () => {
  const originalLanguage = i18nService.getLanguage();
  try {
    i18nService.setLanguage('zh', { persist: false });
    const zhScheduledHtml = renderTask(true);
    expect(zhScheduledHtml).toContain('aria-label="定时任务"');
    expect(zhScheduledHtml).toContain('title="定时任务"');
    expect(zhScheduledHtml).toContain('role="img"');
    expect(zhScheduledHtml).toContain(`${SidebarMenuIconName.ScheduledTask} h-3.5 w-3.5`);
    expect(zhScheduledHtml).toMatch(/role="img"[^>]*>\s*<svg/);
    expect(zhScheduledHtml).toContain('Daily summary');
    expect(zhScheduledHtml).not.toContain('[定时]');

    i18nService.setLanguage('en', { persist: false });
    const enScheduledHtml = renderTask(true);
    expect(enScheduledHtml).toContain('aria-label="Scheduled task"');
    expect(enScheduledHtml).toContain('title="Scheduled task"');
    expect(renderTask(false)).not.toContain('aria-label="Scheduled task"');
  } finally {
    i18nService.setLanguage(originalLanguage, { persist: false });
  }
});

test('scheduled clocks match the error marker visual size inside the unchanged leading slot', () => {
  const scheduledHtml = renderTask(true);
  const scheduledMarker = scheduledHtml.match(/<span[^>]*role="img"[^>]*>\s*<svg[^>]*>/)?.[0];
  expect(scheduledMarker).toContain('inline-flex h-4 w-4');
  expect(scheduledMarker).toContain('items-center justify-center');
  expect(scheduledMarker).toContain(`${SidebarMenuIconName.ScheduledTask} h-3.5 w-3.5`);

  const errorHtml = renderTask(false, { status: CoworkSessionStatusValue.Error });
  const errorIcon = errorHtml.match(/<svg\b[^>]*class="[^"]*text-\[#F00E0E\][^"]*"[^>]*>/)?.[0];
  expect(errorIcon).toContain('h-4 w-4');
  expect(errorIcon).toContain('viewBox="0 0 1088 1024"');
});

test('task rows and hidden action controls remain keyboard reachable', () => {
  const html = renderTask(false);
  expect(html).toContain('role="treeitem"');
  expect(html).toContain('tabindex="0"');
  expect(html).toContain('focus-visible:opacity-100');
});

test.each([false, true])('task selection increases title weight by 100 and enables the shared background (pinned=%s)', (pinned) => {
  const idleHtml = renderTask(false, { pinned });
  const selectedHtml = renderTask(false, { isSelected: true, pinned });

  expect(idleHtml).toContain('text-[#181818]');
  expect(selectedHtml).toContain('text-[#181818]');
  expect(idleHtml).toContain('class="sidebar-task-title truncate font-[400]">Regular task</span>');
  expect(selectedHtml).toContain('class="sidebar-task-title truncate font-[500]">Regular task</span>');
  expect(idleHtml).toContain('aria-selected="false"');
  expect(selectedHtml).toContain('aria-selected="true"');
  for (const html of [idleHtml, selectedHtml]) {
    const row = html.match(/<div[^>]*role="treeitem"[^>]*>/)?.[0];
    expect(row).toContain('sidebar-interactive-row');
    expect(row).toContain('sidebar-task-row');
    expect(row).not.toContain('bg-surface-raised');
    expect(row).not.toContain('sidebar-navigation-item-selected');
  }
});

test('a disabled selected task keeps normal title weight and opts out of the Windows override', () => {
  const html = renderTask(false, { isSelected: true }, true);
  expect(html).toContain('aria-selected="true"');
  expect(html).toContain('aria-disabled="true"');
  expect(html).toContain('class="sidebar-task-title truncate font-[400]">Regular task</span>');
  expect(html).not.toContain('font-[500]');
});

test('task rows render running, completed, and error status markers in the fixed leading slot', () => {
  const runningHtml = renderTask(false, {
    status: CoworkSessionStatusValue.Running,
    indicator: AgentSidebarIndicator.Running,
  });
  expect(runningHtml).toContain('src="/icon_loading.png"');
  expect(runningHtml).toContain('animate-spin');
  expect(runningHtml).toContain('[animation-direction:reverse]');
  expect(runningHtml).toContain('h-3 w-3 animate-spin');

  const completedHtml = renderTask(false, {
    status: CoworkSessionStatusValue.Completed,
    indicator: AgentSidebarIndicator.CompletedUnread,
  });
  expect(completedHtml).toContain('h-[7px] w-[7px] rounded-full bg-[#179958]');
  expect(completedHtml).not.toContain('bg-blue-500');

  const viewedCompletedHtml = renderTask(false, {
    status: CoworkSessionStatusValue.Completed,
    indicator: AgentSidebarIndicator.None,
  });
  expect(viewedCompletedHtml).not.toContain('bg-[#179958]');

  const errorHtml = renderTask(false, { status: CoworkSessionStatusValue.Error });
  expect(errorHtml).toContain('viewBox="0 0 1088 1024"');
  expect(errorHtml).toContain('text-[#F00E0E]');
  const errorIcon = errorHtml.match(/<svg\b[^>]*class="[^"]*text-\[#F00E0E\][^"]*"[^>]*>/)?.[0];
  expect(errorIcon).toContain('h-4 w-4');
});

test('the leading slot shows the status marker instead of the task type marker', () => {
  const originalLanguage = i18nService.getLanguage();
  try {
    i18nService.setLanguage('zh', { persist: false });
    // 定时任务失败时时钟会盖住红色告警，因此状态标记优先，类型标记让位。
    const failingScheduledHtml = renderTask(true, { status: CoworkSessionStatusValue.Error });
    expect(failingScheduledHtml).toContain('text-[#F00E0E]');
    expect(failingScheduledHtml).not.toContain('aria-label="定时任务"');

    const runningScheduledHtml = renderTask(true, {
      status: CoworkSessionStatusValue.Running,
      indicator: AgentSidebarIndicator.Running,
    });
    expect(runningScheduledHtml).toContain('src="/icon_loading.png"');
    expect(runningScheduledHtml).not.toContain('aria-label="定时任务"');

    const failingImHtml = renderTask(false, {
      title: '[微信] group:o9cq',
      imPlatform: 'weixin',
      status: CoworkSessionStatusValue.Error,
    });
    expect(failingImHtml).toContain('text-[#F00E0E]');
    expect(failingImHtml).not.toContain('aria-label="微信"');

    // 无状态标记时类型标记照常显示。
    const idleScheduledHtml = renderTask(true);
    expect(idleScheduledHtml).toContain('aria-label="定时任务"');
  } finally {
    i18nService.setLanguage(originalLanguage, { persist: false });
  }
});

test('task row actions keep the overflow menu immediately before the pin action', () => {
  const html = renderTask(false);
  const overflowIndex = html.indexOf(i18nService.t('coworkSessionActions'));
  const pinIndex = html.indexOf(i18nService.t('coworkPinSession'));

  expect(overflowIndex).toBeGreaterThan(-1);
  expect(pinIndex).toBeGreaterThan(overflowIndex);
});

test('IM task rows show platform icons and hide matching title prefixes', () => {
  const originalLanguage = i18nService.getLanguage();
  try {
    i18nService.setLanguage('zh', { persist: false });
    const html = renderTask(false, {
      title: '[微信] group:o9cq',
      imPlatform: 'weixin',
    });
    expect(html).toContain('src="weixin.png"');
    expect(html).toContain('h-4 w-4 rounded-full object-contain');
    expect(html).toContain('items-center justify-center overflow-hidden rounded-full');
    expect(html).toContain('aria-label="微信"');
    expect(html).toContain('group:o9cq');
    expect(html).not.toContain('[微信]');
  } finally {
    i18nService.setLanguage(originalLanguage, { persist: false });
  }
});

test.each([
  ['feishu', '[飞书] task', 'icon-NW_icon_feishu'],
  ['qq', '[QQ] task', 'icon-NW_icon_QQ'],
  ['dingtalk', '[钉钉] task', 'icon-NW_icon_dingding'],
] as const)('uses the requested iconfont artwork for %s task rows', (imPlatform, title, iconName) => {
  const html = renderTask(false, { imPlatform, title });
  expect(html).toContain(iconName);
  expect(html).toContain('h-4 w-4');
  expect(html).not.toContain(`src="${imPlatform}`);
});

test('WeCom tasks use the supplied SVG while keeping error status markers higher priority', () => {
  const html = renderTask(false, { imPlatform: 'wecom' });
  expect(html).toContain('src="/new/NW_icon_wecom.svg"');
  expect(html).toContain('h-4 w-4 object-contain');
  expect(html).toContain('items-center justify-center overflow-hidden rounded-full');
  const errorHtml = renderTask(false, {
    imPlatform: 'wecom',
    status: CoworkSessionStatusValue.Error,
  });
  expect(errorHtml).toContain('text-[#F00E0E]');
  expect(errorHtml).not.toContain('NW_icon_wecom.svg');
});

test.each([false, true])('keeps pinned markers visible and reserves title space (pinned=%s)', (pinned) => {
  const html = renderTask(false, { pinned });
  const button = html.match(/<button[^>]*class="group\/pin [^"]*"[^>]*>/)?.[0];
  expect(button).toContain('text-[#8D8D8D]');
  expect(button).toContain('hover:text-[#181818]');
  expect(html).toContain('icon-NW_icon_zhiding');
  if (pinned) {
    expect(button).toContain('opacity-100');
    expect(button).not.toContain('opacity-0');
    expect(html).toContain('pr-7 hover:pr-[50px] focus-within:pr-[50px]');
    expect(html).toContain('icon-NW_icon_quxiaozhiding');
    const row = html.match(/<div[^>]*role="treeitem"[^>]*>/)?.[0];
    expect(row).toContain('group/task');
    expect(html).toContain('group-hover/task:hidden');
    expect(html).toContain('group-hover/task:block');
    expect(html).toContain('group-focus-visible/pin:block');
    expect(html).not.toContain('group-hover/pin:');
    expect(html).not.toContain('text-foreground/45');
  } else {
    expect(button).toContain('opacity-0 group-hover:pointer-events-auto group-hover:opacity-100');
    expect(html).not.toContain('icon-NW_icon_quxiaozhiding');
    expect(html).toContain('text-foreground/45');
  }
});

test.each([false, true])('the task menu button highlights like the pin button (pinned=%s)', (pinned) => {
  const html = renderTask(false, { pinned });
  const menuButton = html.match(/<button[^>]*class="inline-flex h-5 w-5 [^"]*"[^>]*>/)?.[0];
  expect(menuButton).toContain('text-[#8D8D8D]');
  expect(menuButton).toContain('hover:text-[#181818]');
  expect(menuButton).toContain('dark:hover:text-foreground');
  expect(menuButton).toContain('focus-visible:text-[#181818]');
  expect(menuButton).toContain('opacity-0 group-hover:opacity-100 focus-visible:opacity-100');
  expect(menuButton).not.toMatch(/\shover:opacity-/);
});
