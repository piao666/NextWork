import { configureStore } from '@reduxjs/toolkit';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Provider } from 'react-redux';
import { expect, test, vi } from 'vitest';

import { i18nService } from '../../services/i18n';
import { CoworkSessionStatusValue } from '../../types/cowork';
import AgentTreeNode from './AgentTreeNode';
import { AgentSidebarIndicator } from './constants';
import type { AgentSidebarAgentNode, AgentSidebarTaskNode } from './types';

test.each([[false, false], [false, true], [true, false], [true, true]])('employee selected=%s expanded=%s keeps hover-only appearance without covering tasks', (isSelected, isExpanded) => {
  const agent: AgentSidebarAgentNode = {
    id: 'test-agent',
    name: 'Test agent',
    icon: '',
    enabled: true,
    pinned: false,
    isExpanded,
    isTaskListExpanded: false,
    canExpandTasks: false,
    canCollapseTasks: false,
    isLoadingTasks: false,
    hasLoadError: false,
    tasks: [],
  };
  const store = configureStore({ reducer: () => ({ agent: { currentAgentId: agent.id } }) });
  const onAction = vi.fn();
  const onAsyncAction = vi.fn(async () => {});
  const html = renderToStaticMarkup(React.createElement(Provider, {
    store,
    children: React.createElement(AgentTreeNode, {
      agent,
      isSelected,
      isBatchMode: false,
      batchAgentId: null,
      selectedKeys: new Set<string>(),
      onToggleExpanded: onAction,
      onCreateTask: onAction,
      onDeleteAgent: onAsyncAction,
      onToggleAgentPin: onAsyncAction,
      onRetryLoadTasks: onAction,
      onLoadMoreTasks: onAction,
      onCollapseTasks: onAction,
      onSelectTask: onAction,
      onDeleteTask: onAsyncAction,
      onShareTask: onAsyncAction,
      onToggleTaskPin: onAsyncAction,
      onRenameTask: onAsyncAction,
      onToggleSelection: onAction,
      onEnterBatchMode: onAction,
    }),
  }));
  const buttons = html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? [];
  const newTaskButton = buttons.find(button => button.includes(`aria-label="${i18nService.t('myAgentSidebarNewTask')}"`));
  const overflowButton = buttons.find(button => button.includes(`aria-label="${i18nService.t('coworkSessionActions')}"`));
  const icon = newTaskButton?.match(/<svg\b[^>]*>/)?.[0];

  expect(newTaskButton).toContain('text-foreground');
  expect(overflowButton).toContain('text-foreground');
  expect(icon).toContain('fill="currentColor"');
  expect(icon).toContain('h-4 w-4');
  expect(overflowButton?.match(/<svg\b[^>]*>/)?.[0]).toContain('h-4 w-4');
  expect(html).toContain('inline-block h-4 w-4');
  expect(icon).not.toContain('text-');
  expect(html).toContain('opacity-0 group-hover:pointer-events-auto group-hover:opacity-100');
  expect(html).not.toContain('group-focus-within:pointer-events-auto');
  expect(html).not.toContain('group-focus-within:opacity-100');
  expect(html).toContain('sidebar-agent-actions absolute right-1');
  expect(newTaskButton).toContain('hover:text-[#181818]');
  expect(html).toContain('pr-2.5 hover:pr-[50px]');
  expect(html).not.toContain('focus-within:pr-[50px]');
  expect(html).toContain('sidebar-interactive-row');
  expect(html).toContain('truncate font-[400] text-[#191A1A]');
  expect(html).not.toContain('font-medium');
  expect(html).not.toContain('sidebar-navigation-item-selected');
  expect(html).not.toContain('agent-sidebar-sticky-mask');
  if (isExpanded) {
    expect(html).toContain('flex-col gap-0 pt-0');
  }
});


test('selecting an older task preserves its position instead of moving it above pinned or newer tasks', () => {
  const tasks: AgentSidebarTaskNode[] = [
    { id: 'newer', pinned: false, updatedAt: 300 },
    { id: 'older', pinned: false, updatedAt: 200 },
    { id: 'pinned', pinned: true, updatedAt: 100 },
  ].map((task) => ({
    ...task,
    agentId: 'test-agent',
    title: task.id,
    createdAt: 100,
    isScheduledTask: false,
    status: CoworkSessionStatusValue.Completed,
    indicator: AgentSidebarIndicator.None,
    isSelected: false,
  }));
  const store = configureStore({ reducer: () => ({ agent: { currentAgentId: 'test-agent' } }) });
  const onAction = vi.fn();
  const onAsyncAction = vi.fn(async () => {});
  const renderOrder = (selectedId: string) => {
    const agent: AgentSidebarAgentNode = {
      id: 'test-agent', name: 'Test agent', icon: '', enabled: true, pinned: false,
      isExpanded: true, isTaskListExpanded: true, canExpandTasks: false,
      canCollapseTasks: false, isLoadingTasks: false, hasLoadError: false,
      tasks: tasks.map((task) => ({ ...task, isSelected: task.id === selectedId })),
    };
    const html = renderToStaticMarkup(React.createElement(Provider, {
      store,
      children: React.createElement(AgentTreeNode, {
        agent, isSelected: true, isBatchMode: false, batchAgentId: null, selectedKeys: new Set<string>(),
        onToggleExpanded: onAction, onCreateTask: onAction, onDeleteAgent: onAsyncAction,
        onToggleAgentPin: onAsyncAction, onRetryLoadTasks: onAction, onLoadMoreTasks: onAction,
        onCollapseTasks: onAction, onSelectTask: onAction, onDeleteTask: onAsyncAction,
        onShareTask: onAsyncAction, onToggleTaskPin: onAsyncAction, onRenameTask: onAsyncAction,
        onToggleSelection: onAction, onEnterBatchMode: onAction,
      }),
    }));
    expect(html).toContain('data-agent-task-group="test-agent"');
    return [...html.matchAll(/data-agent-task-id="([^"]+)"/g)].map((match) => match[1]);
  };
  expect(renderOrder('')).toEqual(['pinned', 'newer', 'older']);
  expect(renderOrder('older')).toEqual(renderOrder(''));
  expect(renderOrder('newer')).toEqual(renderOrder(''));
});
