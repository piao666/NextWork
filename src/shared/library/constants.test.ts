import { describe, expect, test } from 'vitest';

import {
  getLibraryArtifactTypeForExtension,
  getLibraryCategoryForExtension,
  LibraryArtifactType,
  LibraryCategory,
} from './constants';

describe('library type policy', () => {
  test.each([
    ['.html', LibraryCategory.Web],
    ['.pptx', LibraryCategory.Slides],
    ['.ppt', LibraryCategory.Slides],
    ['.xlsx', LibraryCategory.Spreadsheet],
    ['.xlsm', LibraryCategory.Spreadsheet],
    ['.pdf', LibraryCategory.Document],
    ['.doc', LibraryCategory.Document],
    ['.svg', LibraryCategory.Image],
    ['.mp4', LibraryCategory.Media],
    ['.mp3', LibraryCategory.Media],
    ['.wav', LibraryCategory.Media],
    ['.tsx', LibraryCategory.Other],
    ['.json', LibraryCategory.Other],
  ])('maps %s to its library category', (extension, category) => {
    expect(getLibraryCategoryForExtension(extension)).toBe(category);
  });

  // 入库判据与对话产物检测器共用 shared/artifacts/extensionTypes：
  // 检测器认得的扩展名必须全部可入库，否则对话里有产物卡片、
  // 本地产物里却没有（.json/.yml/.yaml 曾整批漏掉）。
  test.each([
    ['.svg', LibraryArtifactType.Svg],
    ['.json', LibraryArtifactType.Text],
    ['.yml', LibraryArtifactType.Text],
    ['.yaml', LibraryArtifactType.Text],
    ['.tsx', LibraryArtifactType.Code],
    ['.doc', LibraryArtifactType.Document],
    ['.ppt', LibraryArtifactType.Document],
    ['.mp3', LibraryArtifactType.Audio],
    ['.wav', LibraryArtifactType.Audio],
    ['.m4a', LibraryArtifactType.Audio],
    ['.flac', LibraryArtifactType.Audio],
  ])('accepts %s as an indexable artifact extension', (extension, artifactType) => {
    expect(getLibraryArtifactTypeForExtension(extension)).toBe(artifactType);
  });

  test('keeps unparsable files out of the library index', () => {
    expect(getLibraryArtifactTypeForExtension('.zip')).toBeNull();
    expect(getLibraryArtifactTypeForExtension('')).toBeNull();
  });

  test.each(['.xls', '.xlsx', '.xlsm', '.csv', '.tsv', '.CSV'])(
    'maps spreadsheet extension %s to the shareable document artifact type',
    extension => {
      expect(getLibraryArtifactTypeForExtension(extension)).toBe(LibraryArtifactType.Document);
    },
  );
});
