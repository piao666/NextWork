import { readFileSync } from 'node:fs';
import path from 'node:path';

import postcss from 'postcss';
import { expect, test } from 'vitest';

test('anchors the home composer to viewport height instead of recentering expanded prompt examples', () => {
  const source = readFileSync(path.resolve('src/renderer/components/cowork/CoworkView.tsx'), 'utf8');
  const css = postcss.parse(readFileSync(path.resolve('src/renderer/index.css'), 'utf8'));
  const declarations: Record<string, string> = {};
  css.walkRules(rule => {
    if (rule.selector === '.cowork-home-scroll-container' || rule.selector === '.cowork-home-content.cowork-home-main-layout') {
      rule.walkDecls(declaration => { declarations[declaration.prop] = declaration.value; });
    }
  });

  expect(source).toContain('cowork-home-scroll-container relative z-10 flex-1 overflow-y-auto min-h-0');
  expect(source).toContain('cowork-home-content cowork-home-main-layout relative flex min-h-full w-full min-w-[320px] flex-col items-center justify-start');
  expect(declarations['container-type']).toBe('size');
  expect(declarations['padding-top']).toBe('max(24px, calc(50cqh - 180px))');
});
