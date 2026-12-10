import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { i18nService } from '@/services/i18n';
import { type Artifact, ArtifactTypeValue } from '@/types/artifact';

import {
  getPreviewCardDescriptor,
  PreviewCardDisplayKind,
  PreviewCardIconKind,
  PreviewCardOpenAction,
} from './previewCardPolicy';

const originalLanguage = i18nService.getLanguage();

const makeArtifact = (overrides: Partial<Artifact>): Artifact => ({
  id: 'artifact-1',
  messageId: 'message-1',
  sessionId: 'session-1',
  type: ArtifactTypeValue.Html,
  title: '欢迎页面',
  content: '',
  createdAt: 1,
  ...overrides,
});

beforeAll(() => {
  i18nService.setLanguage('zh', { persist: false });
});

afterAll(() => {
  i18nService.setLanguage(originalLanguage, { persist: false });
});

describe('preview card presentation policy', () => {
  test('presents an HTML artifact as a web page while keeping browser open behavior', () => {
    const descriptor = getPreviewCardDescriptor(makeArtifact({
      fileName: 'welcome.html',
      filePath: '/tmp/welcome.html',
    }));

    expect(descriptor).toMatchObject({
      displayKind: PreviewCardDisplayKind.WebPage,
      iconKind: PreviewCardIconKind.File,
      title: '欢迎页面',
      subtitle: '网页',
      hoverSubtitle: '在浏览器中打开',
      iconFileName: 'welcome.html',
      defaultOpenAction: PreviewCardOpenAction.Browser,
    });
  });

  test('forces the HTML file icon when an inline web page has no extension', () => {
    const descriptor = getPreviewCardDescriptor(makeArtifact({
      title: '内联页面',
      fileName: undefined,
      filePath: undefined,
    }));

    expect(descriptor.iconKind).toBe(PreviewCardIconKind.File);
    expect(descriptor.iconFileName).toBe('page.html');
  });

  test('presents a local service separately with a globe icon', () => {
    const descriptor = getPreviewCardDescriptor(makeArtifact({
      type: ArtifactTypeValue.LocalService,
      title: '订单系统',
      url: 'http://localhost:4173',
      content: 'http://localhost:4173',
    }));

    expect(descriptor).toMatchObject({
      displayKind: PreviewCardDisplayKind.LocalService,
      iconKind: PreviewCardIconKind.Globe,
      title: '订单系统',
      subtitle: '网页地址',
      supportsOpenMenu: false,
      defaultOpenAction: PreviewCardOpenAction.Browser,
    });
  });

  test('names a local service without a web project as a web address and hides open-with', () => {
    // 回复里只提到了一个已在运行的地址（技能自带服务、用户自己启动的服务），
    // 产物上没有项目目录：它只是一个地址而不是文件。
    const descriptor = getPreviewCardDescriptor(makeArtifact({
      type: ArtifactTypeValue.LocalService,
      title: '127.0.0.1:8787',
      url: 'http://127.0.0.1:8787/',
      content: 'http://127.0.0.1:8787/',
    }));

    expect(descriptor.subtitle).toBe('网页地址');
    expect(descriptor.supportsOpenMenu).toBe(false);
  });

  test('keeps a local service that belongs to a web project as before', () => {
    // 模型在某个目录里写了网页并启动服务：与改动前一致，
    // 副标题是「项目目录名 · 本地服务」（目录名由卡片组件拼接），并提供「打开方式」。
    const descriptor = getPreviewCardDescriptor(makeArtifact({
      type: ArtifactTypeValue.LocalService,
      title: '登录页面',
      url: 'http://localhost:4173/login-react.html',
      content: 'http://localhost:4173/login-react.html',
      localService: {
        url: 'http://localhost:4173/login-react.html',
        origin: 'http://localhost:4173',
        projectDirectory: 'C:\\Users\\me\\Sites\\my-site\\',
      },
    }));

    expect(descriptor.subtitle).toBe('本地服务');
    expect(descriptor.supportsOpenMenu).toBe(true);
  });

  test('keeps the open-with menu on file cards', () => {
    const htmlDescriptor = getPreviewCardDescriptor(makeArtifact({
      fileName: 'welcome.html',
      filePath: '/tmp/welcome.html',
    }));
    const pdfDescriptor = getPreviewCardDescriptor(makeArtifact({
      type: ArtifactTypeValue.Document,
      title: '季度报告.pdf',
      fileName: '季度报告.pdf',
      filePath: '/tmp/季度报告.pdf',
    }));

    expect(htmlDescriptor.supportsOpenMenu).toBe(true);
    expect(pdfDescriptor.supportsOpenMenu).toBe(true);
  });

  test('keeps regular files on file icons and preview behavior', () => {
    const descriptor = getPreviewCardDescriptor(makeArtifact({
      type: ArtifactTypeValue.Document,
      title: '季度报告.pdf',
      fileName: '季度报告.pdf',
      filePath: '/tmp/季度报告.pdf',
    }));

    expect(descriptor).toMatchObject({
      displayKind: PreviewCardDisplayKind.Document,
      iconKind: PreviewCardIconKind.File,
      subtitle: '文档 · PDF',
      hoverSubtitle: '打开预览',
      defaultOpenAction: PreviewCardOpenAction.Preview,
    });
  });
});
