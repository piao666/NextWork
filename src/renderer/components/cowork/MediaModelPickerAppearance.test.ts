import { readFileSync } from 'node:fs';

import { configureStore } from '@reduxjs/toolkit';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Provider } from 'react-redux';
import { afterEach, expect, test, vi } from 'vitest';

import { i18nService } from '../../services/i18n';
import Tooltip, { TooltipPosition } from '../ui/Tooltip';
import MediaModelPicker from './MediaModelPicker';
import { MediaModelTrigger } from './MediaModelTrigger';

vi.mock('../ui/Tooltip', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../ui/Tooltip')>();
  return {
    ...actual,
    default: vi.fn((props: React.ComponentProps<typeof Tooltip>) => React.createElement(React.Fragment, null, props.children)),
  };
});

afterEach(() => {
  vi.clearAllMocks();
  i18nService.setLanguage('zh', { persist: false });
});

const renderPicker = (props: Partial<React.ComponentProps<typeof MediaModelPicker>> = {}) => {
  const store = configureStore({
    reducer: () => ({
      login: { isLoggedIn: false, userInfo: null },
      auth: { isLoggedIn: false },
      cowork: { mediaModels: { image: [], video: [] }, mediaSelection: {} },
    }),
  });
  return renderToStaticMarkup(React.createElement(Provider, {
    store,
    children: React.createElement(MediaModelPicker, { draftKey: 'appearance-test', splitTriggers: true, ...props }),
  }));
};

test.each(['zh', 'en'] as const)('split triggers have independent top tooltips in %s', (language) => {
  i18nService.setLanguage(language, { persist: false });
  renderPicker();
  // renderToStaticMarkup 会对 mock 组件发一次零参探针调用（props 为
  // undefined），只统计真实渲染调用，否则凭空多出一个「tooltip」。
  const tooltips = vi.mocked(Tooltip).mock.calls
    .map(([props]) => props)
    .filter((props): props is React.ComponentProps<typeof Tooltip> => Boolean(props));

  expect(tooltips).toHaveLength(2);
  expect(tooltips.map(({ content }) => content)).toEqual(language === 'zh'
    ? ['选择图片模型', '选择视频模型']
    : ['Select image model', 'Select video model']);
  for (const tooltip of tooltips) {
    expect(tooltip.position).toBe(TooltipPosition.Top);
    expect(tooltip.delay).toBe(250);
    expect(tooltip.disabled).toBe(false);
    expect(React.isValidElement(tooltip.children) && tooltip.children.type).toBe(MediaModelTrigger);
  }
});

test('media triggers match the chat radius and have content-sized 8px horizontal padding', () => {
  const html = renderPicker();
  const buttons = html.match(/<button\b[^>]*>/g) ?? [];

  expect(buttons).toHaveLength(2);
  for (const button of buttons) {
    expect(button).toContain('rounded-2xl px-2');
    expect(button).not.toContain('w-[116px]');
  }
});

test('disabled media triggers also disable tooltips', () => {
  const html = renderPicker({ disabled: true });
  expect(html.match(/disabled=""/g)).toHaveLength(2);
  expect(vi.mocked(Tooltip).mock.calls.every(([props]) => props.disabled)).toBe(true);
});

test('split dropdown arrows constrain the wide iconfont advance to their 12px containers', () => {
  const html = renderPicker();
  const arrows = html.match(/<i\b[^>]*icon-icon_xiala[^>]*>/g) ?? [];

  expect(arrows).toHaveLength(2);
  for (const arrow of arrows) {
    expect(arrow).toContain('h-3 w-3');
    expect(arrow).toContain('transition-transform duration-200');
    expect(arrow).toContain('[&amp;::before]:w-full [&amp;::before]:shrink-0 [&amp;::before]:text-left');
  }
});

test('each split media arrow rotates only while its own dropdown is open', () => {
  const source = readFileSync(new URL('./MediaModelPicker.tsx', import.meta.url), 'utf8');
  expect(source).toContain('expanded={isOpen && activeTab === mediaType}');
  const trigger = readFileSync(new URL('./MediaModelTrigger.tsx', import.meta.url), 'utf8');
  expect(trigger).toContain("expanded ? 'rotate-180' : ''");
});

test.each([false, true])('compact and menu entries keep their existing tooltip behavior when menuEntry=%s', (menuEntry) => {
  renderPicker({ splitTriggers: false, menuEntry });
  expect(Tooltip).not.toHaveBeenCalled();
});

test('the prompt disables the shared tooltip for split media triggers', () => {
  const source = readFileSync(new URL('./CoworkPromptInput.tsx', import.meta.url), 'utf8');
  expect(source).toContain('disabled={useUnifiedLargeInputControls || mediaModelPickerOpen}');
});


test('narrow split triggers retain accessible icon buttons without labels or arrows taking space', () => {
  const html = renderPicker({ compactTriggers: true });
  expect(html.match(/<button\b/g)).toHaveLength(2);
  expect(html.match(/<span class="hidden">/g)).toHaveLength(2);
  expect(html).toContain('icon-Nw_icon_tupianshengcheng');
  expect(html).toContain('icon-Nw_icon_shipinshengcheng');
  expect(html).not.toContain('icon-icon_xiala');
  expect(html.match(/aria-label=/g)).toHaveLength(2);
});
