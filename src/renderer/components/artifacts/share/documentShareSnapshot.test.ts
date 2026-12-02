import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { snapshotDocumentShareContent } from './documentShareSnapshot';

function dataUrlFromArrayBuffer(buffer: ArrayBuffer, mime: string): string {
  const bytes = Buffer.from(new Uint8Array(buffer));
  return `data:${mime};base64,${bytes.toString('base64')}`;
}

// A 1x1 red-transparent PNG as base64; bytes identical across fixtures.
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function buildCsvWithCells(...rows: string[][]): Promise<string> {
  const lines = rows.map(r => r.map(c => `"${c.replace(/"/g, '""')}"`).join(',')).join('\n');
  return `data:text/csv;base64,${Buffer.from(lines, 'utf8').toString('base64')}`;
}

function decodeSnapshot(snapshot: string): string {
  expect(snapshot.startsWith('data:text/html;base64,')).toBe(true);
  return Buffer.from(snapshot.split(',')[1], 'base64').toString('utf8');
}

// Build a minimal xlsx workbook buffer via the `xlsx` library itself.
async function buildMinimalXlsx(): Promise<string> {
  const XLSX = await import('xlsx');
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([
    ['Name', 'Score'],
    ['Alice', 95],
    ['Bob', 88],
  ]);
  XLSX.utils.book_append_sheet(wb, ws, 'Scores');
  const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  return dataUrlFromArrayBuffer(out, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
}

// Build an xlsx that embeds one PNG via a drawing part (as Excel writes it).
async function buildXlsxWithEmbeddedImage(): Promise<string> {
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
      '<Default Extension="xml" ContentType="application/xml"/>',
      '<Default Extension="png" ContentType="image/png"/>',
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>',
      '<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>',
      '</Types>',
    ].join(''),
  );
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>',
  );
  zip.file(
    'xl/workbook.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets>' +
      '</workbook>',
  );
  zip.file(
    'xl/_rels/workbook.xml.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
      '</Relationships>',
  );
  zip.file(
    'xl/worksheets/sheet1.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<dimension ref="A1"/>' +
      '<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>pic</t></is></c></row></sheetData>' +
      '<drawing r:id="rId1"/>' +
      '</worksheet>',
  );
  zip.file(
    'xl/worksheets/_rels/sheet1.xml.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/>' +
      '</Relationships>',
  );
  zip.file(
    'xl/drawings/drawing1.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<xdr:twoCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>' +
      '<xdr:to><xdr:col>1</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>' +
      '<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="1" name="pic1"/><xdr:cNvPicPr/>' +
      '</xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>' +
      '<xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="100000" cy="100000"/></a:xfrm>' +
      '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:twoCellAnchor>' +
      '</xdr:wsDr>',
  );
  zip.file(
    'xl/drawings/_rels/drawing1.xml.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/>' +
      '</Relationships>',
  );
  zip.file('xl/media/image1.png', Buffer.from(PNG_BASE64, 'base64'));
  const out = await zip.generateAsync({ type: 'nodebuffer' });
  return dataUrlFromArrayBuffer(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
}

