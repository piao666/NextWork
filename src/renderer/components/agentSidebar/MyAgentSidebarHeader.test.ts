import { readFileSync } from 'node:fs';
import path from 'node:path';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';

import MyAgentSidebarHeader from './MyAgentSidebarHeader';

test.each([false, true])('task section keeps muted normal text and a four-pixel icon gap when expanded=%s', (isExpanded) => {
  const html = renderToStaticMarkup(React.createElement(MyAgentSidebarHeader, {
    isExpanded,
    onCreateAgent: vi.fn(),
    onToggleExpanded: vi.fn(),
    showCreateAgentButton: false,
  }));
  const button = html.match(/<button[^>]*>/)?.[0];

  expect(button).toContain('gap-1 ');
  expect(button).toContain('font-[400] leading-[18px] text-[#797979]');
  expect(button).toContain('py-0');
  expect(html).toContain('h-[26px]');
  expect(html).not.toContain('agent-sidebar-section-mask');
  expect(html).toContain('sidebar-section-heading');
  expect(button).toContain(`aria-expanded="${isExpanded}"`);
  expect(html).toContain('data-icon="icon-icon_xiala"');
});

test('the sticky section does not cover the first employee hover corners', () => {
  const css = readFileSync(path.resolve('src/renderer/index.css'), 'utf8');
  expect(css).not.toContain('.agent-sidebar-section-mask::after');
  const skinCss = readFileSync(path.resolve('src/renderer/components/skin/skinPresentation.css'), 'utf8');
  expect(skinCss).not.toContain('.agent-sidebar-section-mask::after');
});

test('pinned tasks use the same unobstructed header height as my tasks', () => {
  const source = readFileSync(path.resolve('src/renderer/components/agentSidebar/MyAgentSidebarTree.tsx'), 'utf8');
  const pinnedHeader = source.match(/<div data-skin-sidebar-section="pinned"[^>]*>/)?.[0];
  expect(pinnedHeader).toBeDefined();
  expect(pinnedHeader).not.toContain('agent-sidebar-section-mask');
  expect(pinnedHeader).toContain('sticky top-0 z-30 h-[26px]');
  expect(source).toContain('font-[400] leading-[18px] text-[#797979]');
});
test('keeps the reviewed section alignment before the first employee task', () => {
  const tree = readFileSync(path.resolve('src/renderer/components/agentSidebar/MyAgentSidebarTree.tsx'), 'utf8');
  const employee = readFileSync(path.resolve('src/renderer/components/agentSidebar/AgentTreeNode.tsx'), 'utf8');
  expect(tree).toContain('className="w-full min-w-0 pb-3"');
  expect(employee).toContain('group sticky top-[26px]');
  expect(employee).toContain('flex-col gap-0 pt-0');
  expect(employee).not.toContain('agent-sidebar-sticky-mask');
  expect(employee).not.toContain('flex-col gap-0 pt-[4px]');
  expect(employee).not.toContain('flex-col gap-0 pt-[6px]');
  expect(tree).not.toContain('pt-[10px]');
  expect(employee).not.toContain('pt-[10px]');
});
