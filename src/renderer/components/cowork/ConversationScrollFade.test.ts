import { readFileSync } from 'node:fs';
import path from 'node:path';

import postcss from 'postcss';
import { expect, test } from 'vitest';

import { shouldShowConversationScrollFade } from './conversationScrollPolicy';

test.each([
  [1000, 0, 500, true],
  [1000, 450, 500, true],
  [1000, 497, 500, true],
  [1000, 499, 500, false],
  [1000, 500, 500, false],
  [1000, 510, 500, false],
  [500, 0, 500, false],
  [300, 0, 500, false],
])('shows the fade only when content remains below (%s, %s, %s)', (scrollHeight, scrollTop, clientHeight, expected) => {
  expect(shouldShowConversationScrollFade(scrollHeight, scrollTop, clientHeight)).toBe(expected);
});

test('anchors a noninteractive fade below the scroll-to-bottom button and above the composer', () => {
  const source = readFileSync(path.resolve('src/renderer/components/cowork/CoworkSessionDetail.tsx'), 'utf8');
  const fadeIndex = source.indexOf('data-skin-conversation-scroll-fade="true"');
  const fade = source.slice(source.lastIndexOf('{!isExportingImage', fadeIndex), fadeIndex + 180);
  expect(fade).toContain('aria-hidden="true"');
  expect(fade).toContain('!isExportingImage');
  expect(fade).toContain('!isArtifactPanelExpanded && showConversationScrollFade');
  expect(fade).toContain('pointer-events-none absolute inset-x-0 bottom-0 z-10 h-16');
  expect(fadeIndex).toBeLessThan(source.indexOf('{!isExportingImage && shouldShowScrollToBottom && ('));
  expect(fadeIndex).toBeLessThan(source.indexOf('ref={promptInputAreaRef}'));
  expect(source).toContain('absolute bottom-4 left-1/2 z-20');
  expect(source).toContain('new ResizeObserver(syncConversationScrollFade)');
  expect(source).toContain('observer.observe(container)');
  expect(source).toContain('Array.from(container.children).forEach(child => observer.observe(child))');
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
