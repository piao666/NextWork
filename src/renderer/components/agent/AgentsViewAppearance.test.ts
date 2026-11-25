import { readFileSync } from 'node:fs';
import path from 'node:path';

import postcss from 'postcss';
import { describe, expect, test } from 'vitest';

const source = readFileSync(path.resolve('src/renderer/components/agent/AgentsView.tsx'), 'utf8');
const skillSelector = readFileSync(path.resolve('src/renderer/components/agent/AgentSkillSelector.tsx'), 'utf8');
const translations = readFileSync(path.resolve('src/renderer/services/i18n.ts'), 'utf8');
const appearance = readFileSync(path.resolve('src/renderer/components/agent/employeeAppearance.css'), 'utf8');
const markdownAppearance = readFileSync(path.resolve('src/renderer/components/agent/agentProfileMarkdownEditor.css'), 'utf8');
const globalAppearance = readFileSync(path.resolve('src/renderer/index.css'), 'utf8');
const toolbar = source.slice(source.indexOf('data-employee-toolbar="true"'), source.indexOf('{/* Content */}'));
const secondaryTabs = source.slice(source.indexOf('const CategoryTabs ='), source.indexOf("CategoryTabs.displayName ="));
const market = source.slice(source.indexOf('const MarketTab:'));

const declarationsFor = (selector: string) => {
  const declarations: Record<string, string> = {};
  postcss.parse(appearance).walkRules(rule => {
    if (rule.selector !== selector) return;
    if (rule.parent?.type === 'atrule') return;
    rule.walkDecls(declaration => { declarations[declaration.prop] = declaration.value; });
  });
  return declarations;
};

const markdownDeclarationsFor = (selector: string) => {
  const declarations: Record<string, string> = {};
  postcss.parse(markdownAppearance).walkRules(rule => {
    if (rule.selector !== selector) return;
    if (rule.parent?.type === 'atrule') return;
    rule.walkDecls(declaration => { declarations[declaration.prop] = declaration.value; });
  });
  return declarations;
};

