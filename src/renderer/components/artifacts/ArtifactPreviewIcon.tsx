import React from 'react';

import { type Artifact, ArtifactTypeValue } from '../../types/artifact';
import FileTypeIcon from '../icons/fileTypes/FileTypeIcon';

const EXTENSION_ICONS: Record<string, string> = {
  doc: 'icon-word_da', docx: 'icon-word_da', docm: 'icon-word_da',
  xls: 'icon-biaoge_da', xlsx: 'icon-biaoge_da', xlsm: 'icon-biaoge_da', csv: 'icon-biaoge_da', ods: 'icon-biaoge_da',
  ppt: 'icon-PPT_da', pptx: 'icon-PPT_da', pptm: 'icon-PPT_da', odp: 'icon-PPT_da',
  pdf: 'icon-PDF_da',
  md: 'icon-icon_Markdown', markdown: 'icon-icon_Markdown',
  svg: 'icon-icon_svg',
  html: 'icon-wangye_da', htm: 'icon-wangye_da',
  mmd: 'icon-mermaidtubiao_da', mermaid: 'icon-mermaidtubiao_da',
  drawio: 'icon-icon_mermaidtubiao',
  odt: 'icon-qitaofficegeshi_da', rtf: 'icon-qitaofficegeshi_da',
};

const TYPE_ICONS: Partial<Record<Artifact['type'], string>> = {
  [ArtifactTypeValue.Html]: 'icon-wangye_da',
  [ArtifactTypeValue.Code]: 'icon-daima_da',
  [ArtifactTypeValue.Video]: 'icon-icon_shipin',
  [ArtifactTypeValue.Image]: 'icon-tupian_da',
  [ArtifactTypeValue.Svg]: 'icon-icon_svg',
  [ArtifactTypeValue.Mermaid]: 'icon-mermaidtubiao_da',
  [ArtifactTypeValue.Markdown]: 'icon-icon_Markdown',
  [ArtifactTypeValue.Text]: 'icon-wenben_da',
  [ArtifactTypeValue.Document]: 'icon-qitaofficegeshi_da',
  [ArtifactTypeValue.LocalService]: 'icon-bendiwebfuwu_da',
};

const ArtifactPreviewIcon: React.FC<{
  artifact: Artifact;
  fileName: string;
  className?: string;
}> = ({ artifact, fileName, className }) => {
  const extension = fileName.split('.').pop()?.toLowerCase() ?? '';
  const iconName = artifact.type === ArtifactTypeValue.LocalService
    ? TYPE_ICONS[artifact.type]
    : EXTENSION_ICONS[extension] ?? TYPE_ICONS[artifact.type];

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
