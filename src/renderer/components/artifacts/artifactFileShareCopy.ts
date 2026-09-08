import {
  HtmlShareAccessMode,
  type HtmlShareAccessMode as HtmlShareAccessModeValue,
  type HtmlShareConfigurableStatus,
} from '@shared/htmlShare/constants';

export const ArtifactFileShareCopyUnavailableReason = {
  MissingUrl: 'missing_url',
  MissingShareCode: 'missing_share_code',
} as const;

export type ArtifactFileShareCopyUnavailableReason =
  (typeof ArtifactFileShareCopyUnavailableReason)[keyof typeof ArtifactFileShareCopyUnavailableReason];

export interface ArtifactFileShareCopyLabels {
  link: string;
  shareCode: string;
}

export interface ArtifactFileShareCopyInput {
  accessMode: HtmlShareAccessModeValue;
  labels: ArtifactFileShareCopyLabels;
  shareCode?: string | null;
  status?: HtmlShareConfigurableStatus;
  url?: string | null;
  /**
   * Content version (e.g. contentUpdatedAt). When present, it is appended to
   * the copied URL as `?v=` so a freshly copied link never hits the browser's
   * cached copy of an earlier version of the same share URL.
   */
  contentVersion?: number | string | null;
}

export type ArtifactFileShareCopyResult =
  | {
      copyable: true;
      text: string;
    }
  | {
      copyable: false;
      reason: ArtifactFileShareCopyUnavailableReason;
      text: null;
    };

export function buildArtifactFileShareCopyText({
  accessMode,
  contentVersion,
  labels,
  shareCode,
  url,
}: ArtifactFileShareCopyInput): ArtifactFileShareCopyResult {
  const normalizedUrl = url?.trim();
  if (!normalizedUrl) {
    return {
      copyable: false,
      reason: ArtifactFileShareCopyUnavailableReason.MissingUrl,
      text: null,
    };
  }

  const versionedUrl =
    contentVersion === undefined || contentVersion === null || contentVersion === ''
      ? normalizedUrl
      : `${normalizedUrl}${normalizedUrl.includes('?') ? '&' : '?'}v=${String(contentVersion)}`;

  if (accessMode === HtmlShareAccessMode.Public) {
    return {
      copyable: true,
      text: versionedUrl,
    };
  }

  const normalizedShareCode = shareCode?.trim();
  if (!normalizedShareCode) {
    return {
      copyable: false,
      reason: ArtifactFileShareCopyUnavailableReason.MissingShareCode,
      text: null,
    };
  }

  return {
    copyable: true,
    text: `${labels.link}: ${versionedUrl}\n${labels.shareCode}: ${normalizedShareCode}`,
  };
}
