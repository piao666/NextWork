import { configureStore } from '@reduxjs/toolkit';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Provider } from 'react-redux';
import { expect, test, vi } from 'vitest';

import { i18nService } from '../../services/i18n';
import AgentTreeNode from './AgentTreeNode';
import type { AgentSidebarAgentNode } from './types';

test('new-task icon inherits its button theme foreground like the overflow icon', () => {
  const agent: AgentSidebarAgentNode = {
    id: 'test-agent',
    name: 'Test agent',
    icon: '',
    enabled: true,
    pinned: false,
    isExpanded: false,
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
      isSelected: false,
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
  expect(icon).toContain('h-3 w-3');
  expect(icon).not.toContain('text-');
  expect(html).toContain('opacity-0 group-hover:opacity-100');
});
