import { readFileSync } from 'node:fs';
import path from 'node:path';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';

import MyAgentSidebarHeader from './MyAgentSidebarHeader';

test.each([false, true])('task section keeps muted normal text and a six-pixel icon gap when expanded=%s', (isExpanded) => {
  const html = renderToStaticMarkup(React.createElement(MyAgentSidebarHeader, {
    isExpanded,
    onCreateAgent: vi.fn(),
    onToggleExpanded: vi.fn(),
    showCreateAgentButton: false,
  }));
  const button = html.match(/<button[^>]*>/)?.[0];

  expect(button).toContain('gap-1.5');
  expect(button).toContain('font-normal leading-[18px] text-[#797979]');
  expect(button).toContain('py-0');
  expect(html).toContain('h-[18px]');
  expect(html).toContain('agent-sidebar-section-mask');
  expect(html).not.toContain('h-[30px]');
  expect(button).toContain(`aria-expanded="${isExpanded}"`);
  expect(html).toContain('data-icon="icon-icon_xiala"');
});

test('the sticky section masks the six-pixel gap without changing layout or blocking clicks', () => {
  const css = readFileSync(path.resolve('src/renderer/index.css'), 'utf8');
  const mask = css.match(/\.agent-sidebar-section-mask::after,[\s\S]*?\}/)?.[0];
  expect(mask).toContain('position: absolute');
  expect(mask).toContain('bottom: -6px');
  expect(mask).toContain('height: 6px');
  expect(mask).toContain('pointer-events: none');
  expect(mask).toContain('background-color: var(--sidebar-background)');
  const skinCss = readFileSync(path.resolve('src/renderer/components/skin/skinPresentation.css'), 'utf8');
  expect(skinCss).toMatch(/\.agent-sidebar-section-mask::after,[^}]*background: var\(--sidebar-skin-background\)[^}]*fixed !important/);
});

test('pinned tasks use the same sticky gap mask as my tasks', () => {
  const source = readFileSync(path.resolve('src/renderer/components/agentSidebar/MyAgentSidebarTree.tsx'), 'utf8');
  const pinnedHeader = source.match(/<div data-skin-sidebar-section="pinned"[^>]*>/)?.[0];
  expect(pinnedHeader).toBeDefined();
  expect(pinnedHeader).toContain('agent-sidebar-section-mask');
  expect(pinnedHeader).toContain('sticky top-0 z-30 h-[18px]');
});
test('section headings and employee task lists each have a six-pixel gap', () => {
  const tree = readFileSync(path.resolve('src/renderer/components/agentSidebar/MyAgentSidebarTree.tsx'), 'utf8');
  const employee = readFileSync(path.resolve('src/renderer/components/agentSidebar/AgentTreeNode.tsx'), 'utf8');
  expect(tree).toContain('className="w-full min-w-0 pt-[6px]"');
  expect(employee).toContain('flex-col gap-0 pt-[6px]');
  expect(tree).not.toContain('pt-[10px]');
  expect(employee).not.toContain('pt-[10px]');
});
