import { configureStore } from '@reduxjs/toolkit';
import { AgentId } from '@shared/agent';
import { AuthSessionStatus } from '@shared/auth/constants';
import { ProviderName } from '@shared/providers';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Provider } from 'react-redux';
import { afterEach, expect, test, vi } from 'vitest';

import { i18nService } from '../services/i18n';
import type { Model } from '../store/slices/modelSlice';
import ModelSelector from './ModelSelector';

vi.mock('react-dom', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-dom')>(),
  createPortal: (children: React.ReactNode) => children,
}));

afterEach(() => vi.unstubAllGlobals());

const renderSelector = (
  model: Model,
  props: Partial<React.ComponentProps<typeof ModelSelector>> = {},
) => {
  vi.stubGlobal('document', { body: {} });
  const store = configureStore({
    reducer: () => ({
      model: { availableModels: [model], defaultSelectedModel: model },
      agent: { currentAgentId: AgentId.Main },
      auth: { isLoggedIn: true, isLoading: false },
      login: { isLoggedIn: false },
    }),
  });
  return renderToStaticMarkup(React.createElement(Provider, {
    store,
    children: React.createElement(ModelSelector, { open: true, ...props }),
  }));
};

const modelFixture: Model = {
  id: 'test-chat-model',
  name: 'Test chat model',
  providerKey: ProviderName.DeepSeek,
};

test.each([false, true])('empty enterprise-only selector shows loading while portal loading is %s', (portalLoading) => {
  const store = configureStore({
    reducer: () => ({
      model: { availableModels: [], defaultSelectedModel: { id: '', name: '' } },
      agent: { currentAgentId: AgentId.Main },
      auth: { isLoggedIn: false, isLoading: portalLoading },
      login: { isLoggedIn: true },
    }),
  });
  const html = renderToStaticMarkup(React.createElement(Provider, {
    store,
    children: React.createElement(ModelSelector),
  }));

  expect(html).toContain(i18nService.t('modelSelectorModelsLoading'));
  expect(html).not.toContain(i18nService.t('modelSelectorNoModels'));
});

// 2026-11-05：登录过期时 forceLogout 会把两个登录 slice 和模型清单一起清空，
// 旧判据落进「请先在设置中配置模型」——服务端模型没有配置入口，用户照着找永远
// 找不到。过期要报「登录已过期」，且不能停在「加载中」永远转圈。
test.each([
  ['both slices cleared', { isLoggedIn: false, isLoading: false }, { isLoggedIn: false }],
  ['enterprise slice stale', { isLoggedIn: false, isLoading: false }, { isLoggedIn: true }],
  ['portal slice still lit', { isLoggedIn: true, isLoading: false }, { isLoggedIn: false }],
])('expired session shows sign-in copy instead of configure-models (%s)', (_label, auth, login) => {
  const store = configureStore({
    reducer: () => ({
      model: { availableModels: [], defaultSelectedModel: { id: '', name: '' } },
      agent: { currentAgentId: AgentId.Main },
      auth: { ...auth, sessionStatus: AuthSessionStatus.Expired },
      login,
    }),
  });
  const html = renderToStaticMarkup(React.createElement(Provider, {
    store,
    children: React.createElement(ModelSelector),
  }));

  expect(html).toContain(i18nService.t('modelSelectorAuthExpired'));
  expect(html).not.toContain(i18nService.t('modelSelectorNoModels'));
  expect(html).not.toContain(i18nService.t('modelSelectorModelsLoading'));
});

// 对照组：从未登录过（sessionStatus 不是 Expired）仍保留原文案，别把
// 「去配本地 provider」的人也一起赶去重新登录。
test('never-signed-in selector still asks for model configuration', () => {
  const store = configureStore({
    reducer: () => ({
      model: { availableModels: [], defaultSelectedModel: { id: '', name: '' } },
      agent: { currentAgentId: AgentId.Main },
      auth: { isLoggedIn: false, isLoading: false, sessionStatus: AuthSessionStatus.Unauthenticated },
      login: { isLoggedIn: false },
    }),
  });
  const html = renderToStaticMarkup(React.createElement(Provider, {
    store,
    children: React.createElement(ModelSelector),
  }));

  expect(html).toContain(i18nService.t('modelSelectorNoModels'));
  expect(html).not.toContain(i18nService.t('modelSelectorAuthExpired'));
});

test.each([false, true])('chat trigger keeps rounded corners and 8px horizontal padding when compact=%s', (compact) => {
  const html = renderSelector(modelFixture, { compact });
  const trigger = html.match(/<button\b[^>]*>/)?.[0] ?? '';
  expect(trigger).toContain('rounded-2xl px-2');
});

test.each([false, true])('compact chat trigger uses the same rotating 12px Alibaba dropdown arrow when open=%s', (open) => {
  const html = renderSelector(modelFixture, { compact: true, open });
  const arrow = html.match(/<i\b[^>]*icon-icon_xiala[^>]*>/)?.[0] ?? '';
  expect(arrow).toContain('h-3 w-3');
  expect(arrow).toContain('transition-transform duration-200');
  expect(arrow.includes('rotate-180')).toBe(open);
  expect(arrow).toContain('[&amp;::before]:w-full [&amp;::before]:shrink-0 [&amp;::before]:text-left');
  expect(arrow).toContain('font-size:12px');
});

