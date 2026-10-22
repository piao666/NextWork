import { readFileSync } from 'node:fs';

import { load } from 'cheerio';
import postcss from 'postcss';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';

import EmployeeCreateAvatarPicker from './EmployeeCreateAvatarPicker';

vi.mock('../../services/i18n', () => ({
  i18nService: { t: (key: string) => key },
}));

const appearance = postcss.parse(readFileSync('src/renderer/components/agent/employeeCreateAppearance.css', 'utf8'));

describe('employee creation avatar upload layout', () => {
  test('uses the MasterGo switch icon on the avatar trigger', () => {
    const source = readFileSync('src/renderer/components/agent/EmployeeCreateAvatarPicker.tsx', 'utf8');
    expect(source).toContain('iconfont icon-NC_icon_qiehuan1');
    expect(source).not.toContain('ArrowsRightLeftIcon');
  });

  test('does not apply visible text-field styles to the hidden file input', () => {
    const markup = renderToStaticMarkup(createElement('div', { className: 'employee-create-basic' },
      createElement(EmployeeCreateAvatarPicker, {
        currentAvatar: 'employee-avatars/employee-03.webp',
        onAvatarChange: vi.fn(),
        onError: vi.fn(),
      }),
      createElement('div', { className: 'employee-create-name' },
        createElement('input', { type: 'text' }),
      ),
    ));
    const document = load(markup);
    const upload = document('input[type="file"]');
    const name = document('input[type="text"]');
    const uploadDisplayRules: string[] = [];
    const nameDeclarations: Record<string, string> = {};

    expect(upload).toHaveLength(1);
    expect(upload.attr('hidden')).toBeDefined();
    expect(document('.employee-create-avatar')).toHaveLength(1);

    appearance.walkRules(rule => {
      if (!rule.nodes.some(node => node.type === 'decl' && ['display', 'width', 'height'].includes(node.prop))) return;
      if (rule.selectors.some(selector => upload.is(selector))) {
        rule.walkDecls('display', declaration => {
          if (declaration.value !== 'none') uploadDisplayRules.push(rule.selector);
        });
      }
      if (rule.selectors.some(selector => name.is(selector))) {
        rule.walkDecls(declaration => { nameDeclarations[declaration.prop] = declaration.value; });
      }
    });

    expect(uploadDisplayRules).toEqual([]);
    expect(nameDeclarations).toMatchObject({ display: 'block', height: '40px', width: '100%' });
  });
});
