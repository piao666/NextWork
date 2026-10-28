import React from 'react';

import FileTypeIcon from '../icons/fileTypes/FileTypeIcon';
import { getArtifactFileIcon } from './artifactIconPolicy';

interface GeneratedFileTypeIconProps {
  fileName: string;
  className?: string;
}

const GeneratedFileTypeIcon: React.FC<GeneratedFileTypeIconProps> = ({ fileName, className }) => {
  const iconName = getArtifactFileIcon(fileName)?.cardIcon;
  if (!iconName) return <FileTypeIcon fileName={fileName} className={className} />;

  return (
    <img
      src={`${import.meta.env.BASE_URL}iconfont/artifacts/${iconName}.svg`}
      className={className}
      alt=""
      aria-hidden="true"
      draggable={false}
    />
  );
};

export default GeneratedFileTypeIcon;