describe('documentShareSnapshot', () => {
  test('converts an xlsx document to a self-contained HTML snapshot', async () => {
    const content = await buildMinimalXlsx();
    const result = await snapshotDocumentShareContent({
      fileName: 'scores.xlsx',
      content,
    });

    expect(content).not.toBe(result.content);
    expect(result.content.startsWith('data:text/html;base64,')).toBe(true);
    expect(result.warnings).toEqual([]);

    const decoded = Buffer.from(result.content.split(',')[1], 'base64').toString('utf8');
    expect(decoded).toContain('<!DOCTYPE html>');
    expect(decoded).toContain('Scores');
    expect(decoded).toContain('Alice');
    expect(decoded).toContain('95');
  });

  test('converts a markdown file to a self-contained styled HTML snapshot', async () => {
    const markdown = `# 标题\n\n这是一个**加粗**和 *斜体* 以及\`code\` 的段落。\n\n> 引用\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n`;
    const result = await snapshotDocumentShareContent({
      fileName: 'notes.md',
      content: markdown,
    });

    expect(result.content.startsWith('data:text/html;base64,')).toBe(true);
    expect(result.warnings).toEqual([]);

    const decoded = Buffer.from(result.content.split(',')[1], 'base64').toString('utf8');
    expect(decoded).toContain('<!DOCTYPE html>');
    expect(decoded).toContain('md-snapshot');
    expect(decoded).toContain('<h1>标题</h1>');
    expect(decoded).toContain('<strong>加粗</strong>');
    expect(decoded).toContain('<em>斜体</em>');
    expect(decoded).toContain('<blockquote>');
    expect(decoded).toContain('<table>');
    expect(decoded).toContain('.md-snapshot {');
  });

  test('preserves inline raw HTML styling in a markdown snapshot', async () => {
    const markdown =
      '北京天气\n\n<div style="background:linear-gradient(90deg,#1e3a8a,#3b82f6);color:#ffffff">📅</div>\n';
    const result = await snapshotDocumentShareContent({
      fileName: 'weather.md',
      content: markdown,
    });
    const decoded = Buffer.from(result.content.split(',')[1], 'base64').toString('utf8');

    // The raw <div> is rendered as real HTML, not escaped as text.
    expect(decoded).not.toContain('&lt;div');
    expect(decoded).toContain('<div style="background:linear-gradient');
  });

  test('converts tab-separated grids into tables and keeps styling spans', async () => {
    const markdown =
      '项目\t数值\n天气\t<span style="color:#FF8C00;font-weight:bold;">☀️ 晴</span>\n气温\t<span style="color:#FF4500;font-weight:bold;">28°C</span>\n<span style="color:#808080;">数据来源：wttr.in</span>\n';
    const result = await snapshotDocumentShareContent({
      fileName: 'weather2.md',
      content: markdown,
    });
    const decoded = Buffer.from(result.content.split(',')[1], 'base64').toString('utf8');

    expect(decoded).toContain('<table>');
    expect(decoded).toContain('<th>项目</th>');
    expect(decoded).toContain('<td>气温</td>');
    // Inline styles inside cells survive.
    expect(decoded).toContain('<span style="color:#FF8C00;font-weight:bold">☀️ 晴</span>');
    // A line right after the table is not absorbed as an extra row.
    expect(decoded).toContain('</table>\n<p><span style="color:#808080">数据来源');
  });

  test('leaves tab-separated content inside fenced code untouched', async () => {
    const markdown = '```txt\na\tb\nc\td\n```\n';
    const result = await snapshotDocumentShareContent({
      fileName: 'code.md',
      content: markdown,
    });
    const decoded = Buffer.from(result.content.split(',')[1], 'base64').toString('utf8');

    expect(decoded).toContain('<pre>');
    expect(decoded).not.toContain('<table>');
  });

  test('applies a markdown <style> body design as page overrides and keeps line breaks', async () => {
    const markdown =
      '☀️ 北京今日天气\n\n<style>body { background-color: #e8f4fd; color: #1a3a5c; font-family: "Microsoft YaHei", sans-serif; }</style>\n日期：2026年9月1日 周二\n天气：☀️ 晴\n气温：28°C（体感 27°C）\n降雨：0.0mm\n';
    const result = await snapshotDocumentShareContent({
      fileName: 'bj.md',
      content: markdown,
    });
    const decoded = Buffer.from(result.content.split(',')[1], 'base64').toString('utf8');

    // Raw <style> is extracted, not emitted into the body.
    expect(decoded).not.toContain('<style>body');
    // Its declared background/color become page-level CSS overrides.
    expect(decoded).toContain('background: #e8f4fd !important');
    expect(decoded).toContain('.md-snapshot { color: #1a3a5c; }');
    // Plain text lines stay as separate lines (pre-line) instead of merging
    // into one flowing paragraph.
    expect(decoded).toContain('日期：2026年9月1日 周二\n天气：☀️ 晴');
    expect(decoded).toContain('white-space: pre-line');
  });

  test('keeps a styled wrapper div intact with the tab table rendered inside it', async () => {
    const markdown =
      '<div style="background: linear-gradient(135deg, #4facfe, #00f2fe); color: #ffffff; border-radius: 12px; padding: 20px 24px;">\n☀️ 北京今日天气\n日期：2026年9月1日 星期二\n\n项目\t详情\n🌡️ 气温\t27°C（最高 30°C / 最低 20°C）\n💧 湿度\t44%\n🌬️ 风力\t南风 9 km/h\n\n</div>\n';
    const result = await snapshotDocumentShareContent({
      fileName: 'bj.md',
      content: markdown,
    });
    const decoded = Buffer.from(result.content.split(',')[1], 'base64').toString('utf8');

    // The styled wrapper exists, contains the tab-derived table, and the table
    // closes before the wrapper div does (attributes are parse5-normalized).
    expect(decoded).toContain('<div style="background:linear-gradient(135deg, #4facfe, #00f2fe)');
    expect(decoded).toContain('<td>🌡️ 气温</td>');
    expect(decoded.indexOf('<div style="background:linear-gradient(135deg, #4facfe, #00f2fe)')).toBeLessThan(
      decoded.indexOf('<table>'),
    );
    expect(decoded.indexOf('</table>')).toBeLessThan(decoded.indexOf('</div>'));
    // rehype-raw whitespace artifact: no tens-of-newlines blowup before a GFM
    // table that sits between a user's <div> open and closing tags.
    expect(decoded).not.toMatch(/\n{4,}/g);
  });

  test('keeps a trailing note outside a closed wrapper div', async () => {
    const markdown =
      '☀️ 北京今日天气\n\n<div style="background-color:#e8f4fd; color:#1a3a5c; line-height:1.8; padding:16px; border-radius:8px;">\n日期：2026年9月1日（周二）\n天气：晴间轻雾 🌤️\n气温：20°C ~ 30°C（当前 27°C，体感 27°C）\n湿度：44%\n风力：南风 9 km/h\n降水：无\n日出 / 日落：05:42 / 18:46\n</div>\n💡 样式说明：本文件使用 HTML 内联样式实现视觉效果 —— 背景色 #e8f4fd（background-color）、字体颜色 #1a3a5c（color，深蓝）、行高 1.8（line-height）。\n';
    const result = await snapshotDocumentShareContent({
      fileName: 'bj.md',
      content: markdown,
    });
    const decoded = Buffer.from(result.content.split(',')[1], 'base64').toString('utf8');

    // The wrapper div is a real element (attributes normalize via parse5).
    expect(decoded).toContain('<div style="background-color:#e8f4fd;color:#1a3a5c;line-height:1.8');
    // No blank line between the div open and the data lines: the whole box is
    // one raw-HTML block, so lines stay bare text (pre-line keeps each on its
    // own line instead of wrapping them into a single flowing paragraph).
    expect(decoded).toContain('日期：2026年9月1日（周二）\n天气：晴间轻雾 🌤️');
    expect(decoded).toContain('降水：无');
    expect(decoded).not.toContain('<p>气温：20°C ~ 30°C</p>');
    // The closing </div> line directly followed by the note: the note must end
    // up OUTSIDE the box (a blank line is inserted before it), not swallowed
    // into the same raw-HTML block.
    const noteAt = decoded.indexOf('💡 样式说明');
    expect(noteAt).toBeGreaterThan(decoded.indexOf('</div>'));
    // The note is its own paragraph, not a bare text node inside the box.
    expect(decoded.slice(noteAt, noteAt + 60)).toContain('💡 样式说明');
  });

  test('converts a plain-text file into a self-contained HTML snapshot', async () => {
    const result = await snapshotDocumentShareContent({
      fileName: 'log.txt',
      content: 'line one\nline two',
    });

    expect(result.content.startsWith('data:text/html;base64,')).toBe(true);
    expect(result.warnings).toEqual([]);

    const decoded = Buffer.from(result.content.split(',')[1], 'base64').toString('utf8');
    expect(decoded).toContain('<!DOCTYPE html>');
    expect(decoded).toContain('log');
    expect(decoded).toContain('line one\nline two');
  });

  test('leaves a non-document content unchanged', async () => {
    const result = await snapshotDocumentShareContent({
      fileName: 'photo.png',
      content: 'data:image/png;base64,AAAA',
    });
    expect(result.content).toBe('data:image/png;base64,AAAA');
  });

  // Regression: the library sidebar builds share candidates with
  // `fileName = item.title` (a display title without an extension). The
  // extension must fall back to filePath, otherwise conversion is skipped and
  // the packager reads a potentially stale file from disk.
  test('falls back to filePath extension when fileName has no extension (markdown)', async () => {
    const result = await snapshotDocumentShareContent({
      fileName: 'DSH 介绍',
      filePath: '/tmp/dsh-intro.md',
      content: '# DSH\n一款智能编码代理',
    });

    expect(result.content.startsWith('data:text/html;base64,')).toBe(true);
    expect(result.warnings).toEqual([]);

    const decoded = Buffer.from(result.content.split(',')[1], 'base64').toString('utf8');
    expect(decoded).toContain('<!DOCTYPE html>');
    expect(decoded).toContain('一款智能编码代理');
  });

  test('falls back to filePath extension when fileName has no extension (plain text)', async () => {
    const result = await snapshotDocumentShareContent({
      fileName: 'DSH 介绍',
      filePath: '/tmp/dsh-intro.txt',
      content: 'line one\nline two',
    });

    expect(result.content.startsWith('data:text/html;base64,')).toBe(true);

    const decoded = Buffer.from(result.content.split(',')[1], 'base64').toString('utf8');
    expect(decoded).toContain('line one\nline two');
  });

  test('leaves an already-html document snapshot unchanged', async () => {
    const html = `<html><body><p>hi</p></body></html>`;
    const content = `data:text/html;base64,${Buffer.from(html, 'utf8').toString('base64')}`;
    const result = await snapshotDocumentShareContent({
      fileName: 'deck.pptx',
      content,
    });
    expect(result.content).toBe(content);
  });

  test('renders cells whose value is a remote image URL as an inline <img>', async () => {
    const result = await snapshotDocumentShareContent({
      fileName: 'items.csv',
      content: await buildCsvWithCells(
        ['Name', 'Image'],
        ['A', 'https://example.com/a.png'],
        ['B', 'https://example.com/photo.JPG?w=200'],
      ),
    });
    const decoded = decodeSnapshot(result.content);

    expect(decoded).toContain('<img src="https://example.com/a.png"');
    expect(decoded).toContain('class="cell-img"');
    expect(decoded).toContain('<a href="https://example.com/photo.JPG?w=200" target="_blank"');
    expect(decoded).toContain('loading="lazy"');
    // Bare text cell values still render as plain text.
    expect(decoded).toContain('<td>A</td>');
  });

  test('renders cells whose value is an inline base64 image as an <img>', async () => {
    const result = await snapshotDocumentShareContent({
      fileName: 'pics.csv',
      content: await buildCsvWithCells(['id', 'data'], ['1', `data:image/png;base64,${PNG_BASE64}`]),
    });
    const decoded = decodeSnapshot(result.content);

    expect(decoded).toContain(`<img src="data:image/png;base64,${PNG_BASE64}"`);
    expect(decoded).toContain('class="cell-img"');
  });

  test('leaves non-image cells (text, non-image extensions, mixed content) as text', async () => {
    const result = await snapshotDocumentShareContent({
      fileName: 'mixed.csv',
      content: await buildCsvWithCells(
        ['note', 'url'],
        ['plain text 123', 'https://example.com/data.json'],
        ['https://example.com/a', 'see https://example.com/a.png for ref'],
      ),
    });
    const decoded = decodeSnapshot(result.content);

    expect(decoded).not.toContain('<img src="');
    expect(decoded).toContain('<td>plain text 123</td>');
    expect(decoded).toContain('https://example.com/data.json</td>');
    expect(decoded).toContain('see https://example.com/a.png for ref</td>');
  });

  test('does not render SVG remote URLs as <img> (inline script risk)', async () => {
    const result = await snapshotDocumentShareContent({
      fileName: 'saf.csv',
      content: await buildCsvWithCells(['a', 'b'], ['1', 'https://example.com/icon.svg']),
    });
    const decoded = decodeSnapshot(result.content);
    expect(decoded).not.toContain('<img src="https://example.com/icon.svg"');
    expect(decoded).toContain('https://example.com/icon.svg</td>');
  });

  test('extracts xlsx embedded images from the drawing/media parts', async () => {
    const result = await snapshotDocumentShareContent({
      fileName: 'photos.xlsx',
      content: await buildXlsxWithEmbeddedImage(),
    });
    const decoded = decodeSnapshot(result.content);

    expect(decoded).toContain('class="sheet-images"');
    expect(decoded).toContain(`data:image/png;base64,${PNG_BASE64}`);
    expect(decoded).toContain('Sheet1 图片');
  });

  test('keeps xlsx cell fonts edited in the sheet editor (name, bold, italic, underline)', async () => {
    const { default: JSZip } = await import('jszip');
    const zip = new JSZip();
    zip.file(
      '[Content_Types].xml',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        '</Types>',
    );
    zip.file(
      '_rels/.rels',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
        '</Relationships>',
    );
    zip.file(
      'xl/workbook.xml',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        '<sheets><sheet name="安全与管理设备" sheetId="1" r:id="rId1"/></sheets></workbook>',
    );
    zip.file(
      'xl/_rels/workbook.xml.rels',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
        '</Relationships>',
    );
    zip.file(
      'xl/styles.xml',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        '<fonts count="4"><font><sz val="12"/><name val="宋体"/></font>' +
        '<font><b/><sz val="12"/><name val="宋体"/></font>' +
        '<font><i/><sz val="12"/><name val="宋体"/></font>' +
        '<font><u/><sz val="12"/><name val="宋体"/></font></fonts>' +
        '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
        '<fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/></patternFill></fill></fills>' +
        '<borders count="1"><border/></borders>' +
        '<cellXfs count="5"><xf fontId="0" fillId="0" borderId="0"/><xf fontId="0" fillId="2" borderId="0"/>' +
        '<xf fontId="1" fillId="0" borderId="0"/><xf fontId="2" fillId="0" borderId="0"/><xf fontId="3" fillId="0" borderId="0"/></cellXfs>' +
        '</styleSheet>',
    );
    zip.file(
      'xl/worksheets/sheet1.xml',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:A4"/><sheetData>' +
        '<row r="1"><c r="A1" s="1" t="inlineStr"><is><t>设备名称</t></is></c></row>' +
        '<row r="2"><c r="A2" s="2" t="inlineStr"><is><t>校园防火墙</t></is></c></row>' +
        '<row r="3"><c r="A3" s="3" t="inlineStr"><is><t>入侵检测系统</t></is></c></row>' +
        '<row r="4"><c r="A4" s="4" t="inlineStr"><is><t>上网行为管理</t></is></c></row>' +
        '</sheetData></worksheet>',
    );
    const out = await zip.generateAsync({ type: 'nodebuffer' });
    const content = dataUrlFromArrayBuffer(
      out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer,
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );

    const decoded = decodeSnapshot((await snapshotDocumentShareContent({ fileName: '配置清单.xlsx', content })).content);

    expect(decoded).toContain('<td style="font-weight:normal;background-color:#FFFF00">设备名称</td>');
    expect(decoded).toContain('<td style="font-weight:bold">校园防火墙</td>');
    expect(decoded).toContain('<td style="font-weight:normal;font-style:italic">入侵检测系统</td>');
    expect(decoded).toContain('<td style="font-weight:normal;text-decoration:underline">上网行为管理</td>');
    // The workbook's default font applies to the whole grid…
    expect(decoded).toContain('class="sheet-styled"');
    expect(decoded).toContain('font-family:&#39;宋体&#39;,&#39;SimSun&#39;');
    // …and the generic bold first row no longer overrides what the file says.
    expect(decoded).toContain('.sheet table:not(.sheet-styled) tr:first-child td');
  });
});