describe('employee design component states', () => {
  test('reads and saves all detail settings through the unified profile API', () => {
    const detail = source.slice(source.indexOf('const AgentDetailPanel:'));
    expect(detail).toContain('window.electron.agents.distillation.readProfile(agent.id)');
    expect(detail).toContain('window.electron.agents.distillation.saveProfile({');
    expect(detail).toContain('revision: profileSnapshot.revision');
    expect(detail).toContain('[ProfileFile.Agents]: editedRole');
    expect(detail).toContain('agentService.refreshAgentConfiguration(agent.id)');
    expect(detail).not.toContain('coworkService.readBootstrapFile');
    expect(detail).not.toContain('coworkService.writeBootstrapFile');
  });

  test('blocks saving an unloaded profile and surfaces profile failures', () => {
    const detail = source.slice(source.indexOf('const AgentDetailPanel:'));
    expect(detail).toContain('if (saving || !profileSnapshot || profileSnapshot.agentId !== agent.id) return;');
    expect(detail).toContain('disabled={saving || profileSnapshot?.agentId !== agent.id');
    expect(detail).toContain('setProfileSnapshot(null)');
    expect(detail).toContain("reason instanceof Error ? reason.message : i18nService.t('agentSaveFailed')");
  });

  test('cancel restores saved responsibilities and user information rather than clearing them', () => {
    const detail = source.slice(source.indexOf('const AgentDetailPanel:'));
    const cancel = detail.slice(detail.indexOf('const handleCancel ='), detail.indexOf('const handleDelete ='));
    expect(cancel).toContain('profileSnapshot.files[ProfileFile.Agents]');
    expect(cancel).toContain('profileSnapshot.files[ProfileFile.User]');
    expect(cancel).not.toContain("setEditedRole('')");
    expect(cancel).not.toContain("setEditedUserInfo('')");
  });

  test('keeps market categories and gives the installed view a separate back entry', () => {
    expect(toolbar).not.toContain('employeeAddedTitle');
    expect(appearance).not.toContain("[data-installed='true']");
    expect(declarationsFor('.employee-page .employee-primary-group')).toMatchObject({ flex: '1 1 240px', 'min-width': '104px' });
    expect(declarationsFor('.employee-page [data-employee-primary-tabs]')).toMatchObject({ flex: '1 1 0', 'min-width': '64px' });
    expect(toolbar).toContain('overflow-x-auto');
    expect(toolbar).toContain('orderedPrimaryCategories.map');
    expect(toolbar).toContain("activeTab === 'myAgents' ? (");
    expect(toolbar).toContain('EmployeeIconName.Back');
    expect(toolbar).toContain('selectTab(getPrimaryTabKey(firstCategory.id))');
  });

  test('uses a 32px secondary category row and single-column 500px cards at a 540px content width', () => {
    const compact = appearance.slice(appearance.indexOf('@container employee-page (max-width: 540px)'));
    expect(compact).toContain('[data-employee-secondary-tabs]');
    expect(compact).toContain('height: 32px');
    expect(compact).toContain('padding-top: 0');
    expect(compact).toContain('padding-bottom: 0');
    const iconsOnly = appearance.slice(appearance.indexOf('@container employee-page (max-width: 760px)'));
    expect(iconsOnly).toContain('[data-employee-added-entry] > span:last-child');
    expect(iconsOnly).toContain('width: 32px');
    expect(source).toContain('grid-cols-[repeat(auto-fill,minmax(min(100%,280px),1fr))]');
    expect(market).toContain('px-5 pt-2 pb-5');
  });

  test('synchronizes primary categories when refreshing the market cascade without resetting the selected tab', () => {
    const refresh = source.slice(source.indexOf('const refreshMarketCascade ='), source.indexOf('const loadMarketData ='));
    expect(refresh).toContain('setPrimaryCategories(employeesService.toPrimaryCategories(tree))');
    expect(refresh).not.toContain('setActiveTab');
  });

  test('manual tab selection wins over the deferred initial-tab application', () => {
    // 用户手动切换 tab 时必须置 hasAppliedInitialPrimaryTabRef，
    // 否则一级分类加载完成后 loadPrimaryCategories 会把用户已点开的
    // 「我的数字分身」覆盖回第一个分类 tab（未加载完成时点击尤其如此）
    expect(source).toContain('const selectTab = useCallback((tab: TabType) => {');
    expect(source).toContain('hasAppliedInitialPrimaryTabRef.current = true');
    expect(source).toContain('setActiveTab(tab)');
    const initialApply = source.slice(source.indexOf('const loadPrimaryCategories ='), source.indexOf('const deriveCategoryView ='));
    expect(initialApply).toContain('if (!hasAppliedInitialPrimaryTabRef.current)');
  });

  test('uses the design backdrop and lets description height follow its content', () => {
    expect(market).toContain('employee-market-detail-backdrop fixed inset-0');
    expect(declarationsFor('.employee-market-detail-backdrop')).toMatchObject({
      background: 'rgba(176, 176, 176, 0.64)', 'backdrop-filter': 'blur(5px) saturate(150%)',
    });
    const descriptionRules: Record<string, string> = {};
    postcss.parse(appearance).walkRules(rule => {
      if (!rule.selectors.includes('.employee-market-detail-description')
        && !rule.selectors.includes('.employee-market-detail-description p')) return;
      rule.walkDecls(declaration => { descriptionRules[declaration.prop] = declaration.value; });
    });
    expect(descriptionRules).toMatchObject({ gap: '8px', 'line-height': '24px', 'white-space': 'pre-wrap' });
    expect(descriptionRules).not.toHaveProperty('height');
    expect(descriptionRules).not.toHaveProperty('min-height');
    expect(descriptionRules).not.toHaveProperty('max-height');
    expect(descriptionRules).not.toHaveProperty('-webkit-line-clamp');
  });

  test('matches the 152 by 56 result toast without a mask', () => {
    expect(declarationsFor('.employee-feedback')).toMatchObject({
      'min-width': '152px', 'min-height': '56px', padding: '16px 20px', gap: '12px',
      'border-radius': '8px', 'font-size': '16px', 'line-height': '24px',
      'box-shadow': '0 0 10px rgba(0, 0, 0, 0.08)',
    });
  });

  test('matches the transitional detail dialog, keeps rich examples, and supports keyboard dismissal', () => {
    expect(declarationsFor('.employee-market-detail')).toMatchObject({
      width: '550px', padding: '32px', gap: '16px', 'border-radius': '16px',
      'max-width': 'calc(100vw - 32px)', 'max-height': 'calc(100vh - 48px)',
    });
    expect(declarationsFor('.employee-market-detail-avatar')).toMatchObject({ width: '72px', height: '72px' });
    expect(declarationsFor('.employee-market-detail-example-body')).toMatchObject({ 'min-height': '200px', padding: '16px', background: '#f7f7f7' });
    const detail = source.slice(source.indexOf('const EmployeeDetailPanel:'));
    expect(detail).toContain('role="dialog"');
    expect(detail).toContain("event.key === 'Escape'");
    expect(detail).toContain('content={employee.usageExample}');
    expect(detail).toContain('isAdded ? onUse(employee.id) : onHire(employee, employee.defaultModel)');
    expect(detail).toContain('disabled={isHiring}');
    expect(detail).not.toContain('w-[520px]');
  });

  test('distinguishes installed, hovered and busy card shadows without shrinking their contents', () => {
    expect(declarationsFor('.employee-page [data-employee-card]')).toMatchObject({
      border: '0', outline: '0.5px solid #dedede', 'outline-offset': '-0.5px',
    });
    expect(declarationsFor(".employee-page [data-employee-card][data-added='true']")['box-shadow']).toBe('0 4px 10px rgba(0, 0, 0, 0.02)');
    expect(appearance).toContain("[data-employee-card][aria-busy='true']");
    expect(market).toContain('data-added={isAdded}');
    expect(market).toContain('data-updatable={isUpdatable && isAdded}');
    expect(market).toContain('aria-busy={isHiring || isUpdatingEmployee}');
  });

  test('provides hover, focus and disabled search states and compact toolbar expansion', () => {
    expect(appearance).toContain('border-color: #294afb');
    expect(appearance).toContain('box-shadow: 0 0 0 2px rgba(5, 145, 255, 0.1)');
    expect(declarationsFor(".employee-page [data-employee-search][data-disabled='true']").background).toBe('#f3f4f6');
    expect(appearance).toContain('@container employee-page (max-width: 760px)');
    expect(toolbar).toContain('data-employee-search-toggle="true"');
    expect(toolbar).toContain('data-employee-search-shell="true"');
    expect(toolbar).toContain('<div ref={searchContainerRef} data-employee-search="true"');
    expect(toolbar).not.toContain('<div ref={searchContainerRef} data-employee-search-shell="true"');
    expect(toolbar).toContain('data-search-expanded={isSearchExpanded}');
    expect(toolbar).toContain('className="employee-toolbar-update-control"');
    expect(toolbar).toContain('data-expanded={isSearchExpanded}');
    expect(toolbar).toContain('data-disabled={!primaryCategoriesLoaded}');
    expect(source).toContain('searchInputRef.current?.focus()');
    expect(source).toContain("document.addEventListener('pointerdown', closeSearch, true)");
    expect(source).toContain("document.removeEventListener('pointerdown', closeSearch, true)");
    expect(source).not.toContain("document.addEventListener('mousedown', closeSearch)");
    expect(source).toContain("document.body.classList.add('employee-search-expanded')");
    expect(source).toContain("document.body.classList.remove('employee-search-expanded')");
    expect(globalAppearance).toContain('body.employee-search-expanded .draggable');
    expect(toolbar).toContain("isSearchExpanded ? 'non-draggable' : 'draggable'");
    const compact = appearance.slice(appearance.indexOf('@container employee-page (max-width: 760px)'));
    expect(compact).toContain("width: min(180px, 100%)");
    expect(appearance).not.toContain('top: 44px;\n    right: 0;\n    width: min(260px, calc(100cqw - 48px))');
    expect(compact).toContain("[data-search-expanded='true'] .employee-toolbar-update-control");
    expect(compact).toContain("[data-search-expanded='true'] [data-employee-added-entry]");
    expect(compact).toContain("[data-search-expanded='true'] [data-employee-add]");
    expect(compact).not.toContain("[data-employee-toolbar][data-search-expanded='true'] .employee-primary-group");
  });

  test('preserves pending updates on failure and prevents duplicate updates while loading', () => {
    expect(source.match(/if \(updateInProgressRef.current\) return;/g)).toHaveLength(2);
    expect(source.match(/if \(!updatedAgent\) throw new Error\('Employee update failed'\);/g)).toHaveLength(2);
    expect(source).toContain('successfulIds.push(employeeId)');
    expect(source).toContain('websocketService.clearPendingEmployeeUpdateIds(successfulIds)');
    expect(source).toContain('!successfulIds.includes(id)');
    expect(toolbar).toContain('updatableCount > 0 && !isUpdating');
    expect(market).toContain('disabled={isUpdatingEmployee}');
  });

  test('scopes skill cards and detail tabs to employee pages without changing shared avatar styling', () => {
    expect(declarationsFor('.my-employee-skill-picker [data-employee-skill-card]')).toMatchObject({ height: '84px', padding: '12px 16px' });
    expect(declarationsFor(".my-employee-skill-picker [data-employee-skill-toggle][aria-pressed='true']").background).toBe('#000');
    expect(declarationsFor('.employee-page [data-employee-detail-tabs] > button')).toMatchObject({ height: '48px', padding: '12px 24px' });
    expect(source).toContain('className="employee-portrait"');
    expect(appearance).not.toContain('var(--lobster-bg)');
  });
});