test.each([false, true])('selected chat model uses a checkmark without a background when server=%s', (isServerModel) => {
  const html = renderSelector({ ...modelFixture, isServerModel, group: '3' });
  const row = html.match(/<button[^>]*aria-pressed="true"[\s\S]*?<\/button>/)?.[0];

  expect(row).toBeDefined();
  expect(row).toContain('M16.25 5.75 8.5 13.5 4.75 9.75');
  expect(row).toContain('text-[#294AFB]');
  expect(row).toContain('flex h-4 w-4 shrink-0 items-center justify-center');
  expect(row).not.toContain('bg-[#E1E3E8]');
  expect(row).not.toContain('dark:bg-[#212C46]');
});

test('remote model icons use 16px containers in light and dark themes', () => {
  const html = renderSelector({ ...modelFixture, iconUrl: '/test-model.png', iconUrlDark: '/test-model-dark.png' });
  const row = html.match(/<button[^>]*aria-pressed="true"[\s\S]*?<\/button>/)?.[0];

  expect(row).toContain('h-4 w-4 rounded object-cover dark:hidden');
  expect(row).toContain('hidden h-4 w-4 rounded object-cover dark:block');
  expect(row).not.toContain('h-5 w-5');
});

test.each([false, true])('reserves the trailing checkmark column without shifting the multiplier when server=%s', (isServerModel) => {
  const model = { ...modelFixture, isServerModel, group: '3', costMultiplier: 2, priceIndex: 2 };
  const selectedHtml = renderSelector(model);
  const unselectedHtml = renderSelector(model, { value: null, onChange: vi.fn() });
  const selectedRow = selectedHtml.match(/<button[^>]*aria-pressed="true"[\s\S]*?<\/button>/)?.[0] ?? '';
  const unselectedRow = unselectedHtml.match(/<button[^>]*aria-pressed="false"[\s\S]*?<\/button>/)?.[0] ?? '';
  const slot = '<span aria-hidden="true" class="flex h-4 w-4 shrink-0 items-center justify-center">';

  expect(selectedRow).toContain(slot);
  expect(unselectedRow).toContain(`${slot}</span></button>`);
  expect(selectedRow).toContain('>2x</span>');
  expect(unselectedRow).toContain('>2x</span>');
  expect(selectedRow.slice(selectedRow.lastIndexOf(slot))).toContain('<svg');
  expect(selectedRow.slice(0, selectedRow.lastIndexOf(slot)).replace('aria-pressed="true"', ''))
    .toBe(unselectedRow.slice(0, unselectedRow.lastIndexOf(slot)).replace('aria-pressed="false"', ''));
});

test.each([false, true])('Auto renders a 26 by 16 switch with the correct state when on=%s', (on) => {
  const html = renderSelector(modelFixture, { autoSwitch: { on, onToggle: vi.fn() } });
  const row = html.match(/<button[^>]*role="switch"[\s\S]*?<\/button>/)?.[0];

  expect(row).toContain(`aria-checked="${on}"`);
  expect(row).toContain('h-[16px] w-[26px]');
  expect(row).toContain('rounded-[999px]');
  expect(row).toContain(on ? 'translate-x-[10px]' : 'translate-x-0');
  expect(row).not.toContain('<svg');
});

test.each([false, true])('Auto uses the dropdown icon in the trigger when collapsed=%s', (collapsed) => {
  const html = renderSelector(modelFixture, {
    value: null,
    onChange: vi.fn(),
    defaultLabel: 'Auto',
    collapsed,
    compact: true,
    autoSwitch: { on: true, onToggle: vi.fn() },
  });
  const trigger = html.match(/<button\b[^>]*>[\s\S]*?<\/button>/)?.[0] ?? '';
  const switchRow = html.match(/<button[^>]*role="switch"[\s\S]*?<\/button>/)?.[0] ?? '';
  const triggerIcon = trigger.match(/<i\b[^>]*icon-Nw_icon_zidongmoshi[^>]*><\/i>/)?.[0];

  expect(triggerIcon).toBeDefined();
  expect(triggerIcon).toContain('h-4 w-4');
  expect(triggerIcon).toContain('font-size:16px');
  expect(switchRow).toContain(triggerIcon);
  expect(triggerIcon).not.toContain('text-');
  expect(trigger).toContain('text-[#181818]');
  expect(trigger).toContain('dark:text-claude-darkText');
  expect(trigger).not.toContain('>A</span>');
  if (collapsed) expect(trigger).toContain('aria-label="Auto"');
  if (!collapsed) {
    const label = trigger.match(/<span\b[^>]*>Auto<\/span>/)?.[0];
    expect(label).toBeDefined();
    expect(label).not.toContain('text-secondary');
  }
});

test('named models keep their existing icon instead of the Auto glyph', () => {
  const model = { ...modelFixture, iconUrl: '/test-model.png' };
  const html = renderSelector(model, {
    value: model,
    onChange: vi.fn(),
    defaultLabel: 'Auto',
    autoSwitch: { on: false, onToggle: vi.fn() },
  });
  const trigger = html.match(/<button\b[^>]*>[\s\S]*?<\/button>/)?.[0] ?? '';
  expect(trigger).toContain('src="/test-model.png"');
  expect(trigger).not.toContain('icon-Nw_icon_zidongmoshi');
});
