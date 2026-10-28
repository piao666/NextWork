import { readFileSync } from 'node:fs';
import path from 'node:path';

import postcss from 'postcss';
import { expect, test } from 'vitest';

test('outlines employee basic and shared settings fields with a visible focus state', () => {
  const source = readFileSync(path.resolve('src/renderer/components/agent/AgentsView.tsx'), 'utf8');
  const fields = [...source.matchAll(/<(?:input|textarea)\b[\s\S]*?\/>/g)]
    .map(([field]) => field)
    .filter(field => field.includes('data-agent-form-field="true"'));
  expect(fields).toHaveLength(3);
  for (const [value, className] of [['editedName', 'employee-basic-input'], ['editedDescription', 'employee-basic-textarea']]) {
    const field = fields.find(candidate => candidate.includes(`value={${value}}`));
    expect(field).toContain(`className="${className}"`);
  }
  const settingsField = fields.find(field => field.includes('value={config.value}'));
  expect(settingsField).toContain('maxLength={config.limit}');
  for (const value of ['editedRole', 'editedSystemPrompt', 'editedIdentity', 'editedUserInfo']) {
    expect(source).toContain(`value: ${value}, onChange:`);
  }

  const css = postcss.parse(readFileSync(path.resolve('src/renderer/components/agent/employeeAppearance.css'), 'utf8'));
  const declarationsFor = (selector: string): Record<string, string> => {
    const declarations: Record<string, string> = {};
    css.walkRules(rule => {
      if (!rule.selectors.includes(selector) || rule.parent?.type === 'atrule') return;
      rule.walkDecls(declaration => { declarations[declaration.prop] = declaration.value; });
    });
    return declarations;
  };
  for (const selector of ['.employee-basic-input', '.employee-basic-textarea', '.employee-settings-editor textarea']) {
    expect(declarationsFor(selector)).toMatchObject({ border: '1px solid #ebebeb', 'border-radius': '8px' });
    expect(declarationsFor(`${selector}:focus`)).toMatchObject({ 'border-color': '#294afb' });
  }
});

test('applies the requested border color only to employee fields in non-custom light themes', () => {
  const css = postcss.parse(readFileSync(path.resolve('src/renderer/components/skin/skinPresentation.css'), 'utf8'));
  const selectors: string[] = [];
  css.walkRules(rule => {
    if (!rule.selector.includes('data-agent-form-field')) return;
    selectors.push(rule.selector);
    rule.walkDecls('border-color', declaration => {
      expect(declaration.value).toBe('#EBEBEB');
    });
  });
  expect(selectors).toEqual([
    'html:not(.dark) [data-agent-form-field="true"]:not(:where([data-skin-active="true"] *))',
  ]);
});
