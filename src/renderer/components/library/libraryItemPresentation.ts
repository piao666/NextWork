import { HtmlShareAccessMode, HtmlShareStatus } from '../../../shared/htmlShare/constants';
import {
  LibraryItemKind,
} from '../../../shared/library/constants';
import type { LibraryItem } from '../../../shared/library/types';
import { i18nService } from '../../services/i18n';

export const formatLibraryTime = (value: number): string => new Intl.DateTimeFormat(
  i18nService.getLanguage() === 'zh' ? 'zh-CN' : 'en-US',
  { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' },
).format(new Date(value));

export const formatLibrarySize = (value?: number): string => {
  if (value === undefined) return i18nService.t('libraryUnknownSize');
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
};

export const getLibrarySourceLabel = (item: LibraryItem): string => {
  if (item.itemKind === LibraryItemKind.LocalArtifact) {
    return i18nService.t('libraryLocalArtifact');
  }
  if (item.itemKind === LibraryItemKind.SharedFile) {
    return i18nService.t('librarySharedFile');
  }
  return i18nService.t('libraryDeployedSite');
};

export const isLibraryWebsiteItem = (
  item: Pick<LibraryItem, 'itemKind'>,
): boolean => item.itemKind === LibraryItemKind.DeployedSite;

export const getLibraryItemStatus = (item: LibraryItem): string => {
  if (item.itemKind === LibraryItemKind.LocalArtifact) {
    return i18nService.t(`libraryAvailability_${item.availability}`);
  }
  if (item.itemKind === LibraryItemKind.SharedFile) {
    if (item.status === HtmlShareStatus.Live) return i18nService.t('htmlShareStatusLive');
    if (item.status === HtmlShareStatus.Disabled) {
      return i18nService.t('htmlShareStatusDisabled');
    }
    return i18nService.t('htmlShareStatusFailed');
  }
  return i18nService.t(`sitesStatus_${item.siteStatus}`);
};

export const getLibraryAccessModeLabel = (item: LibraryItem): string | undefined => {
  if (item.itemKind === LibraryItemKind.LocalArtifact) return undefined;
  return item.accessMode === HtmlShareAccessMode.Public
    ? i18nService.t('htmlShareAccessModePublic')
    : i18nService.t('htmlShareAccessModeCode');
};

// Cloud entries created by older flows stored the whole source path as the title.
// Only the file name is meaningful in the library UI, so strip any directory prefix.
export const getLibraryFileNameWithoutPath = (value: string): string => {
  const trimmed = value.trim();
  // 返回 trim 后的值而不是原值：纯空白的 title（例如云端条目只存了空格）
  // 若原样返回就是真值，会让 getLibraryDisplayFileName 的 `title || entryFile`
  // 兜底永远不触发，文件名位置显示一片空白。
  if (!trimmed) return trimmed;
  return trimmed.split(/[\\/]/).pop()?.trim() || trimmed;
};

/**
 * 「我的文件」里展示的文件名。
 *
 * 云端条目的 `entryFile` 是分享归档内部的入口名，不是给用户看的名字：
 * 文档类产物（docx/pptx/xlsx）与渲染过快照的 Markdown 分享时，会被转成
 * 自包含 HTML 再打包，归档入口固定叫 `index.html`（见 artifactFileSharePackager
 * 里两处「文档快照」分支）；只有纯文本类产物（json/yaml/log 等）的 entryFile
 * 才恰好等于自己的文件名。
 *
 * 因此 `entryFile` 一旦参与展示，用户分享的每一个 docx/ppt/excel 在云端列表、
 * 卡片、预览标题里都会变成 `index.html`（连带文件类型图标也错成网页），而真正
 * 的原文件名一直好好地存在 `title` 里。展示名一律以 title 的末段文件名为准，
 * `entryFile` 只在 title 取不出文件名时兜底。
 */
export const getLibraryDisplayFileName = (item: LibraryItem): string => {
  const title = getLibraryFileNameWithoutPath(item.title);
  if (item.itemKind !== LibraryItemKind.SharedFile || !item.entryFile) return title;
  return title || getLibraryFileNameWithoutPath(item.entryFile);
};
