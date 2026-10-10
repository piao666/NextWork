import { readFileSync } from 'node:fs';
import path from 'node:path';

import postcss from 'postcss';
import { expect, test } from 'vitest';

test('anchors a noninteractive fade below the scroll-to-bottom button and above the composer', () => {
  const source = readFileSync(path.resolve('src/renderer/components/cowork/CoworkSessionDetail.tsx'), 'utf8');
  const fadeIndex = source.indexOf('data-skin-conversation-scroll-fade="true"');
  const fade = source.slice(source.lastIndexOf('{!isArtifactPanelExpanded', fadeIndex), fadeIndex + 180);
  expect(fade).toContain('aria-hidden="true"');
  expect(fade).toContain('pointer-events-none absolute inset-x-0 bottom-0 z-10 h-16');
  expect(fadeIndex).toBeLessThan(source.indexOf('{shouldShowScrollToBottom && ('));
  expect(fadeIndex).toBeLessThan(source.indexOf('ref={promptInputAreaRef}'));
  expect(source).toContain('absolute bottom-4 left-1/2 z-20');
});

test('fades from the conversation background to transparent without imposing white on themes', () => {
  const css = postcss.parse(readFileSync(path.resolve('src/renderer/components/skin/skinPresentation.css'), 'utf8'));
  const colors: Record<string, string> = {};
  const gradients: string[] = [];
  css.walkRules(rule => {
    if (!rule.selector.includes('data-skin-conversation-scroll-fade')) return;
    rule.walkDecls('--conversation-scroll-fade-color', declaration => {
      colors[rule.selector] = declaration.value;
    });
    rule.walkDecls('background', declaration => {
      gradients.push(declaration.value);
    });
  });
  expect(gradients).toEqual(['linear-gradient(0deg, var(--conversation-scroll-fade-color) 0%, transparent 100%)']);
  expect(colors).toEqual({
    '[data-skin-conversation-scroll-fade="true"]': 'var(--lobster-surface)',
    '.dark [data-skin-conversation-scroll-fade="true"]': 'var(--lobster-background)',
    '[data-skin-presentation="immersive_shell"] [data-skin-conversation-scroll-fade="true"]': 'var(--lobster-skin-canvas)',
  });
});
