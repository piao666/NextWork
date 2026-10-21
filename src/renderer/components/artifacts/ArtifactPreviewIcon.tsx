import React from 'react';

import type { Artifact } from '../../types/artifact';
import FileTypeIcon from '../icons/fileTypes/FileTypeIcon';
import { getArtifactFileIcon } from './artifactIconPolicy';

const ArtifactPreviewIcon: React.FC<{
  artifact: Artifact;
  fileName: string;
  className?: string;
}> = ({ artifact, fileName, className }) => {
  const iconName = getArtifactFileIcon(fileName, artifact.type)?.cardIcon;

  if (!iconName) return <FileTypeIcon fileName={fileName} className={className} />;

  return (
    <img
      src={`${import.meta.env.BASE_URL}iconfont/artifacts/${iconName}.svg`}
      className={`shrink-0 object-contain ${className ?? 'h-6 w-6'}`}
      alt=""
      aria-hidden="true"
      draggable={false}
    />
  );
};

export default ArtifactPreviewIcon;