describe('documentShareSnapshot markdown local images', () => {
  const PNG_DATA_URL = `data:image/png;base64,${PNG_BASE64}`;
  const DOCUMENT_PATH = 'C:\\Users\\cy599\\NextWork\\project\\北京天气.md';

  function stubReadFile(result: { dataUrl?: string } = { dataUrl: PNG_DATA_URL }) {
    const readFileAsDataUrl = vi.fn(async () =>
      result.dataUrl ? { success: true, dataUrl: result.dataUrl } : { success: false, error: 'not a file' },
    );
    vi.stubGlobal('window', { electron: { dialog: { readFileAsDataUrl } } });
    return readFileAsDataUrl;
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // The shared page is rebuilt on the server from this HTML alone, so a sibling
  // picture has to travel inside the snapshot as a data URL.
  test('inlines a raw HTML <img> pointing at a sibling file', async () => {
    const readFileAsDataUrl = stubReadFile();
    const result = await snapshotDocumentShareContent({
      fileName: '北京天气.md',
      filePath: DOCUMENT_PATH,
      content:
        '# 今日北京天气\n\n<img src="beijing-weather-100x100.png" alt="北京天气图标" width="100" height="100" />\n',
    });
    const decoded = decodeSnapshot(result.content);

    expect(readFileAsDataUrl).toHaveBeenCalledWith(
      'C:/Users/cy599/NextWork/project/beijing-weather-100x100.png',
    );
    expect(decoded).toContain(`src="${PNG_DATA_URL}"`);
    // The declared size attributes survive the swap.
    expect(decoded).toContain('width="100"');
    expect(result.warnings).toEqual([]);
  });

  test('inlines a markdown image with a relative subdirectory path', async () => {
    const readFileAsDataUrl = stubReadFile();
    const result = await snapshotDocumentShareContent({
      fileName: 'report.md',
      filePath: DOCUMENT_PATH,
      content: '![图标](./assets/icon.png "标题")\n',
    });
    const decoded = decodeSnapshot(result.content);

    expect(readFileAsDataUrl).toHaveBeenCalledWith(
      'C:/Users/cy599/NextWork/project/assets/icon.png',
    );
    expect(decoded).toContain(`src="${PNG_DATA_URL}"`);
  });

  test('inlines a markdown image referenced by an absolute file URL', async () => {
    const readFileAsDataUrl = stubReadFile();
    const result = await snapshotDocumentShareContent({
      fileName: 'report.md',
      filePath: DOCUMENT_PATH,
      content: '![图标](file:///C:/Users/cy599/NextWork/project/assets/icon.png)\n',
    });
    const decoded = decodeSnapshot(result.content);

    expect(readFileAsDataUrl).toHaveBeenCalledWith(
      'C:/Users/cy599/NextWork/project/assets/icon.png',
    );
    expect(decoded).toContain(`src="${PNG_DATA_URL}"`);
  });

  test('keeps an already-inlined data URL image visible', async () => {
    stubReadFile();
    const result = await snapshotDocumentShareContent({
      fileName: 'report.md',
      filePath: DOCUMENT_PATH,
      content: `![图标](${PNG_DATA_URL})\n`,
    });
    const decoded = decodeSnapshot(result.content);

    expect(decoded).toContain(`src="${PNG_DATA_URL}"`);
  });

  test('leaves remote images and unreadable files alone, and warns', async () => {
    stubReadFile({});
    const result = await snapshotDocumentShareContent({
      fileName: 'report.md',
      filePath: DOCUMENT_PATH,
      content: '![远端](https://example.com/icon.png)\n\n![本地](missing.png)\n',
    });
    const decoded = decodeSnapshot(result.content);

    expect(decoded).toContain('src="https://example.com/icon.png"');
    expect(decoded).toContain('src="missing.png"');
    expect(result.warnings.join(' ')).toContain('could not be read');
  });

  // Without a filePath there is no directory to resolve against, so relative
  // references are left untouched instead of being guessed.
  test('does not inline when the document has no filePath', async () => {
    const readFileAsDataUrl = stubReadFile();
    const result = await snapshotDocumentShareContent({
      fileName: 'report.md',
      content: '![本地](beijing-weather-100x100.png)\n',
    });
    const decoded = decodeSnapshot(result.content);

    expect(readFileAsDataUrl).not.toHaveBeenCalled();
    expect(decoded).toContain('beijing-weather-100x100.png');
  });

  test('still blocks scripting data URLs', async () => {
    stubReadFile();
    const result = await snapshotDocumentShareContent({
      fileName: 'report.md',
      content: '![x](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)\n',
    });
    const decoded = decodeSnapshot(result.content);

    expect(decoded).not.toContain('data:text/html');
  });
});

// A PDF used to be uploaded as its raw bytes, so the share page handed the file
// back to the browser and the tab title came from the document's own /Title
// metadata — present on Word/Feishu exports, absent on engine-generated files,
// hence the testers' "sometimes there is a title, sometimes not". These cases
// pin the replacement: the pages are rasterized into the snapshot, which is
// what gives the share page a real <title>.
const pdfEnv = vi.hoisted(() => ({
  numPages: 2,
  pageWidth: 800,
  pageHeight: 1200,
  pageDataUrl: 'data:image/webp;base64,AAAA',
  renderedSizes: [] as Array<{ width: number; height: number }>,
}));

vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: () => ({
    promise: Promise.resolve({
      numPages: pdfEnv.numPages,
      getPage: async () => ({
        getViewport: ({ scale }: { scale: number }) => ({
          width: pdfEnv.pageWidth * scale,
          height: pdfEnv.pageHeight * scale,
        }),
        render: async ({
          canvasContext,
        }: {
          canvasContext: { canvas: { width: number; height: number } };
        }) => {
          pdfEnv.renderedSizes.push({
            width: canvasContext.canvas.width,
            height: canvasContext.canvas.height,
          });
          return { promise: Promise.resolve() };
        },
      }),
      destroy: async () => undefined,
    }),
  }),
}));

