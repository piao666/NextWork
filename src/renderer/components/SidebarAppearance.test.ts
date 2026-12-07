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
  const source = readFileSync(path.resolve('src/renderer/components/Sidebar.tsx'), 'utf8') + readFileSync(path.resolve('src/renderer/components/SidebarView.tsx'), 'utf8');
  expect(source).toContain('space-y-0.5 px-[10px]');
  expect(source).toContain('overflow-y-auto px-2.5');
  expect(source).toContain('flex items-center pb-0 pl-5 pr-3 pt-1');
  expect(source).toContain('sidebar-header-drag h-[102px] px-5');
  expect(source).toContain('flex h-16 items-center justify-end gap-4');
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
  const source = readFileSync(path.resolve('src/renderer/components/Sidebar.tsx'), 'utf8') + readFileSync(path.resolve('src/renderer/components/SidebarView.tsx'), 'utf8');
  expect(source).toMatch(/const isNewTaskSelected = activeView === 'cowork'\s*&& !currentSessionId\s*&& normalizeAgentId\(currentAgentId\) === AgentId\.Main;/);
  const button = source.match(/<button\s+type="button"\s+data-onboarding-target="new-task"[\s\S]*?<\/button>/)?.[0];
  expect(button).toContain('className={isNewTaskSelected ? activeSidebarNavItemClassName : sidebarNavItemClassName}');
  expect(button).toContain("aria-current={isNewTaskSelected ? 'page' : undefined}");
});

test('sticky employee headers leave the first row hover corners unobstructed', () => {
  const source = readFileSync(path.resolve('src/renderer/components/Sidebar.tsx'), 'utf8') + readFileSync(path.resolve('src/renderer/components/SidebarView.tsx'), 'utf8');
  expect(source).not.toContain('data-skin-sidebar-scroll-fade');
  expect(source).not.toContain('agentScrollEdges');
  expect(source).toContain('scrollbar-hidden h-full overflow-y-auto px-2.5 pb-10');
  const tree = readFileSync(path.resolve('src/renderer/components/agentSidebar/AgentTreeNode.tsx'), 'utf8');
  expect(tree).not.toContain('agent-sidebar-sticky-mask');
  expect(tree).toContain('flex-col gap-0 pt-0');
  expect(tree).toContain('group sticky top-[26px]');
  expect(declarationsFor('.agent-sidebar-sticky-mask::after')).toEqual({});
  expect(declarationsFor('.agent-sidebar-section-mask::after')).toEqual({});
});

test('Windows selected task titles use bold without replacing the font or adding strokes', () => {
  const selector = 'html.platform-win32 .sidebar-task-row[aria-selected="true"]:not([aria-disabled="true"]) .sidebar-task-title';
  expect(declarationsFor(selector)).toEqual({
    'font-weight': '700',
  });
  const taskRow = readFileSync(path.resolve('src/renderer/components/agentSidebar/AgentTaskRow.tsx'), 'utf8');
  expect(taskRow).toContain("task.isSelected && !isSelectionDisabled ? 'font-[500]' : 'font-[400]'");
  const titleSelectors: string[] = [];
  css.walkRules(rule => {
    if (rule.selector.includes('.sidebar-task-title')) titleSelectors.push(rule.selector);
  });
  expect(titleSelectors).toEqual([selector]);
  const app = readFileSync(path.resolve('src/renderer/App.tsx'), 'utf8');
  expect(app).toContain('document.documentElement.classList.add(`platform-${window.electron.platform}`)');
});

test('selected task rows share the navigation background without changing employee headers', () => {
  expect(declarationsFor('.sidebar-task-row[aria-selected="true"]:not([aria-disabled="true"]),\n.sidebar-task-row[aria-selected="true"]:not([aria-disabled="true"]):hover')).toEqual({
    'background-color': 'var(--sidebar-row-selected)',
  });
});

test('macOS native controls use the same left edge and centerline as the preview', () => {
  const source = readFileSync(path.resolve('src/main/main.ts'), 'utf8');
  expect(source).toContain('trafficLightPosition: { x: 20, y: 26 }');
  expect(26 + 12 / 2).toBe(64 / 2);
});

test('sidebar menu glyphs are 16px and settings are 20px without resizing the profile avatar', () => {
  const source = readFileSync(path.resolve('src/renderer/components/Sidebar.tsx'), 'utf8') + readFileSync(path.resolve('src/renderer/components/SidebarView.tsx'), 'utf8');
  expect(source).toContain("const sidebarMenuIconClassName = 'sidebar-menu-icon h-4 w-4 shrink-0");
  expect(source).toContain('className={`${sidebarMenuIconClassName} bg-current`}');
  expect(source).toContain("style={{ fontSize: 20, lineHeight: 1 }}");
  expect(source).toContain('style={{ fontSize: 16, lineHeight: 1 }}');
  expect(source).toContain('width: 32, height: 32');
  expect(declarationsFor('.iconfont.copy-button-icon.sidebar-copy-btn-sm')).toEqual({
    width: '16px',
    height: '16px',
    'font-size': '16px',
  });
});

