import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

const source = readFileSync(path.resolve('src/renderer/components/agent/AgentsView.tsx'), 'utf8');
const translations = readFileSync(path.resolve('src/renderer/services/i18n.ts'), 'utf8');
const toolbar = source.slice(source.indexOf('data-employee-toolbar="true"'), source.indexOf('{/* Content */}'));
const secondaryTabs = source.slice(source.indexOf('const CategoryTabs ='), source.indexOf("CategoryTabs.displayName ="));
const market = source.slice(source.indexOf('const MarketTab:'));

describe('employee market toolbar appearance', () => {
  test('uses remote icons and switches the update icon by availability', () => {
    expect(toolbar).toContain('name={EmployeeIconName.Search}');
    expect(toolbar).toContain('name={EmployeeIconName.Added}');
    expect(toolbar).toContain('name={EmployeeIconName.Add}');
    expect(toolbar).toContain('updatableCount > 0 ? EmployeeIconName.Update : EmployeeIconName.Updated');
    expect(market).toContain('name={EmployeeIconName.Use}');
    expect(market).toContain("<Tooltip portal content={i18nService.t('employeeCardInstall')}");
    expect(market).toContain("<Tooltip portal content={i18nService.t('employeeCardUse')}");
  });

  test('places primary categories and all actions in one 54px header without the old title row', () => {
    expect(toolbar).toContain('h-[54px]');
    expect(toolbar).toContain('px-6 py-[11px]');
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
    expect(toolbar).toContain('setActiveTab(tabKey)');
    expect(toolbar).toContain('loadEmployeesBySearchRef.current(searchKeyword)');
    expect(toolbar).toContain('canScrollPrimaryTabsLeft &&');
    expect(toolbar).toContain('canScrollPrimaryTabsRight &&');
    expect(source).toContain('resizeObserver.observe(container)');
  });

  test('sizes toolbar controls and preserves installed employee navigation and creation', () => {
    expect(toolbar).toContain('h-8 w-[180px]');
    expect(toolbar).toContain('h-8 w-[106px]');
    expect(toolbar).toContain('h-8 w-[72px]');
    expect(toolbar).toContain('rounded-lg bg-[#181818] px-3');
    expect(toolbar).toContain('border border-[#EBEBEB]');
    expect(toolbar).toContain("setActiveTab('myAgents')");
    expect(toolbar).toContain('enabledAgents.length');
    expect(toolbar).toContain('onClick={() => setIsCreateOpen(true)}');
    expect(toolbar).toContain('disabled={updatableCount === 0}');
    expect(toolbar).toContain('setBatchUpdateConfirm({ show: true, count: updatableCount })');
  });

  test('localizes the added entry without renaming creation modal titles', () => {
    expect(translations).toContain("employeeAddedEntry: '已添加'");
    expect(translations).toContain("employeeAddedEntry: 'Added'");
    expect(translations).toContain("createDigitalEmployee: '创建数字员工'");
    expect(toolbar).toContain("i18nService.t('employeeAddedEntry')");
    expect(toolbar).toContain("i18nService.t('searchDigitalEmployee')");
    expect(toolbar).toContain("i18nService.t('add')");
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

  test('uses 128px cards, 40px rounded avatars and top-aligned icon actions', () => {
    expect(market).toContain('data-employee-card="true"');
    expect(market).toContain('h-32 w-full min-w-0 grow');
    expect(market).toContain('gap-3 rounded-xl border-[0.5px] border-[#DEDEDE] bg-white p-5');
    expect(market).toContain('data-employee-card-avatar="true" className="h-10 w-10 shrink-0 overflow-hidden rounded-xl');
    expect(market).toContain('flex h-10 shrink-0 items-start gap-3');
    expect(market).toContain('min-w-0 flex-1 self-center text-[14px]');
    expect(source).toContain('h-6 w-6 shrink-0 items-center justify-center gap-0.5 rounded-md bg-black/[0.05] p-2');
  });

  test('clamps descriptions to two lines without changing card heights', () => {
    const description = source.slice(source.indexOf('const MarketCardDescription:'), source.indexOf('interface MarketTabProps'));
    expect(description).toContain('min-h-0 flex-1 overflow-hidden text-[12px]');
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
    for (const key of ['employeeCardInstall', 'employeeCardUse', 'employeeCardUpdate', 'employeeCardAdding']) {
      expect(cards).toContain(`i18nService.t('${key}')`);
      expect(translations.match(new RegExp(`${key}:`, 'g'))).toHaveLength(2);
    }
  });
});
