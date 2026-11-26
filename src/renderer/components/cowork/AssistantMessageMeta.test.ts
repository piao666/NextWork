import { configureStore } from '@reduxjs/toolkit';
import { ProviderName } from '@shared/providers';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Provider } from 'react-redux';
import { expect, test } from 'vitest';

import type { Model } from '../../store/slices/modelSlice';
import { toOpenClawModelRef } from '../../utils/openclawModelRef';
import ModelIcon from '../ModelIcon';
import AssistantMessageMeta, { getAssistantMessageCopyContent } from './AssistantMessageMeta';

const modelFixture: Model = {
  id: 'deepseek-v4-pro-0813',
  name: 'DeepSeek',
  providerKey: ProviderName.DeepSeek,
  iconUrl: '/models/deepseek-black.svg',
  iconUrlDark: '/models/deepseek-white.svg',
};

const renderMeta = (models: Model[], modelRef?: string, modelOverride?: string | null) => {
  const store = configureStore({
    reducer: () => ({ model: { availableModels: models, selectedModel: models[0] } }),
  });
  return renderToStaticMarkup(React.createElement(Provider, {
    store,
    children: React.createElement(AssistantMessageMeta, {
      message: { id: 'message-1', type: 'assistant', content: 'Done', timestamp: 1 },
      turnMetadata: modelRef ? { model: modelRef } : undefined,
      modelOverride,
    }),
  }));
};

// 用户要求：手选对话模型时生图，底部标签要显示真正干活的媒体模型，而不是驱动
// 这一轮的对话模型（2026-10-10）。
test('media turn label shows the media model instead of the turn driver model', () => {
  const html = renderMeta(
    [modelFixture],
    toOpenClawModelRef(modelFixture),
    'wan2.7-image-pro',
  );

  expect(html).toContain('wan2.7-image-pro');
  expect(html).not.toContain('deepseek-v4-pro-0813');
});

test('absent or blank model override falls back to the turn metadata model', () => {
  expect(renderMeta([modelFixture], toOpenClawModelRef(modelFixture)))
    .toContain('deepseek-v4-pro-0813');
  expect(renderMeta([modelFixture], toOpenClawModelRef(modelFixture), ''))
    .toContain('deepseek-v4-pro-0813');
  expect(renderMeta([modelFixture], toOpenClawModelRef(modelFixture), '   '))
    .toContain('deepseek-v4-pro-0813');
});

test('uses the same configured light and dark icons as the model list', () => {
  const html = renderMeta([modelFixture], toOpenClawModelRef(modelFixture));
  const listIcon = renderToStaticMarkup(React.createElement(ModelIcon, { model: modelFixture }));

  expect(html).toContain(listIcon);
  expect(html).toContain('src="/models/deepseek-black.svg"');
  expect(html).toContain('src="/models/deepseek-white.svg"');
  expect(html).toContain('dark:hidden');
  expect(html).toContain('dark:block');
  expect(html).not.toContain('<title>DeepSeek</title>');
  expect(html).not.toContain('#4D6BFE');
});

test('resolves the historical provider instead of using the selected model or duplicate ID', () => {
  const otherModel = { ...modelFixture, providerKey: ProviderName.OpenAI, iconUrl: '/other.svg', iconUrlDark: '/other-dark.svg' };
  const html = renderMeta([otherModel, modelFixture], toOpenClawModelRef(modelFixture));

  expect(html).toContain('src="/models/deepseek-black.svg"');
  expect(html).not.toContain('src="/other.svg"');
});

test('resolves a model ID without a provider when it is unique', () => {
  const html = renderMeta([modelFixture], modelFixture.id);
  expect(html).toContain('src="/models/deepseek-black.svg"');
});

test('keeps the model-list dark-mode inversion fallback for GLM', () => {
  const model: Model = { id: 'glm-test', name: 'GLM', providerKey: ProviderName.Zhipu, iconUrl: '/glm-black.png' };
  const html = renderMeta([model], model.id);
  expect(html).toContain('dark:block brightness-0 invert');
});

test('renders a monochrome brand fallback in messages when no image is configured', () => {
  const model = { ...modelFixture, iconUrl: undefined, iconUrlDark: undefined };
  const html = renderMeta([model], model.id);
  expect(html).toContain(renderToStaticMarkup(React.createElement(ModelIcon, { model, monochromeFallback: true })));
  expect(html).toContain('brightness-0 dark:invert');
  expect(renderToStaticMarkup(React.createElement(ModelIcon, { model }))).not.toContain('brightness-0');
});

test('does not borrow another model image when the recorded model is unavailable', () => {
  const html = renderMeta([modelFixture], 'unknown-model');
  expect(html).not.toContain('/models/deepseek-black.svg');
  expect(html).toContain('unknown-model');
});

test('does not invent a model label when model metadata is missing', () => {
  const html = renderToStaticMarkup(React.createElement(AssistantMessageMeta, {
    message: { id: 'message-1', type: 'assistant', content: 'Done', timestamp: 1 },
    turnMetadata: undefined,
  }));

  expect(html).not.toContain('<img');
});

test.each([undefined, true, false])('adds its own top margin only when enabled (%s)', (withTopMargin) => {
  const html = renderToStaticMarkup(React.createElement(AssistantMessageMeta, {
    message: { id: 'message-1', type: 'assistant', content: 'Done', timestamp: 1 },
    withTopMargin,
  }));
  const metaClasses = html.match(/class="([^"]*cowork-assistant-message-meta[^"]*)"/)?.[1].split(' ') ?? [];

  expect(metaClasses).toContain('cowork-assistant-message-meta');
  expect(metaClasses.includes('mt-4')).toBe(withTopMargin !== false);
});

test('fork action reuses the copy action button appearance', () => {
  const store = configureStore({
    reducer: () => ({ model: { availableModels: [modelFixture], selectedModel: modelFixture } }),
  });
  const html = renderToStaticMarkup(React.createElement(Provider, {
    store,
    children: React.createElement(AssistantMessageMeta, {
      message: { id: 'message-1', type: 'assistant', content: 'Done', timestamp: 1 },
      turnMetadata: { model: modelFixture.id },
      onFork: () => undefined,
    }),
  }));
  const actionClasses = [...html.matchAll(/<button[^>]*class="([^"]+)"/g)].map(match => match[1]);

  expect(actionClasses).toHaveLength(2);
  expect(actionClasses[0]).toBe(actionClasses[1]);
  expect(html).toContain('h-4 w-4');
});

// 2026-11-26 用户反馈：复制助手消息时带出了 `[embed ref=... /]` 卡片标记原文。
test('copy content drops canvas embed markers and keeps the surrounding text', () => {
  const content = '这是组织架构图：\n\n[embed ref="cv_4b98c364d18d4710862d285240ef2d52" title="6层组织架构图" height="640" /]\n\n图里共 6 层。';
  const copied = getAssistantMessageCopyContent({
    id: 'message-1', type: 'assistant', content, timestamp: 1,
  });

  expect(copied).not.toContain('[embed');
  expect(copied).toBe('这是组织架构图：\n\n图里共 6 层。');
});