// cMap/standard-font URLs resolve against window.location, which the node test
// environment has no equivalent of.
vi.mock('../../../utils/pdfjsAssets', () => ({
  getPdfJsWorkerSrc: () => 'mock/pdf.worker.mjs',
  getPdfJsDocumentOptions: () => ({
    cMapUrl: 'mock/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: 'mock/standard_fonts/',
    disableFontFace: false,
    useSystemFonts: true,
  }),
}));

describe('documentShareSnapshot pdf', () => {
  const PDF_CONTENT = `data:application/pdf;base64,${Buffer.from('%PDF-1.4\n').toString('base64')}`;

  function stubCanvasEnvironment(): void {
    const canvas = {
      width: 0,
      height: 0,
      getContext(this: { width: number; height: number }) {
        return { canvas: this, fillStyle: '', fillRect: () => undefined };
      },
      toDataURL: (type?: string) =>
        type === 'image/webp'
          ? pdfEnv.pageDataUrl
          : pdfEnv.pageDataUrl.replace('image/webp', 'image/png'),
    };
    vi.stubGlobal('document', { createElement: () => canvas });
  }

  beforeEach(() => {
    pdfEnv.numPages = 2;
    pdfEnv.pageWidth = 800;
    pdfEnv.pageHeight = 1200;
    pdfEnv.pageDataUrl = 'data:image/webp;base64,AAAA';
    pdfEnv.renderedSizes.length = 0;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('rasterizes every page into the snapshot and titles the page after the file', async () => {
    stubCanvasEnvironment();
    const result = await snapshotDocumentShareContent({
      fileName: '季度报告.pdf',
      content: PDF_CONTENT,
    });
    const decoded = decodeSnapshot(result.content);

    expect(decoded).toContain('<title>季度报告</title>');
    expect(decoded.match(/class="pdf-page"/g)).toHaveLength(2);
    expect(decoded).toContain('data:image/webp;base64,AAAA');
    expect(result.warnings).toEqual([]);
    // An A4-ish page: the 1100px width target wins over the height cap.
    expect(pdfEnv.renderedSizes).toEqual([
      { width: 1100, height: 1650 },
      { width: 1100, height: 1650 },
    ]);
  });

  test('scales a very tall page back to fit instead of allocating a huge canvas', async () => {
    stubCanvasEnvironment();
    pdfEnv.numPages = 1;
    pdfEnv.pageWidth = 200;
    pdfEnv.pageHeight = 4000;

    await snapshotDocumentShareContent({ fileName: 'long.pdf', content: PDF_CONTENT });

    expect(pdfEnv.renderedSizes).toEqual([{ width: 210, height: 4200 }]);
  });

  test('caps the page count and says so', async () => {
    stubCanvasEnvironment();
    pdfEnv.numPages = 81;

    const result = await snapshotDocumentShareContent({
      fileName: 'manual.pdf',
      content: PDF_CONTENT,
    });
    const decoded = decodeSnapshot(result.content);

    expect(decoded.match(/class="pdf-page"/g)).toHaveLength(80);
    expect(result.warnings.join(' ')).toContain('Only the first 80 of 81 page(s)');
  });

  test('drops the pages that no longer fit the share size budget', async () => {
    stubCanvasEnvironment();
    // ~6.4 MiB of pixels per page (the base64 length times 3/4), so the second
    // page crosses the 12 MiB budget the 22 MiB archive limit leaves room for.
    pdfEnv.pageDataUrl = `data:image/webp;base64,${'A'.repeat(8_600_000)}`;

    const result = await snapshotDocumentShareContent({
      fileName: 'big.pdf',
      content: PDF_CONTENT,
    });
    const decoded = decodeSnapshot(result.content);

    expect(decoded.match(/class="pdf-page"/g)).toHaveLength(1);
    expect(result.warnings.join(' ')).toContain('1 page(s) were left out');
  });

  test('shares the raw pdf when the pages cannot be rasterized', async () => {
    // No canvas stub: rasterizing is impossible here, so the share must fall
    // back to the file itself rather than fail.
    const result = await snapshotDocumentShareContent({
      fileName: '季度报告.pdf',
      content: PDF_CONTENT,
    });

    expect(result.content).toBe(PDF_CONTENT);
    expect(result.warnings.join(' ')).toContain('PDF conversion failed');
  });
});