describe('installed employee design', () => {
  test('matches the sidebar rows and preserves the existing unread condition', () => {
    const installed = source.slice(source.indexOf('const MyAgentsTab:'), source.indexOf('const AgentDetailPanel:'));
    expect(declarationsFor('.employee-installed-list')).toMatchObject({ width: '240px', flex: '0 0 240px' });
    expect(declarationsFor('.employee-installed-row')).toMatchObject({ height: '44px', padding: '10px 8px', 'border-radius': '8px' });
    expect(declarationsFor('.employee-unread-dot')).toMatchObject({ width: '6px', height: '6px', background: '#294afb' });
    expect(installed).toContain('agent.sidebarReadAt === null && agent.agentsViewReadAt === null');
    expect(installed).toContain("agentService.markAgentReadAtEntry(agent.id, 'agentsView')");
    expect(installed).not.toContain('em-new-dot');
    expect(installed).toContain('aria-pressed={agent.id === selectedAgentId}');
  });

  test('caps the editor at the design height while keeping the footer visible in short windows', () => {
    expect(source).not.toContain("height: '305px'");
    expect(source).toContain('employee-settings-editor relative');
    expect(declarationsFor('.employee-installed-content')).toMatchObject({ 'min-height': '0', 'max-height': '620px', flex: '1 1 620px', gap: '16px' });
    expect(declarationsFor('.employee-installed-tabs')).toMatchObject({ 'overflow-x': 'auto', 'overflow-y': 'hidden', 'scrollbar-width': 'none' });
    expect(declarationsFor('.employee-installed-tab-body')).toMatchObject({ display: 'flex', 'min-height': '0', flex: '1 1 auto', overflow: 'hidden' });
    expect(declarationsFor('.employee-settings-fields')).toMatchObject({ display: 'flex', flex: '1', gap: '16px' });
    expect(declarationsFor('.employee-settings-editor')).toMatchObject({ height: '454px', flex: '1', 'min-height': '0' });
    expect(declarationsFor('.employee-installed-footer')).toMatchObject({ height: '32px', 'margin-top': 'auto', padding: '0' });
    expect(declarationsFor('.my-employee-skill-picker')).toMatchObject({ height: '100%', 'min-height': '0' });
    expect(declarationsFor('.my-employee-skill-picker [data-employee-skill-list]')).toMatchObject({ 'min-height': '0', 'overflow-y': 'auto' });
    expect(source).toContain('onClick={handleSave}');
    expect(source).toContain('onClick={handleCancel}');
  });

  test('matches the settings edit and preview controls at regular width', () => {
    expect(source).toContain('employeeAppearance');
    expect(source).toContain('showCharacterCount');
    expect(declarationsFor('.employee-settings-switch')).toMatchObject({ width: '306px', height: '38px', gap: '6px', padding: '3px' });
    expect(markdownDeclarationsFor('.agent-profile-markdown-editor--employee .agent-profile-markdown-toolbar')).toMatchObject({
      position: 'absolute', top: '-49px', right: '0', width: '120px', height: '28px', gap: '0', padding: '2px', 'border-radius': '10px',
    });
    expect(markdownDeclarationsFor('.agent-profile-markdown-editor--employee .agent-profile-markdown-toolbar button')).toMatchObject({
      width: '58px', height: '24px', gap: '2px', padding: '4px 8px', 'border-radius': '8px', 'font-size': '12px', 'line-height': '16px',
    });
    expect(markdownDeclarationsFor('.agent-profile-markdown-count')).toMatchObject({ right: '12px', bottom: '8px', 'font-size': '12px', 'line-height': '16px' });
  });

  test('uses the compact 340px settings controls from the minimum-width design', () => {
    expect(markdownAppearance).toContain('@container employee-page (max-width: 760px)');
    expect(markdownAppearance).toContain('width: 68px;');
    expect(markdownAppearance).toContain('width: 32px;');
    expect(markdownAppearance).toContain('button > span');
    expect(appearance).toContain('width: 240px;');
    expect(appearance).toContain('width: 76px;');
    expect(appearance).toContain('width: 48px;');
    expect(appearance).toContain('width: 62px;');
  });

  test('matches the avatar switch state and keeps the selected tab underline visible', () => {
    expect(source).toContain('employee-avatar-mask');
    expect(source).toContain('iconfont icon-NC_icon_qiehuan1');
    expect(declarationsFor('.employee-avatar-mask')).toMatchObject({
      position: 'absolute', inset: '0', 'border-radius': '20px', background: 'rgba(0, 0, 0, 0.6)', color: '#fff',
    });
    expect(declarationsFor('.employee-avatar-switch')).toMatchObject({
      right: '-3px', bottom: '-3px', width: '24px', height: '24px', 'border-radius': '50%', background: '#fff',
    });
    expect(declarationsFor('.employee-avatar-switch')).not.toHaveProperty('box-shadow');
    expect(declarationsFor('.employee-avatar-switch > i')).toMatchObject({ width: '16px', height: '16px', 'font-size': '16px' });
    expect(source).toContain('data-active={activeTab === \'basic\'}');
    expect(source).toContain('data-active={activeTab === \'skills\'}');
    expect(declarationsFor('.employee-installed-tab-list > button[data-active=true]::after')).toMatchObject({
      right: '0', bottom: '0', left: '0', height: '3px', background: '#181818',
    });
  });

  test('keeps the skill hint icon aligned without adding a settings hint row', () => {
    expect(skillSelector).toContain('<EmployeeHintIcon className="employee-task-error-icon mt-[3px] h-3.5 w-3.5 shrink-0"');
    expect(source).not.toContain('InformationCircleIcon');
    expect(declarationsFor('.my-employee-skill-picker [data-employee-skill-hint]')).toMatchObject({
      height: '20px', 'align-items': 'flex-start', gap: '6px', padding: '0', color: '#868686',
    });
    expect(appearance).not.toContain("[data-employee-skill-hint] > i {\n  display: none;");
  });

  test('uses independent IM instance cards without changing binding keys', () => {
    expect(source).toContain('className="employee-im-row"');
    expect(source).toContain('`${platform}:${inst.instanceId}`');
    expect(source).toContain('handleToggleIMBinding(bindingKey)');
    expect(source).toContain('aria-checked={bound}');
    expect(declarationsFor('.employee-im-row')).toMatchObject({ height: '64px', 'min-height': '64px', padding: '12px 16px', border: '0.5px solid #dedede' });
    expect(declarationsFor('[data-employee-im-toggle]')).toMatchObject({ width: '26px', height: '16px', background: '#d3d2d2' });
    expect(declarationsFor("[data-employee-im-toggle='true']").background).toBe('#000');
  });

  test('matches avatar grid and deletion dialog sizes with accessible confirmation', () => {
    expect(declarationsFor('.employee-avatar-picker')).toMatchObject({ width: '376px', padding: '32px', 'border-radius': '16px' });
    expect(declarationsFor('.employee-avatar-option')).toMatchObject({ width: '60px', height: '60px', 'border-radius': '20px' });
    expect(declarationsFor('.employee-delete-dialog')).toMatchObject({ width: '400px', padding: '24px', 'border-radius': '16px' });
    expect(declarationsFor('.employee-delete-dialog .employee-form-actions button.employee-delete-confirm').background).toBe('#F00E0E');
    const dialog = readFileSync(path.resolve('src/renderer/components/agent/EmployeeDeleteDialog.tsx'), 'utf8');
    expect(dialog).toContain('dialog?.showModal()');
    expect(dialog).toContain('onCancel=');
    expect(dialog).toContain('if (pendingRef.current) return');
    expect(dialog).toContain('autoFocus disabled={isDeleting}');
    expect(source).toContain('EmployeeIconName.Delete');
  });
});

