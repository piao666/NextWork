import { readFileSync } from 'node:fs';
import path from 'node:path';

import postcss from 'postcss';
import { expect, test } from 'vitest';

const css = postcss.parse(readFileSync(path.resolve('src/renderer/index.css'), 'utf8').replace(/\r\n/g, '\n'));

const declarationsFor = (selector: string) => {
  const declarations: Record<string, string> = {};
  css.walkRules(selector, rule => {
    rule.walkDecls(declaration => { declarations[declaration.prop] = declaration.value; });
  });
  return declarations;
};

test('sidebar rows fill their container without doubling its 10px horizontal inset', () => {
  expect(declarationsFor('.agent-sidebar-row-box')).toEqual({ 'box-sizing': 'border-box', width: '100%' });
  const source = readFileSync(path.resolve('src/renderer/components/Sidebar.tsx'), 'utf8');
  expect(source).toContain('space-y-0.5 px-[10px]');
  expect(source).toContain('overflow-y-auto px-2.5');
  expect(source).toContain('flex items-center px-5 pt-1');
  expect(source).toContain('sidebar-header-drag h-[92px] px-5 pt-5');
  expect(source).toContain('flex h-4 items-center justify-end gap-4');
});

test('sidebar default light palette does not override dark or custom skins', () => {
  const selectors: string[] = [];
  css.walkDecls('--sidebar-background', declaration => {
    if (declaration.value !== '#F3F4F6') return;
    const rule = declaration.parent as postcss.Rule;
    selectors.push(rule.selector);
    expect(rule.selector).toContain('html:where([data-theme="classic-light"]):not(.dark)');
    expect(rule.selector).toContain(':not(:where([data-skin-active="true"] *))');
    expect(declarationsFor(rule.selector)).toEqual({
      '--sidebar-background': '#F3F4F6',
      '--sidebar-row-hover': 'rgba(225, 227, 232, 0.5)',
      '--sidebar-row-selected': '#E1E3E8',
    });
  });
  expect(selectors).toHaveLength(1);
});

test('navigation selection uses semibold text while unselected items keep normal text', () => {
  expect(declarationsFor('.sidebar-navigation-item')['font-weight']).toBe('400');
  expect(declarationsFor('.sidebar-interactive-row:hover')['background-color']).toBe('var(--sidebar-row-hover)');
  expect(declarationsFor('.sidebar-navigation-item-selected,\n.sidebar-navigation-item-selected:hover')).toEqual({
    'background-color': 'var(--sidebar-row-selected)',
    'font-weight': '600',
  });
  const skinCss = readFileSync(path.resolve('src/renderer/components/skin/skinPresentation.css'), 'utf8');
  expect(skinCss).toContain(':is([aria-current="page"], [aria-selected="true"]):not([role="treeitem"])');
});

test('new task uses the selected navigation appearance only on the main agent home page', () => {
  const source = readFileSync(path.resolve('src/renderer/components/Sidebar.tsx'), 'utf8');
  expect(source).toMatch(/const isNewTaskSelected = activeView === 'cowork'\s*&& !currentSessionId\s*&& normalizeAgentId\(currentAgentId\) === AgentId\.Main;/);
  const button = source.match(/<button\s+type="button"\s+data-onboarding-target="new-task"[\s\S]*?<\/button>/)?.[0];
  expect(button).toContain('className={isNewTaskSelected ? activeSidebarNavItemClassName : sidebarNavItemClassName}');
  expect(button).toContain("aria-current={isNewTaskSelected ? 'page' : undefined}");
});

test('sidebar scrolling does not fade the first task below sticky employee headers', () => {
  const source = readFileSync(path.resolve('src/renderer/components/Sidebar.tsx'), 'utf8');
  expect(source).not.toContain('data-skin-sidebar-scroll-fade');
  expect(source).not.toContain('agentScrollEdges');
  expect(source).toContain('scrollbar-hidden h-full overflow-y-auto px-2.5 pb-10');
  const tree = readFileSync(path.resolve('src/renderer/components/agentSidebar/AgentTreeNode.tsx'), 'utf8');
  expect(tree).toContain('agent-sidebar-sticky-mask');
});

test('selected task rows share the navigation background without changing employee headers', () => {
  expect(declarationsFor('.sidebar-task-row[aria-selected="true"]:not([aria-disabled="true"]),\n.sidebar-task-row[aria-selected="true"]:not([aria-disabled="true"]):hover')).toEqual({
    'background-color': 'var(--sidebar-row-selected)',
  });
});

