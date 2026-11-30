import {
  HtmlShareSourceType,
  type HtmlShareSourceType as HtmlShareSourceTypeValue,
} from '../../../shared/htmlShare/constants';
import {
  type ArtifactFileSharePackageResult,
  type ArtifactFileShareSourceType,
} from './artifactFileSharePackager';

export type ArtifactFilePublicationSourceType =
  | ArtifactFileShareSourceType
  | typeof HtmlShareSourceType.HtmlFile;

function supportsHtmlSnapshotPublication(sourceType: ArtifactFileShareSourceType): boolean {
  return sourceType === HtmlShareSourceType.DocumentFile
    || sourceType === HtmlShareSourceType.MarkdownFile;
}

/**
 * Keep the artifact's original source type for packaging and identity, but
 * publish renderer-generated HTML snapshots as html_file. The public share
 * endpoint dispatches on sourceType, so document_file would otherwise serve
 * index.html through the document download/preview path.
 */
export function getArtifactFilePublicationSourceType(
  sourceType: ArtifactFileShareSourceType,
  packaged: Pick<ArtifactFileSharePackageResult, 'entryFile' | 'contentType'>,
): ArtifactFilePublicationSourceType {
  if (
    supportsHtmlSnapshotPublication(sourceType)
    && packaged.entryFile.toLowerCase() === 'index.html'
    && packaged.contentType.toLowerCase().startsWith('text/html')
  ) {
    return HtmlShareSourceType.HtmlFile;
  }
  return sourceType;
}

/**
 * HTML snapshots use the original artifact clientSourceKey, but are stored as
 * html_file shares. Prefer that record and retain the original type as a
 * compatibility fallback for shares created before snapshot publication was
 * fixed.
 */
export function getArtifactFileLookupSourceTypes(
  sourceType: ArtifactFileShareSourceType,
): HtmlShareSourceTypeValue[] {
  return supportsHtmlSnapshotPublication(sourceType)
    ? [HtmlShareSourceType.HtmlFile, sourceType]
    : [sourceType];
}
