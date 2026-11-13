import { readFileSync } from 'node:fs';
import path from 'node:path';

import { configureStore } from '@reduxjs/toolkit';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Provider } from 'react-redux';
import { expect, test, vi } from 'vitest';

import { type Artifact, ArtifactTypeValue } from '../../types/artifact';
import ArtifactPreviewCard from './ArtifactPreviewCard';
import ArtifactPreviewIdentity from './ArtifactPreviewIdentity';

vi.mock('./ArtifactFileShareController', () => ({
  useOptionalArtifactFileShare: () => ({ openShare: vi.fn() }),
}));

const artifactFixture: Artifact = {
  id: 'artifact-1',
  messageId: 'message-1',
  sessionId: 'session-1',
  type: ArtifactTypeValue.Document,
  title: 'report.docx',
  fileName: 'report.docx',
  filePath: 'C:/project/report.docx',
  content: '',
  createdAt: 1,
};

test.each([
  [ArtifactTypeValue.Document, 'report.docx', 'icon-word_da'],
  [ArtifactTypeValue.Code, 'script.py', 'icon-daima_da'],
  [ArtifactTypeValue.Video, 'movie.mp4', 'icon-shipin_da'],
  [ArtifactTypeValue.Document, 'report.xlsx', 'icon-biaoge_da'],
  [ArtifactTypeValue.Document, 'report.csv', 'icon-biaoge_da'],
  [ArtifactTypeValue.Document, 'report.pdf', 'icon-PDF_da'],
  [ArtifactTypeValue.Document, 'diagram.drawio', 'icon-mermaidtubiao_da'],
  [ArtifactTypeValue.Image, 'photo.png', 'icon-tupian_da'],
  [ArtifactTypeValue.Html, 'index.html', 'icon-wangye_da'],
  [ArtifactTypeValue.Document, 'slides.pptx', 'icon-PPT_da'],
  [ArtifactTypeValue.Mermaid, 'chart', 'icon-mermaidtubiao_da'],
  [ArtifactTypeValue.Markdown, 'report.md', 'icon-Markdown_da'],
  [ArtifactTypeValue.Svg, 'drawing.svg', 'icon-SVG_da'],
  [ArtifactTypeValue.Document, 'report.rtf', 'icon-qitaofficegeshi_da'],
  [ArtifactTypeValue.Text, 'notes.txt', 'icon-wenben_da'],
  [ArtifactTypeValue.LocalService, 'app', 'icon-bendiwebfuwu_da'],
] as const)('renders the requested icon for %s %s', (type, fileName, iconName) => {
  const html = renderToStaticMarkup(React.createElement(ArtifactPreviewIdentity, {
    artifact: { ...artifactFixture, type, fileName },
  }));

  expect(html).toContain(`src="/iconfont/artifacts/${iconName}.svg"`);
  expect(html).not.toContain(`iconfont ${iconName}`);
  expect(html).not.toContain('style="color:');
  expect(html).not.toContain('iconImg/');
  const localSvg = readFileSync(path.resolve(`public/iconfont/artifacts/${iconName}.svg`), 'utf8');
  expect(localSvg).toContain('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">');
  expect(localSvg).toContain('<path ');
  expect(localSvg).toMatch(/fill="#[0-9a-f]{6}"/i);
  expect(localSvg.trim()).toMatch(/<\/svg>$/);
  expect(localSvg).not.toMatch(/<script|\bon\w+\s*=|href\s*=|url\(/i);
});

test('preserves the original Word body, folded corner and white letter colors', () => {
  const svg = readFileSync(path.resolve('public/iconfont/artifacts/icon-word_da.svg'), 'utf8');
  expect(svg).toContain('fill="#4E8FE0"');
  expect(svg).toContain('fill="#94BCEE"');
  expect(svg).toContain('fill="#FFFFFF"');
  expect(svg.match(/<path\b/g)).toHaveLength(3);
});

test.each([true, false])('renders 16px card titles with and without an open menu (%s)', (hasFilePath) => {
  const store = configureStore({ reducer: () => ({}) });
  const html = renderToStaticMarkup(React.createElement(Provider, {
    store,
    children: React.createElement(ArtifactPreviewCard, {
      artifact: { ...artifactFixture, filePath: hasFilePath ? artifactFixture.filePath : undefined },
    }),
  }));

  expect(html).toContain('text-[16px] font-medium text-foreground truncate');
  expect(html).not.toContain('iconfont icon-word_da');
  expect(html).toContain('src="/iconfont/artifacts/icon-word_da.svg"');
  if (hasFilePath) {
    expect(html).toContain('border-[#B5B5B5] dark:border-border');
    const actions = html.match(/<button[^>]*class="artifact-preview-card-action[^>]*>/g) ?? [];
    expect(actions).toHaveLength(2);
    for (const action of actions) {
      expect(action).toContain('border-[0.5px]');
      expect(action).toContain('border-[#B5B5B5] dark:border-border');
    }
  }
});

test('keeps default card colors separate from dark mode and custom skins', () => {
  const css = readFileSync(path.resolve('src/renderer/index.css'), 'utf8').replace(/\r\n/g, '\n');
  expect(css).toContain('.artifact-preview-card-row {\n  background-color: #F2F2F2;');
  expect(css).toContain('.artifact-preview-card-row:hover {\n  background-color: #E6E6E6;');
  expect(css).toContain('.dark .artifact-preview-card-row {');
  expect(css).toContain('.dark .artifact-preview-card-row:hover {\n  background-color: var(--lobster-surface-raised);');
  expect(css).toContain('[data-skin-active="true"] .artifact-preview-card-row:hover {\n  background-color: var(--lobster-border);');
  expect(css).toContain('[data-skin-active="true"] .artifact-preview-card-row {\n  background-color: var(--lobster-surface-raised);');
  expect(css).toContain('[data-skin-active="true"] .artifact-preview-card-action {\n  border-color: var(--lobster-border);');
});

test('keeps the only open-with action on the right without a hidden share slot', () => {
  const store = configureStore({ reducer: () => ({}) });
  const html = renderToStaticMarkup(React.createElement(Provider, {
    store,
    children: React.createElement(ArtifactPreviewCard, {
      artifact: { ...artifactFixture, type: ArtifactTypeValue.Video, title: 'movie.mp4', fileName: 'movie.mp4', filePath: 'C:/movie.mp4' },
    }),
  }));
  expect(html.match(/class="artifact-preview-card-action/g)).toHaveLength(1);
  expect(html).toContain('artifact-preview-card-action ml-auto');
  expect(html).not.toContain('invisible inline-flex');
});
