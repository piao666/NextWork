import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';

import { i18nService } from '../../services/i18n';
import ExpandAgentTasksRow from './ExpandAgentTasksRow';

test.each([false, true])('styles task expansion controls with an optional divider (%s)', (showSecondary) => {
  const html = renderToStaticMarkup(React.createElement(ExpandAgentTasksRow, {
    isLoading: false,
    label: i18nService.t('myAgentSidebarExpandMore'),
    onClick: vi.fn(),
    secondaryLabel: showSecondary ? i18nService.t('myAgentSidebarCollapse') : undefined,
    onSecondaryClick: showSecondary ? vi.fn() : undefined,
  }));
  expect(html).toContain('text-[12px] font-[400] text-[#797979]');
  expect(html).toContain('pl-[30px]');
  expect(html.match(/<button/g)).toHaveLength(showSecondary ? 2 : 1);
  if (showSecondary) {
    expect(html).toContain('aria-hidden="true" class="h-3 w-px shrink-0 bg-[#DFDFDF]"');
    expect(html).toContain(i18nService.t('myAgentSidebarCollapse'));
  } else {
    expect(html).not.toContain('bg-[#DFDFDF]');
  }
});

test('loading still disables the primary expand control', () => {
  const html = renderToStaticMarkup(React.createElement(ExpandAgentTasksRow, {
    isLoading: true,
    label: i18nService.t('myAgentSidebarExpandMore'),
    onClick: vi.fn(),
  }));
  expect(html).toContain('disabled=""');
  expect(html).toContain(i18nService.t('loading'));
});