test('account action icons center their glyphs without inheriting the text line height', () => {
  expect(declarationsFor('.sidebar-action-btn-icon')).toMatchObject({
    display: 'inline-flex',
    'align-items': 'center',
    'justify-content': 'center',
    'flex-shrink': '0',
    width: '16px',
    height: '16px',
    'font-size': '16px',
    'line-height': '1',
  });
});

test('only the sidebar navigation uses the requested scheduled task icon', () => {
  const source = readFileSync(path.resolve('src/renderer/components/Sidebar.tsx'), 'utf8') + readFileSync(path.resolve('src/renderer/components/SidebarView.tsx'), 'utf8');
  expect(source).toContain('<SidebarScheduledTaskIcon className={sidebarMenuIconClassName} />');
  expect(source).not.toContain('iconfont icon-NW_icon_dingshi');
  expect(source).not.toContain('SidebarMenuIconName.ScheduledTask');
  const taskRow = readFileSync(path.resolve('src/renderer/components/agentSidebar/AgentTaskRow.tsx'), 'utf8');
  expect(taskRow).toContain('name={SidebarMenuIconName.ScheduledTask}');
});

test('sidebar file and skill icons use the supplied SVG assets at their original 16px size', () => {
  const source = readFileSync(path.resolve('src/renderer/components/Sidebar.tsx'), 'utf8') + readFileSync(path.resolve('src/renderer/components/SidebarView.tsx'), 'utf8');
  for (const filename of ['NW_icon_file.svg', 'NW_icon_skill.svg']) {
    const mask = 'url("${import.meta.env.BASE_URL}new/' + filename + '") center / contain no-repeat';
    expect(source).toContain('WebkitMask: `' + mask + '`');
    expect(source).toContain('mask: `' + mask + '`');
    const asset = readFileSync(path.resolve('public/new', filename), 'utf8');
    expect(asset).toContain('viewBox="0 0 16 16"');
    expect(asset).toContain('fill-rule="evenodd"');
  }
  expect(source.match(/className=\{`\$\{sidebarMenuIconClassName\} bg-current`\}/g)).toHaveLength(2);
  expect(source).not.toContain('SidebarMenuIconName.File');
  expect(source).not.toContain('SkillSelectionIcon');
  expect(source).not.toContain('${sidebarMenuIconClassName} p-px');
  expect(source).toContain('<SidebarMenuIcon name={SidebarMenuIconName.NewTask} className={sidebarMenuIconClassName} />');
  expect(source).toContain('<SidebarMenuIcon name={SidebarMenuIconName.DigitalEmployee} className={sidebarMenuIconClassName} />');
});

