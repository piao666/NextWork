const FILE_LINK_APPEARANCE = {
  web: { icon: null, color: '#294AFB', backgroundColor: 'rgba(41, 74, 251, 0.12)' },
  image: { icon: 'icon-icon_tupian', color: '#F06EAC', backgroundColor: 'rgba(240, 110, 172, 0.12)' },
  mermaid: { icon: 'icon-icon_mermaidtubiao', color: '#20AA98', backgroundColor: 'rgba(32, 170, 152, 0.12)' },
  markdown: { icon: 'icon-icon_Markdown', color: '#20AA98', backgroundColor: 'rgba(32, 170, 152, 0.12)' },
  text: { icon: 'icon-icon_wenben', color: '#20AA98', backgroundColor: 'rgba(32, 170, 152, 0.12)' },
  spreadsheet: { icon: 'icon-icon_biaoge', color: '#3FA46A', backgroundColor: 'rgba(63, 164, 106, 0.12)' },
  document: { icon: 'icon-icon_word', color: '#4E8FE0', backgroundColor: 'rgba(78, 143, 224, 0.12)' },
  presentation: { icon: 'icon-icon_PPT', color: '#4E8FE0', backgroundColor: 'rgba(78, 143, 224, 0.12)' },
  pdf: { icon: 'icon-icon_PDF', color: '#E05252', backgroundColor: 'rgba(224, 82, 82, 0.12)' },
  other: { icon: 'icon-icon_qitaofficegeshi', color: '#5B9BF5', backgroundColor: 'rgba(91, 155, 245, 0.12)' },
} as const;

type FileLinkAppearance = typeof FILE_LINK_APPEARANCE[keyof typeof FILE_LINK_APPEARANCE];

const FILE_LINK_EXTENSIONS: Record<string, FileLinkAppearance> = Object.assign(
  Object.create(null),
  {
    css: FILE_LINK_APPEARANCE.web,
    html: FILE_LINK_APPEARANCE.web,
    htm: FILE_LINK_APPEARANCE.web,
    jpg: FILE_LINK_APPEARANCE.image,
    jpeg: FILE_LINK_APPEARANCE.image,
    png: FILE_LINK_APPEARANCE.image,
    gif: FILE_LINK_APPEARANCE.image,
    webp: FILE_LINK_APPEARANCE.image,
    bmp: FILE_LINK_APPEARANCE.image,
    svg: FILE_LINK_APPEARANCE.image,
    mp4: FILE_LINK_APPEARANCE.image,
    mmd: FILE_LINK_APPEARANCE.mermaid,
    mermaid: FILE_LINK_APPEARANCE.mermaid,
    md: FILE_LINK_APPEARANCE.markdown,
    markdown: FILE_LINK_APPEARANCE.markdown,
    txt: FILE_LINK_APPEARANCE.text,
    xlsx: FILE_LINK_APPEARANCE.spreadsheet,
    xls: FILE_LINK_APPEARANCE.spreadsheet,
    csv: FILE_LINK_APPEARANCE.spreadsheet,
    docx: FILE_LINK_APPEARANCE.document,
    doc: FILE_LINK_APPEARANCE.document,
    pptx: FILE_LINK_APPEARANCE.presentation,
    ppt: FILE_LINK_APPEARANCE.presentation,
    pdf: FILE_LINK_APPEARANCE.pdf,
  },
);

export const getMarkdownFileLinkAppearance = (filePath: string): FileLinkAppearance => {
  const fileName = filePath.split(/[\\/]/).pop() ?? '';
  const extension = fileName.includes('.') ? fileName.split('.').pop()?.toLowerCase() ?? '' : '';
  return FILE_LINK_EXTENSIONS[extension] ?? FILE_LINK_APPEARANCE.other;
};
