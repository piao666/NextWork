import { describe, expect, test } from 'vitest';

import { HtmlShareAccessMode, HtmlShareSourceType, HtmlShareStatus } from '../../../shared/htmlShare/constants';
import { LibraryItemKind } from '../../../shared/library/constants';
import type { SharedFileItem } from '../../../shared/library/types';
import {
  getLibraryDisplayFileName,
  isLibraryWebsiteItem,
} from './libraryItemPresentation';

const makeSharedFile = (overrides: Partial<SharedFileItem> = {}): SharedFileItem => ({
  itemKind: LibraryItemKind.SharedFile,
  itemId: 'shared-file-1',
  title: 'report.pdf',
  category: 'document',
  sortTime: 1,
  createdAt: 1,
  isFavorite: false,
  shareId: 'share-1',
  url: 'https://example.com/share',
  sourceType: HtmlShareSourceType.DocumentFile,
  accessMode: HtmlShareAccessMode.Public,
  status: HtmlShareStatus.Live,
  ...overrides,
});

describe('library item presentation', () => {
  test('reserves the website icon for deployed sites', () => {
    expect(isLibraryWebsiteItem({ itemKind: LibraryItemKind.DeployedSite })).toBe(true);
    expect(isLibraryWebsiteItem({ itemKind: LibraryItemKind.LocalArtifact })).toBe(false);
    expect(isLibraryWebsiteItem({ itemKind: LibraryItemKind.SharedFile })).toBe(false);
  });

  test('prefers the original Unicode title over a legacy sanitized archive entry', () => {
    const item = makeSharedFile({
      title: '员工信息表.xlsx',
      entryFile: '_____.xlsx',
    });

    expect(getLibraryDisplayFileName(item)).toBe('员工信息表.xlsx');
  });

  test('keeps the original file name when the document was shared as an HTML snapshot', () => {
    // docx/pptx/xlsx 分享会被打包成入口为 index.html 的 HTML 快照，
    // 展示名必须仍然是原文件名，否则云端列表里所有文档都叫 index.html。
    const item = makeSharedFile({
      title: 'AI_Adoption_Enterprise_Report.docx',
      entryFile: 'index.html',
    });

    expect(getLibraryDisplayFileName(item)).toBe('AI_Adoption_Enterprise_Report.docx');
  });

  test('strips the directory prefix left behind by older share flows', () => {
    const item = makeSharedFile({
      title: 'C:\\Users\\demo\\NextWork\\project\\report.docx',
      entryFile: 'index.html',
    });

    expect(getLibraryDisplayFileName(item)).toBe('report.docx');
  });

  test('displays a Unicode archive entry from new clients unchanged', () => {
    const item = makeSharedFile({
      title: '员工信息表.xlsx',
      entryFile: '员工信息表.xlsx',
    });

    expect(getLibraryDisplayFileName(item)).toBe('员工信息表.xlsx');
  });

  test('falls back to the archive entry when the title carries no file name', () => {
    const item = makeSharedFile({ title: '   ', entryFile: 'users.json' });

    expect(getLibraryDisplayFileName(item)).toBe('users.json');
  });
});