describe('employee market toolbar appearance', () => {
  test('offsets the 16px toolbar count badge by 6px but card update dots by only 1px', () => {
    expect(toolbar).toContain('absolute -right-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-[#294AFB]');
    expect(toolbar).not.toContain('h-4 min-w-4');
    expect(market).toContain('absolute -right-px -top-px h-2 w-2 rounded-full bg-[#294AFB]');
    expect(market).not.toContain('-right-0.5 -top-0.5');
  });

  test('uses remote icons and switches the update icon by availability', () => {
    expect(toolbar).toContain('name={EmployeeIconName.Search}');
    expect(toolbar).toContain('name={EmployeeIconName.Added}');
    expect(toolbar).toContain('name={EmployeeIconName.Add}');
    expect(toolbar).toContain('updatableCount > 0 ? EmployeeIconName.Update : EmployeeIconName.Updated');
    expect(market).toContain('name={EmployeeIconName.Use}');
    expect(market).toContain("<Tooltip portal appearance={TooltipAppearance.Employee} content={i18nService.t('employeeCardInstall')}");
    expect(market).toContain("<Tooltip portal appearance={TooltipAppearance.Employee} content={i18nService.t('employeeCardUse')}");
  });

  test('places primary categories and all actions in the 64px design header', () => {
    expect(toolbar).toContain('h-16');
    expect(toolbar).toContain('px-6 py-4');
    expect(toolbar).toContain('data-employee-primary-tabs="true"');
    expect(source).not.toContain('employee-top.png');
    expect(source).not.toContain("i18nService.t('digitalEmployeeSubtitle')");
    const markers = ['data-employee-search', 'data-employee-update-all', 'data-employee-added-entry', 'data-employee-add="'];
    const positions = markers.map(marker => toolbar.indexOf(marker));
    expect(positions.every(position => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((first, second) => first - second));
    expect(toolbar).toContain('ml-auto flex shrink-0 items-center gap-3');
  });

  test('uses plain primary tabs and preserves category scrolling and search behavior', () => {
    expect(toolbar).toContain('text-[16px] font-medium leading-[22px]');
    expect(toolbar).toContain('text-[#868686] hover:text-black');
    expect(toolbar).toContain("? 'text-black dark:text-foreground'");
    expect(toolbar).toContain('selectTab(tabKey)');
    expect(toolbar).toContain('loadEmployeesBySearchRef.current(searchKeyword)');
    expect(toolbar).toContain('canScrollPrimaryTabsLeft &&');
    expect(toolbar).toContain('canScrollPrimaryTabsRight &&');
    expect(source).toContain('resizeObserver.observe(container)');
  });

  test('sizes toolbar controls and preserves installed employee navigation and creation', () => {
    expect(toolbar).toContain('h-8 w-[180px]');
    expect(toolbar).toContain('h-8 w-[120px]');
    expect(toolbar).toContain('h-8 w-[72px]');
    expect(toolbar).toContain('rounded-lg bg-[#181818] px-3');
    expect(toolbar).toContain('border border-[#EBEBEB]');
    expect(toolbar).toContain('bg-black/[0.08]');
    expect(toolbar).toContain('text-[#585858]');
    expect(toolbar).toContain("selectTab('myAgents')");
    expect(toolbar).toContain('enabledAgents.length');
    expect(toolbar).toContain('onClick={() => setIsCreateOpen(true)}');
    expect(toolbar).toContain('disabled={updatableCount === 0 || isUpdating}');
    expect(toolbar).toContain('setBatchUpdateConfirm({ show: true, count: updatableCount })');
  });

  test('localizes the added entry without renaming creation modal titles', () => {
    expect(translations).toContain("employeeAddedEntry: '我的分身'");
    expect(translations).toContain("employeeAddedEntry: 'My Twins'");
    expect(translations).toContain("createDigitalEmployee: '创建数字员工'");
    expect(translations).toContain("myAgents: '\u6570\u5b57\u5206\u8eab'");
    expect(translations).toContain("myAgents: 'Digital Twin'");
    expect(translations).toContain("employeeCardInstall: '添加'");
    expect(translations).toContain("employeeCardInstall: 'Add'");
    expect(translations).toContain("employeeCardUse: '召唤'");
    expect(translations).toContain("employeeCardUse: 'Summon'");
    expect(toolbar).toContain("i18nService.t('employeeAddedEntry')");
    expect(toolbar).toContain("i18nService.t('searchDigitalEmployee')");
    expect(toolbar).toContain("i18nService.t('create')");
    expect(source).toContain('compactMenu');
  });
});

describe('employee secondary category appearance', () => {
  test('uses a 44px row and 32px rounded category buttons', () => {
    expect(secondaryTabs).toContain('data-employee-secondary-tabs="true"');
    expect(secondaryTabs).toContain('h-11 shrink-0 items-center gap-2 px-5 pb-2 pt-1');
    expect(secondaryTabs).toContain('rounded-lg px-3 py-1 text-[13px] leading-6');
    expect(secondaryTabs).toContain('bg-[#F2F2F2] font-medium text-black');
    expect(secondaryTabs).toContain('font-normal text-[#585858]');
    expect(secondaryTabs).not.toContain('underlineStyle');
    expect(secondaryTabs).not.toContain('lobster-tab-indicator');
  });

  test('preserves drag scrolling and category selection with arrow controls for overflow', () => {
    expect(secondaryTabs).toContain('onClick={(event) => handleCategoryClick(event, category.id)}');
    expect(secondaryTabs).toContain('categoryDragRef.current.didDrag');
    expect(secondaryTabs).toContain('onMouseMove={handleCategoryMouseMove}');
    expect(secondaryTabs).toContain('canScrollCategoriesLeft &&');
    expect(secondaryTabs).toContain('canScrollCategoriesRight &&');
    expect(secondaryTabs).toContain('observer.disconnect()');
    expect(secondaryTabs).toContain('aria-pressed={selectedCategoryId === category.id}');
  });
});

describe('employee market cards', () => {
  test('uses matching responsive grids for loading and loaded employees with the requested list inset', () => {
    expect(source).toContain('grid-cols-[repeat(auto-fill,minmax(min(100%,280px),1fr))] gap-4');
    expect(market.match(/className=\{MARKET_CARD_GRID_CLASS_NAME\}/g)).toHaveLength(2);
    expect(market.match(/px-5 pt-2 pb-5/g)).toHaveLength(2);
    expect(market).toContain('data-employee-list="true"');
    expect(market).not.toContain('h-[122px]');
  });

  test('uses 128px cards, 36px rounded avatars and top-aligned icon actions', () => {
    expect(market).toContain('data-employee-card="true"');
    expect(market).toContain('h-32 w-full min-w-0 grow');
    expect(market).toContain('gap-3 rounded-xl border-[0.5px] border-[#DEDEDE] bg-white p-5');
    expect(market).toContain('data-employee-card-avatar="true" className="h-9 w-9 shrink-0 overflow-hidden rounded-xl');
    expect(market).toContain('image.style.transform = `scale(${getEmployeeCardAvatarScale(image.currentSrc || image.src, assetBaseUrl)})`');
    expect(market).toContain('flex h-9 shrink-0 items-start gap-3');
    expect(market).toContain('min-w-0 flex-1 self-center truncate text-[14px]');
    expect(source).toContain('h-6 w-6 shrink-0 items-center justify-center gap-0.5 rounded-md bg-black/[0.05] p-2');
  });

  test('clamps descriptions to two lines without changing card heights', () => {
    const description = source.slice(source.indexOf('const MarketCardDescription:'), source.indexOf('interface MarketTabProps'));
    expect(description).toContain('h-10 shrink-0 overflow-hidden text-[12px]');
    expect(description).toContain('text-[#585858]');
    expect(description).toContain('line-clamp-2');
    expect(description).not.toContain('isMultiline');
  });

  test('retains install, use, update and pending actions with localized tooltips', () => {
    const cards = market.slice(market.indexOf('data-employee-card="true"'), market.indexOf('{/* Employee Detail Modal'));
    expect(cards).toContain('onClick={() => setSelectedEmployee(displayData)}');
    expect(cards).toContain('onShowUpdateConfirm({ show: true, employeeId: employee.id, employeeName: employee.name })');
    expect(cards).toContain('handleUseInstalledAgent(agent)');
    expect(cards).toContain('handleHireEmployee(employee, employee.defaultModel)');
    expect(cards.match(/event.stopPropagation\(\)/g)).toHaveLength(3);
    expect(cards).toContain('aria-busy="true"');
    expect(cards).toContain('animate-spin');
    expect(cards).toContain('data-employee-card-update="true"');
    expect(cards).toContain("isUpdatingEmployee ? 'employeeUpdating' : 'employeeCardUpdate'");
    expect(cards).toContain('employee-update-spinner');
    for (const key of ['employeeCardInstall', 'employeeCardUse', 'employeeCardAdding']) {
      expect(cards).toContain(`i18nService.t('${key}')`);
      expect(translations.match(new RegExp(`${key}:`, 'g'))).toHaveLength(2);
    }
    for (const key of ['employeeCardUpdate', 'employeeUpdating']) {
      expect(cards).toContain(`'${key}'`);
      expect(translations.match(new RegExp(`${key}:`, 'g'))).toHaveLength(2);
    }
  });

  test('shares the update spinner while preserving the separate install-progress background', () => {
    expect(toolbar).toContain('employee-update-spinner');
    expect(declarationsFor('.employee-update-spinner')).toMatchObject({
      width: '16px', height: '16px', 'flex-shrink': '0',
      border: '2.5px solid rgba(41, 74, 251, 0.2)',
      'border-top-color': '#294afb', 'border-radius': '999px',
      animation: 'spin 1s linear infinite',
    });
    expect(declarationsFor(".employee-page [data-employee-card] button[data-employee-card-update][aria-busy='true']")).toMatchObject({
      'background-color': '#fff', 'box-shadow': 'inset 0 0 0 1px #ebebeb',
    });
    expect(source).toContain('employeeCardAdding');
  });
});
