import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

import { ArtifactTypeValue } from '../../types/artifact';
import { ArtifactFileIcons, getArtifactFileIcon, getLocalServiceLinkIcon } from './artifactIconPolicy';

const iconCases = [
  ['source.ts', ArtifactTypeValue.Code, ArtifactFileIcons.Code, 'icon-daima_da', 'icon-icon_daima'],
  ['movie.mp4', ArtifactTypeValue.Video, ArtifactFileIcons.Video, 'icon-shipin_da', 'icon-icon_shipin'],
  ['table.xlsx', ArtifactTypeValue.Document, ArtifactFileIcons.Spreadsheet, 'icon-biaoge_da', 'icon-icon_biaoge'],
  ['report.pdf', ArtifactTypeValue.Document, ArtifactFileIcons.Pdf, 'icon-PDF_da', 'icon-icon_PDF'],
  ['photo.png', ArtifactTypeValue.Image, ArtifactFileIcons.Image, 'icon-tupian_da', 'icon-icon_tupian'],
  ['report.docx', ArtifactTypeValue.Document, ArtifactFileIcons.Word, 'icon-word_da', 'icon-icon_word'],
  ['index.html', ArtifactTypeValue.Html, ArtifactFileIcons.Web, 'icon-wangye_da', 'icon-icon_wangye'],
  ['slides.pptx', ArtifactTypeValue.Document, ArtifactFileIcons.Presentation, 'icon-PPT_da', 'icon-icon_PPT'],
  ['chart.mmd', ArtifactTypeValue.Mermaid, ArtifactFileIcons.Mermaid, 'icon-mermaidtubiao_da', 'icon-icon_mermaidtubiao'],
  ['http://localhost:3000/index.html', ArtifactTypeValue.LocalService, ArtifactFileIcons.LocalService, 'icon-bendiwebfuwu_da', 'icon-icon_bendiwebfuwu'],
  ['notes.txt', ArtifactTypeValue.Text, ArtifactFileIcons.Text, 'icon-wenben_da', 'icon-icon_wenben'],
  ['notes.md', ArtifactTypeValue.Markdown, ArtifactFileIcons.Markdown, 'icon-Markdown_da', 'icon-icon_Markdown'],
  ['drawing.svg', ArtifactTypeValue.Svg, ArtifactFileIcons.Svg, 'icon-SVG_da', 'icon-icon_svg'],
  ['report.odt', ArtifactTypeValue.Document, ArtifactFileIcons.OtherOffice, 'icon-qitaofficegeshi_da', 'icon-icon_qitaofficegeshi'],
] as const;

describe('artifact icon pairs', () => {
  test.each(iconCases)('maps %s to the requested card and inline assets', (fileName, type, icon, cardIcon, inlineIcon) => {
    expect(getArtifactFileIcon(fileName, type)).toBe(icon);
    expect(icon.cardIcon).toBe(cardIcon);
    expect(icon.inlineIcon).toBe(inlineIcon);
    if (type !== ArtifactTypeValue.LocalService) {
      expect(getArtifactFileIcon(fileName)).toBe(icon);
    }
    for (const name of [cardIcon, inlineIcon]) {
      const svg = readFileSync(path.resolve(`public/iconfont/artifacts/${name}.svg`), 'utf8');
      expect(svg).toContain('viewBox="0 0 1024 1024"');
      expect(svg).toContain(`fill="${icon.color}"`);
      expect(svg).toContain('<path ');
      expect(svg.trim()).toMatch(/<\/svg>$/);
      expect(svg).not.toMatch(/<(?:script|style|image|use|foreignObject)\b|\bon\w+\s*=|href\s*=|url\(/i);
    }
  });

  test.each([
    ['C:\\exports\\REPORT.MARKDOWN', ArtifactFileIcons.Markdown],
    ['/exports/report.md/drawing.SVG', ArtifactFileIcons.Svg],
    ['chart.mermaid', ArtifactFileIcons.Mermaid],
    ['chart.drawio', ArtifactFileIcons.Mermaid],
    ['table.tsv', ArtifactFileIcons.Spreadsheet],
    ['table.xlsb', ArtifactFileIcons.Spreadsheet],
    ['table.ods', ArtifactFileIcons.Spreadsheet],
    ['slides.ppsx', ArtifactFileIcons.Presentation],
    ['slides.odp', ArtifactFileIcons.Presentation],
    ['report.docm', ArtifactFileIcons.Word],
    ['report.rtf', ArtifactFileIcons.OtherOffice],
    ['movie.webm', ArtifactFileIcons.Video],
    ['photo.avif', ArtifactFileIcons.Image],
    ['source.py', ArtifactFileIcons.Code],
    ['source.css', ArtifactFileIcons.Code],
    ['config.json', ArtifactFileIcons.Text],
  ])('resolves file variants without relying on a display label: %s', (filePath, icon) => {
    expect(getArtifactFileIcon(filePath)).toBe(icon);
  });

  test('keeps artifact type fallback and never treats a directory extension as the file extension', () => {
    expect(getArtifactFileIcon('/project.md/README')).toBeUndefined();
    expect(getArtifactFileIcon('README', ArtifactTypeValue.Code)).toBe(ArtifactFileIcons.Code);
    expect(getArtifactFileIcon('unknown', ArtifactTypeValue.Document)).toBe(ArtifactFileIcons.OtherOffice);
    expect(getArtifactFileIcon('unknown.zip')).toBeUndefined();
    expect(getArtifactFileIcon('constructor')).toBeUndefined();
    expect(getArtifactFileIcon('notes.md', ArtifactTypeValue.Document)).toBe(ArtifactFileIcons.Markdown);
    expect(getArtifactFileIcon('index.html', ArtifactTypeValue.LocalService)).toBe(ArtifactFileIcons.LocalService);
  });

  test.each(['http://localhost:3000', 'https://127.0.0.1:5175/index.html', 'http://127.0.0.2:8000', 'http://[::1]:8080', 'http://0.0.0.0:3000'])('recognizes local service links: %s', (href) => {
    expect(getLocalServiceLinkIcon(href)).toBe(ArtifactFileIcons.LocalService);
  });

  test.each(['https://example.com', 'https://localhost.example.com', 'https://localhost@example.com', 'file:///localhost/file.html', 'javascript:alert(1)', 'not a URL'])('does not mislabel unrelated links: %s', (href) => {
    expect(getLocalServiceLinkIcon(href)).toBeUndefined();
  });
});
