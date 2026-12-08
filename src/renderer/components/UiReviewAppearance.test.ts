import { readFileSync } from 'node:fs';

import postcss from 'postcss';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';

import iconAssets from './icons/employeeIconAssets.json';
import { EmployeeIconName } from './icons/employeeIconData';
import Toast from './Toast';

const readSource = (relativePath: string) => readFileSync(`src/renderer/${relativePath}`, 'utf8');
const declarationsFor = (relativePath: string, selector: string) => {
  const declarations: Record<string, string> = {};
  postcss.parse(readSource(relativePath)).walkRules(rule => {
    if (rule.selector !== selector || (rule.parent?.type === 'atrule' && rule.parent.name !== 'layer')) return;
    rule.walkDecls(declaration => { declarations[declaration.prop] = declaration.value; });
  });
  return declarations;
};

describe('UI review rows 40–80', () => {
  test('includes bubble padding in the 310px height and uses 28px text lines', () => {
    const bubble = declarationsFor('index.css', '.cowork-user-message-bubble');
    const text = declarationsFor('index.css', '.cowork-user-message-text');
    expect(bubble['max-width']).toBe('min(100%, 768px)');
    expect(bubble.padding).toBe('12px');
    expect(Number.parseFloat(text['max-height']) + 2 * Number.parseFloat(bubble.padding)).toBe(310);
    expect(text['line-height']).toBe('28px');
    expect(text.color).toBe('inherit');
    expect(declarationsFor('index.css', 'html:where([data-theme="classic-light"]):not(.dark) .cowork-user-message-bubble:not(:where([data-skin-active="true"] *))').color).toBe('#181818');
    expect(declarationsFor('index.css', '.markdown-paragraph')['line-height']).toBe('28px');
    expect(declarationsFor('index.css', '.markdown-paragraph:has(> br)')['line-height']).toBe('28px');
  });

  test('uses the measured light scrollbar and timestamp colors', () => {
    const theme = 'html:where([data-theme="classic-light"]):not(.dark)';
    expect(declarationsFor('index.css', theme)['--lobster-scroll-thumb']).toBe('rgba(0, 0, 0, 0.1)');
    expect(declarationsFor('index.css', `${theme} .cowork-user-message-time`).color).toBe('#6b6b6b');
  });

  test('exports rendered turns without clipping text or capturing floating controls', () => {
    const source = readSource('components/cowork/CoworkSessionDetail.tsx');
    expect(source).toContain('data-exporting={isExportingImage}');
    expect(source).toContain('const alwaysRender = isExportingImage ||');
    expect(source).toContain('if (!container || isExportingImage) return;');
    for (const state of ['selectedTextAction', 'shouldShowTurnNavigationRail', 'railTooltip', 'shouldShowScrollToBottom']) {
      expect(source).toContain(`!isExportingImage && ${state}`);
    }
    expect(source).toContain('!isExportingImage && !isArtifactPanelExpanded && showConversationScrollFade');
    expect(declarationsFor('index.css', "[data-exporting='true'] .cowork-user-message-text")['max-height']).toBe('none');
    expect(source.indexOf('const initialScrollTop =')).toBeLessThan(source.indexOf('setIsExportingImage(true)'));
  });

  test('places the pictured home footer below the input without moving the conversation footer', () => {
    const source = readSource('components/cowork/CoworkPromptInput.tsx') + readSource('components/cowork/CoworkHomePromptView.tsx');
    expect(source).toContain("const LARGE_PROMPT_CONTEXT_FOOTER_CLASS = 'h-[42px] rounded-b-2xl pl-[13px] pr-4'");
    expect(source).toContain('-mt-4 min-h-[50px] rounded-b-2xl pl-[26px] pr-4 pb-0 pt-[22px] grid');
    expect(source).toContain('ml-auto flex h-full shrink-0 items-center text-[12px] leading-[22px] text-[#B5B5B5]');
  });

  test('keeps hidden cowork scrollbars from shifting message text', () => {
    const scrollbar = declarationsFor('index.css', '.cowork-scrollbar');
    expect(scrollbar['scrollbar-color']).toBe('transparent transparent');
    expect(scrollbar['scrollbar-gutter']).toBe('stable');
    const source = readSource('components/cowork/CoworkSessionDetail.tsx');
    expect(source).not.toContain("scrollbarGutter: 'stable both-edges'");
  });

  test('keeps creating labels and icon slots stable while removing the ellipsis', () => {
    const source = readSource('components/artifacts/ArtifactFileShareDialog.tsx');
    expect(source).toContain('inline-flex h-4 w-4 shrink-0 items-center justify-center');
    expect(source.match(/className="invisible col-start-1 row-start-1"/g)).toHaveLength(2);
    expect(source).toContain('bg-[#181818]');
    expect(source).toContain("${isCreating ? '' : 'disabled:opacity-50'}");
    const translations = readSource('services/i18n.ts');
    expect(translations).toContain("artifactFileShareCreating: '正在创建'");
    expect(translations).toContain("artifactFileShareCreating: 'Creating'");
  });

  test('uses a success check without replacing ordinary informational toasts', () => {
    const success = renderToStaticMarkup(createElement(Toast, { message: 'Exported', success: true, closeLabel: 'Close' }));
    const information = renderToStaticMarkup(createElement(Toast, { message: 'Notice', closeLabel: 'Close' }));
    expect(success).toContain('addtoast.svg');
    expect(success).toContain('role="status"');
    expect(information).not.toContain('addtoast.svg');
  });

  test('bundles the four matched Alibaba icons with their original path data', () => {
    for (const name of [EmployeeIconName.Add, EmployeeIconName.Upload, EmployeeIconName.DistillationDelete, EmployeeIconName.Close]) {
      expect(iconAssets[name].viewBox).toBe('0 0 1024 1024');
      expect(iconAssets[name].paths.length).toBeGreaterThan(0);
      expect(iconAssets[name].paths.every(path => /^[MmZzLlHhVvCcSsQqTtAaEe\d.,\s+-]+$/.test(path))).toBe(true);
    }
  });

  test('matches distillation offsets, tooltip arrow visibility and file delete states', () => {
    const css = 'components/agent/employeeDistillAppearance.css';
    expect(declarationsFor(css, '.employee-distill-material-note > span').bottom).toBe('10px');
    expect(declarationsFor(css, '.employee-distill-requirements-tooltip').overflow).toBe('visible');
    expect(declarationsFor(css, '.employee-distill-requirements-tooltip::after')).toMatchObject({
      left: 'var(--requirements-arrow-left, 50%)',
      transform: 'translateX(-50%)',
      'border-bottom': '0',
    });
    expect(declarationsFor(css, '.employee-distill-file-row:last-child')['border-bottom']).toBe('0');
    expect(declarationsFor(css, '.employee-distill-file-row > button:hover').background).toBe('transparent');
    expect(declarationsFor(css, '.employee-distill-close svg')).toMatchObject({ width: '20px', height: '20px' });
    expect(declarationsFor(css, '.employee-distill-model-section .digital-twin-model-selector').width).toBe('100%');
  });
});
