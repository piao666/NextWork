import { readFileSync } from 'node:fs';
import path from 'node:path';

import postcss from 'postcss';
import { expect, test } from 'vitest';

test('outlines all employee basic and settings fields without removing focus rings', () => {
  const source = readFileSync(path.resolve('src/renderer/components/agent/AgentsView.tsx'), 'utf8');
  const fields = [...source.matchAll(/data-agent-form-field="true"\s+className="([^"]+)"/g)];
  expect(fields).toHaveLength(6);
  for (const [, classes] of fields) {
    expect(classes).toContain('border border-border');
    expect(classes).not.toContain('border-none');
    expect(classes).toContain('rounded-lg');
  }
  expect(fields.filter(([, classes]) => classes.includes('focus:ring-2 focus:ring-primary'))).toHaveLength(5);
  for (const value of ['editedName', 'editedDescription', 'editedSystemPrompt', 'editedIdentity']) {
    const fieldStart = source.indexOf(`value={${value}}`);
    const field = source.slice(fieldStart, source.indexOf('/>', fieldStart));
    expect(field).toContain('data-agent-form-field="true"');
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