test('task groups keep the reviewed 16px and 8px vertical spacing', () => {
  const sidebar = readFileSync(path.resolve('src/renderer/components/Sidebar.tsx'), 'utf8') + readFileSync(path.resolve('src/renderer/components/SidebarView.tsx'), 'utf8');
  const tree = readFileSync(path.resolve('src/renderer/components/agentSidebar/MyAgentSidebarTree.tsx'), 'utf8');
  expect(sidebar).toContain("showHeaderRow ? 'shrink-0 pb-4' : 'shrink-0 pb-4 pt-[54px]'");
  expect(tree).toContain('className="w-full min-w-0 pb-3"');
  expect(tree).toMatch(/hasPinnedAgents && \(\s*<div className="mb-2 w-full min-w-0">/);
});

test('navigation rows and task group headings use the reviewed heights', () => {
  const sidebar = readFileSync(path.resolve('src/renderer/components/Sidebar.tsx'), 'utf8') + readFileSync(path.resolve('src/renderer/components/SidebarView.tsx'), 'utf8');
  const tree = readFileSync(path.resolve('src/renderer/components/agentSidebar/MyAgentSidebarTree.tsx'), 'utf8');
  const header = readFileSync(path.resolve('src/renderer/components/agentSidebar/MyAgentSidebarHeader.tsx'), 'utf8');
  const employee = readFileSync(path.resolve('src/renderer/components/agentSidebar/AgentTreeNode.tsx'), 'utf8');
  const task = readFileSync(path.resolve('src/renderer/components/agentSidebar/AgentTaskRow.tsx'), 'utf8');
  const expand = readFileSync(path.resolve('src/renderer/components/agentSidebar/ExpandAgentTasksRow.tsx'), 'utf8');
  expect(sidebar).toContain('sidebar-navigation-item flex h-8 items-center gap-1.5 rounded-md');
  expect(tree).toContain('sidebar-section-heading sticky top-0 z-30 h-[26px]');
  expect(header).toContain('sidebar-section-heading group sticky top-0 z-30 flex h-[26px]');
  expect(employee).toContain('group sticky top-[26px]');
  expect(employee).toContain('cursor-pointer items-center gap-1.5 rounded-md');
  expect(task).toContain("isBatchMode ? 'pl-2.5' : 'pl-[30px]'");
  expect(expand).toContain('rounded-md pl-[30px] pr-2.5');
});

test('task group headings restore their default appearance after hover', () => {
  const styles = readFileSync(path.resolve('src/renderer/index.css'), 'utf8');
  expect(styles).toContain('.sidebar-section-heading:hover {');
  expect(styles).toContain('background: linear-gradient(var(--sidebar-row-hover), var(--sidebar-row-hover)), var(--sidebar-background);');
  expect(styles).toContain('.sidebar-section-heading:hover .sidebar-section-toggle {');
  expect(styles).not.toContain('.sidebar-section-heading:focus-within');
  expect(styles).not.toContain('.sidebar-section-heading:is(:hover, :focus-within)');
});

test('enterprise name is bold and the bottom enterprise logo is cropped into a circle', () => {
  const source = readFileSync(path.resolve('src/renderer/components/Sidebar.tsx'), 'utf8') + readFileSync(path.resolve('src/renderer/components/SidebarView.tsx'), 'utf8');
  expect(source).toContain('text-[18px] font-bold leading-[22px]');
  expect(source).toMatch(/<WebpLogo\s+iconUrl=\{logoUrl\}\s+className="rounded-full"/);
  expect(source).toContain("style={{ width: 32, height: 32, objectFit: 'cover' }}");
});

test('the skills flyout uses matching 16px font glyphs and explicit 400-weight labels', () => {
  const source = readFileSync(path.resolve('src/renderer/components/Sidebar.tsx'), 'utf8') + readFileSync(path.resolve('src/renderer/components/SidebarView.tsx'), 'utf8');
  // 切片终点取紧跟浮层之后的「我的数字员工」按钮点击：原锚点
  // reportSidebarAction('open_agents') 随埋点一起删除，indexOf 恒为 -1 会让切片退化成
  // 近乎整文件、哨兵失效（断言仍会通过，但已测不到浮层本身）。锚点失效时直接变红。
  const menuStart = source.indexOf('{skillsMenuPosition && (');
  const menuEnd = source.indexOf('onShowAgents();', menuStart);
  expect(menuEnd).toBeGreaterThan(menuStart);
  const menu = source.slice(menuStart, menuEnd);
  expect(menu).toContain("icon: 'icon-NW_icon_jineng1'");
  expect(menu).toContain("icon: 'icon-NW_icon_lianjieqi'");
  expect(menu).toContain("icon: 'icon-NW_icon_zhuanjiataojian'");
  expect(menu).toContain('iconfont ${item.icon} inline-flex h-4 w-4 shrink-0');
  expect(menu).toContain('style={{ fontSize: 16, lineHeight: 1 }}');
  expect(menu).toContain('<span className="font-[400]">{item.label}</span>');
  expect(menu).not.toContain('<SkillSelectionIcon');
});

test('skills flyout marks the active view with a blue 9 by 7 check instead of a selected background', () => {
  const source = readFileSync(path.resolve('src/renderer/components/Sidebar.tsx'), 'utf8') + readFileSync(path.resolve('src/renderer/components/SidebarView.tsx'), 'utf8');
  // 切片终点取紧跟浮层之后的「我的数字员工」按钮点击：原锚点
  // reportSidebarAction('open_agents') 随埋点一起删除，indexOf 恒为 -1 会让切片退化成
  // 近乎整文件、哨兵失效（断言仍会通过，但已测不到浮层本身）。锚点失效时直接变红。
  const menuStart = source.indexOf('{skillsMenuPosition && (');
  const menuEnd = source.indexOf('onShowAgents();', menuStart);
  expect(menuEnd).toBeGreaterThan(menuStart);
  const menu = source.slice(menuStart, menuEnd);
  expect(menu).not.toContain('sidebar-navigation-item-selected');
  expect(menu).toContain('sidebar-interactive-row');
  expect(menu).toContain("aria-current={activeView === item.key ? 'page' : undefined}");
  expect(menu).toMatch(/activeView === item.key && \(\s*<svg/);
  expect(menu).toContain('width="9"');
  expect(menu).toContain('height="7"');
  expect(menu).toContain('viewBox="0 0 9 7"');
  expect(menu).toContain('className="ml-auto h-[7px] w-[9px] shrink-0 text-[#294AFB]"');
  expect(menu).not.toContain('dark:text-white');
});
