import { ArtifactFileIcons, getArtifactFileIcon } from './artifacts/artifactIconPolicy';

export const getMarkdownFileLinkAppearance = (filePath: string) => {
  const { inlineIcon, color, backgroundColor } = getArtifactFileIcon(filePath) ?? ArtifactFileIcons.OtherOffice;
  return { icon: inlineIcon, color, backgroundColor };
};
