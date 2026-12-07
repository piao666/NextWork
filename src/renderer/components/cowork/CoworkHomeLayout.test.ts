import { readFileSync } from 'node:fs';
import path from 'node:path';

import postcss from 'postcss';
import { expect, test } from 'vitest';

test('centers home composer growth with a 72px top limit without measuring prompt examples', () => {
  const source = readFileSync(path.resolve('src/renderer/components/cowork/CoworkHomeContent.tsx'), 'utf8');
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
  expect(declarations['overflow-anchor']).toBe('none');
  expect(declarations['padding-top']).toBe('max(72px, calc(50cqh - 90px - var(--cowork-home-prompt-height, 180px) / 2))');
  expect(source).toContain('const homePromptLayoutRef = useHomePromptLayout();');
  expect(source).toMatch(/ref=\{homePromptLayoutRef\}\s+className="cowork-home-prompt /);
  expect(source.match(/ref=\{homePromptLayoutRef\}/g)).toHaveLength(1);
});

test('aligns the home add button with the folder icon and shifts the media controls together', () => {
  const source = readFileSync(path.resolve('src/renderer/components/cowork/CoworkPromptInput.tsx'), 'utf8');
  const homePrompt = source.slice(source.indexOf('<CoworkHomePromptView'));
  const toolbar = homePrompt.match(/<div ref=\{largeToolbarRef\}[^>]*>/)?.[0];
  expect(toolbar).toContain('pl-3 pr-4 pb-2 pt-1');
  expect(source).toContain("hasAttachments ? 'pt-1.5' : hasActiveNonSkillContext ? 'pt-2' : 'pt-3'");
  expect(homePrompt).toContain('{voiceRecordingUiState.showLargeInputControls && largeInputToolActions}');
  const view = readFileSync(path.resolve('src/renderer/components/cowork/CoworkHomePromptView.tsx'), 'utf8');
  expect(view).toContain("h-[42px] rounded-b-2xl pl-[13px] pr-4");
  expect(view).toContain('absolute inset-x-0 bottom-0 h-[58px] rounded-b-2xl bg-[#F3F4F6]');

  const css = postcss.parse(readFileSync(path.resolve('src/renderer/index.css'), 'utf8'));
  let addButtonWidth = 0;
  css.walkRules('.prompt-toolbar-btn', rule => {
    rule.walkDecls('width', declaration => { addButtonWidth = Number.parseFloat(declaration.value); });
  });
  const surfaceBorder = 1;
  const toolbarLeftPadding = 12;
  const addIconWidth = 16;
  const footerLeftPadding = 13;
  const folderButtonLeftPadding = 8;
  expect(surfaceBorder + toolbarLeftPadding + (addButtonWidth - addIconWidth) / 2).toBe(footerLeftPadding + folderButtonLeftPadding);
  expect(source).toContain('className={`relative flex items-center justify-between ${largeToolbarGapClass} px-4 pb-2 pt-1`}');
});
