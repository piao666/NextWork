import { readFileSync } from 'node:fs';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';

import SkillSelectionIcon, { SKILL_SELECTION_ICON_PATH } from '../icons/SkillSelectionIcon';

const source = readFileSync(new URL('./CoworkPromptInput.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');

test('add menu mode icon uses a 16px box and font size', () => {
  expect(source).toMatch(/icon-Nw_icon_moshi inline-flex h-4 w-4[^]*?fontSize: 16, lineHeight: 1/);
});

test('add menu rows use 16px icon slots with the reviewed 14px kit glyph', () => {
  expect(source.match(/items-center gap-1\.5 rounded-lg px-2/g)?.length).toBeGreaterThanOrEqual(4);
  expect(source).toMatch(/icon-Nw_icon_fujian inline-flex h-4 w-4[^]*?fontSize: 16, lineHeight: 1/);
  expect(source).toMatch(/icon-NW_icon_zhuanjiataojian inline-flex h-4 w-4[^]*?fontSize: 14, lineHeight: 1/);
});

test('add menu skill icon reuses the inline skill shape at 16px', () => {
  expect(source).toContain('<SkillSelectionIcon fitToBounds className="h-4 w-4 shrink-0 scale-[0.875] text-[#181818] dark:text-[#f5f5f5]" />');
  expect(source).not.toContain('iconfont icon-NW_icon_jineng inline-flex');
  const html = renderToStaticMarkup(React.createElement(SkillSelectionIcon, { className: 'h-4 w-4', fitToBounds: true }));
  expect(html).toContain(SKILL_SELECTION_ICON_PATH);
  expect(html).toContain('viewBox="151.304 89.043 786.552 786.552"');
});

test('both mode options have rounded hover backgrounds without changing switch roles', () => {
  const options = source.match(/className="prompt-mode-option[^]*?aria-checked=\{[^}]+\}/g) ?? [];
  expect(options).toHaveLength(2);
  for (const option of options) {
    expect(option).toContain('rounded-md');
    expect(option).toContain('h-8 w-full shrink-0');
    expect(option).toContain('px-2');
    expect(option).toContain('role="menuitemcheckbox"');
  }
  expect(css).toContain('.prompt-mode-option:not(:disabled):hover');
  expect(source).toContain('className="-mx-2 flex flex-col gap-2"');
  expect(source).not.toContain('h-[148px] w-[180px]');
  expect(css).toMatch(/\.prompt-mode-option:not\(:disabled\):hover \{\s*background-color: color-mix\(in srgb, var\(--lobster-foreground\) 8%, transparent\);/);
  expect(css).toMatch(/\.prompt-mode-option[^\n]*classic-light|classic-light[^\n]*\.prompt-mode-option/);
});
