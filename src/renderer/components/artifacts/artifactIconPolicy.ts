import { getArtifactTypeByExtension } from '../../../shared/artifacts/extensionTypes';
import { type ArtifactType, ArtifactTypeValue } from '../../types/artifact';

const createIcon = (name: string, inlineName: string, color: string, rgb: string) => ({
  cardIcon: `icon-${name}_da`,
  inlineIcon: `icon-icon_${inlineName}`,
  color,
  backgroundColor: `rgba(${rgb}, 0.12)`,
});

export const ArtifactFileIcons = {
  Code: createIcon('daima', 'daima', '#294AFB', '41, 74, 251'),
  Video: createIcon('shipin', 'shipin', '#F06EAC', '240, 110, 172'),
  Spreadsheet: createIcon('biaoge', 'biaoge', '#3FA46A', '63, 164, 106'),
  Pdf: createIcon('PDF', 'PDF', '#E05252', '224, 82, 82'),
  Image: createIcon('tupian', 'tupian', '#F06EAC', '240, 110, 172'),
  Word: createIcon('word', 'word', '#4E8FE0', '78, 143, 224'),
  Web: createIcon('wangye', 'wangye', '#294AFB', '41, 74, 251'),
  Presentation: createIcon('PPT', 'PPT', '#E8703A', '232, 112, 58'),
  Mermaid: createIcon('mermaidtubiao', 'mermaidtubiao', '#20AA98', '32, 170, 152'),
  LocalService: createIcon('bendiwebfuwu', 'bendiwebfuwu', '#294AFB', '41, 74, 251'),
  Text: createIcon('wenben', 'wenben', '#20AA98', '32, 170, 152'),
  Markdown: createIcon('Markdown', 'Markdown', '#20AA98', '32, 170, 152'),
  Svg: createIcon('SVG', 'svg', '#F06EAC', '240, 110, 172'),
  OtherOffice: createIcon('qitaofficegeshi', 'qitaofficegeshi', '#5B9BF5', '91, 155, 245'),
} as const;

export type ArtifactFileIcon = typeof ArtifactFileIcons[keyof typeof ArtifactFileIcons];

const TYPE_ICONS: Record<ArtifactType, ArtifactFileIcon> = {
  [ArtifactTypeValue.Html]: ArtifactFileIcons.Web,
  [ArtifactTypeValue.Svg]: ArtifactFileIcons.Svg,
  [ArtifactTypeValue.Image]: ArtifactFileIcons.Image,
  [ArtifactTypeValue.Video]: ArtifactFileIcons.Video,
  // 音频暂无专用图标资源（iconfont 里只有 shipin），先复用视频图标。
  [ArtifactTypeValue.Audio]: ArtifactFileIcons.Video,
  [ArtifactTypeValue.Mermaid]: ArtifactFileIcons.Mermaid,
  [ArtifactTypeValue.Code]: ArtifactFileIcons.Code,
  [ArtifactTypeValue.Markdown]: ArtifactFileIcons.Markdown,
  [ArtifactTypeValue.Text]: ArtifactFileIcons.Text,
  [ArtifactTypeValue.Document]: ArtifactFileIcons.OtherOffice,
  [ArtifactTypeValue.LocalService]: ArtifactFileIcons.LocalService,
};

const EXTENSION_ICONS = new Map<string, ArtifactFileIcon>();
const registerExtensions = (extensions: string[], icon: ArtifactFileIcon): void => {
  extensions.forEach(extension => EXTENSION_ICONS.set(extension, icon));
};

registerExtensions(['doc', 'docx', 'docm', 'dot', 'dotx', 'dotm'], ArtifactFileIcons.Word);
registerExtensions(['xls', 'xlsx', 'xlsm', 'xlsb', 'xlt', 'xltx', 'xltm', 'csv', 'tsv', 'ods'], ArtifactFileIcons.Spreadsheet);
registerExtensions(['ppt', 'pptx', 'pptm', 'pps', 'ppsx', 'ppsm', 'pot', 'potx', 'potm', 'odp'], ArtifactFileIcons.Presentation);
registerExtensions(['pdf'], ArtifactFileIcons.Pdf);
registerExtensions(['md', 'markdown', 'mdown'], ArtifactFileIcons.Markdown);
registerExtensions(['drawio'], ArtifactFileIcons.Mermaid);
registerExtensions(['odt', 'rtf', 'wps', 'pages', 'numbers', 'key'], ArtifactFileIcons.OtherOffice);
registerExtensions(['tif', 'tiff', 'ico', 'heic', 'heif'], ArtifactFileIcons.Image);
registerExtensions(['m4v', 'avi', 'mkv', 'wmv', 'flv', 'mpeg', 'mpg'], ArtifactFileIcons.Video);
registerExtensions(['js', 'ts', 'mjs', 'cjs', 'py', 'pyw', 'java', 'c', 'h', 'cpp', 'hpp', 'cc', 'cs', 'go', 'rs', 'rb', 'php', 'swift', 'kt', 'kts', 'sh', 'bash', 'zsh', 'ps1', 'bat', 'cmd', 'sql', 'vue', 'svelte', 'scss', 'sass', 'less', 'r', 'lua'], ArtifactFileIcons.Code);

export const getArtifactFileIcon = (filePath: string, type?: ArtifactType): ArtifactFileIcon | undefined => {
  if (type === ArtifactTypeValue.LocalService) return ArtifactFileIcons.LocalService;
  const fileName = filePath.split(/[\\/]/).pop() ?? '';
  const dotIndex = fileName.lastIndexOf('.');
  const extension = dotIndex >= 0 ? fileName.slice(dotIndex + 1).toLowerCase() : '';
  const extensionIcon = EXTENSION_ICONS.get(extension);
  if (extensionIcon) return extensionIcon;
  const extensionType = getArtifactTypeByExtension(`.${extension}`);
  if (extensionType) return TYPE_ICONS[extensionType];
  return type ? TYPE_ICONS[type] : undefined;
};

export const getLocalServiceLinkIcon = (href: string): ArtifactFileIcon | undefined => {
  try {
    const url = new URL(href);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    if (url.hostname === 'localhost' || url.hostname === '0.0.0.0' || url.hostname === '[::1]'
      || /^127(?:\.\d{1,3}){3}$/.test(url.hostname)) {
      return ArtifactFileIcons.LocalService;
    }
  } catch {
    return undefined;
  }
  return undefined;
};