test('macOS native controls use the same left edge and centerline as the preview', () => {
  const source = readFileSync(path.resolve('src/main/main.ts'), 'utf8');
  expect(source).toContain('trafficLightPosition: { x: 20, y: 22 }');
  expect(22 + 12 / 2).toBe(20 + 16 / 2);
});

test('sidebar menu and settings glyphs are 16px without resizing the profile avatar', () => {
  const source = readFileSync(path.resolve('src/renderer/components/Sidebar.tsx'), 'utf8');
  expect(source).toContain("const sidebarMenuIconClassName = 'h-4 w-4 shrink-0");
  expect(source).toContain('<SkillSelectionIcon className={sidebarMenuIconClassName} fitToBounds />');
  expect(source).toContain("style={{ color: '#6B6B6B', fontSize: 16, lineHeight: 1 }}");
  expect(source).toContain('style={{ fontSize: 16, lineHeight: 1 }}');
  expect(source).toContain('width: 32, height: 32');
  expect(declarationsFor('.iconfont.copy-button-icon.sidebar-copy-btn-sm')).toEqual({
    width: '16px',
    height: '16px',
    'font-size': '16px',
  });
});

test('my tasks has a 26px gap whether preceded by navigation or pinned employees', () => {
  const sidebar = readFileSync(path.resolve('src/renderer/components/Sidebar.tsx'), 'utf8');
  const tree = readFileSync(path.resolve('src/renderer/components/agentSidebar/MyAgentSidebarTree.tsx'), 'utf8');
  expect(sidebar).toContain("showHeaderRow ? 'shrink-0 pb-[26px]' : 'shrink-0 pb-[26px] pt-[60px]'");
  expect(tree).toMatch(/hasPinnedAgents && \(\s*<div className="mb-\[26px\] w-full min-w-0">/);
});

test('menu icons have a 4px label gap and expand-more text aligns with task titles', () => {
  const sidebar = readFileSync(path.resolve('src/renderer/components/Sidebar.tsx'), 'utf8');
  const employee = readFileSync(path.resolve('src/renderer/components/agentSidebar/AgentTreeNode.tsx'), 'utf8');
  const task = readFileSync(path.resolve('src/renderer/components/agentSidebar/AgentTaskRow.tsx'), 'utf8');
  const expand = readFileSync(path.resolve('src/renderer/components/agentSidebar/ExpandAgentTasksRow.tsx'), 'utf8');
  expect(sidebar).toContain('sidebar-navigation-item flex h-[30px] items-center gap-1 rounded-md');
  expect(employee).toContain('cursor-pointer items-center gap-1 rounded-md');
  expect(task).toContain("isBatchMode ? 'pl-2.5' : 'pl-[30px]'");
  expect(expand).toContain('rounded-md pl-[30px] pr-2.5');
});

test('enterprise name is bold and the bottom enterprise logo is cropped into a circle', () => {
  const source = readFileSync(path.resolve('src/renderer/components/Sidebar.tsx'), 'utf8');
  expect(source).toContain('text-[18px] font-bold leading-[22px]');
  expect(source).toMatch(/<WebpLogo\s+iconUrl=\{logoUrl\}\s+className="rounded-full"/);
  expect(source).toContain("style={{ width: 32, height: 32, objectFit: 'cover' }}");
});

test('the skills flyout uses matching 16px font glyphs and explicit 400-weight labels', () => {
  const source = readFileSync(path.resolve('src/renderer/components/Sidebar.tsx'), 'utf8');
  const menu = source.slice(source.indexOf('{skillsMenuPosition && ('), source.indexOf("reportSidebarAction('open_agents'"));
  expect(menu).toContain("icon: 'icon-NW_icon_jineng1'");
  expect(menu).toContain("icon: 'icon-NW_icon_lianjieqi'");
  expect(menu).toContain("icon: 'icon-NW_icon_zhuanjiataojian'");
  expect(menu).toContain('iconfont ${item.icon} inline-flex h-4 w-4 shrink-0');
  expect(menu).toContain('style={{ fontSize: 16, lineHeight: 1 }}');
  expect(menu).toContain('<span className="font-[400]">{item.label}</span>');
  expect(menu).not.toContain('<SkillSelectionIcon');
});
