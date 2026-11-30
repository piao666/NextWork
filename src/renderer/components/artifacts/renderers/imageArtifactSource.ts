import type { LocalFileThumbnailFit } from '../../../../shared/artifactPreview/localFileThumbnail';
import type { Artifact } from '../../../types/artifact';
import { buildLocalFileSrc } from './videoSources';

export const getImageArtifactSrc = (artifact: Artifact): string => (
  artifact.filePath
    ? buildLocalFileSrc(artifact.filePath, artifact.contentVersion ?? artifact.createdAt)
    : artifact.content
);

export const getImageArtifactDisplaySrc = (
  artifact: Artifact,
  _displayEdge: number,
  _fit?: LocalFileThumbnailFit,
): string => getImageArtifactSrc(artifact);
