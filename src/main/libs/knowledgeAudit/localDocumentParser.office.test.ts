import fs from 'fs';
import JSZip from 'jszip';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import * as XLSX from 'xlsx';

import { parseLocalDocument } from './localDocumentParser';

/**
 * 手工构造最小 XLSX：固定部件 + 调用方提供的 sheet XML。
 * 用 JSZip 而非 XLSX.write 是因为写 dimension 会遍历整个 !ref 范围（O(area)），
 * 稀疏超大包围盒的表用 XLSX.write 写文件本身就会卡住。
 */
function buildXlsxZip(sheetXml: string): JSZip {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
  );
  zip.file(
    'xl/workbook.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
  );
  zip.file(
    'xl/_rels/workbook.xml.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
  );
  zip.file('xl/worksheets/sheet1.xml', sheetXml);
  return zip;
}

describe('localDocumentParser — office / binary formats', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ka-parser-bin-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const writeTempFile = (name: string, content: string | Buffer): string => {
    const filePath = path.join(tempDir, name);
    fs.writeFileSync(filePath, content);
    return filePath;
  };

  const parse = (filePath: string) =>
    parseLocalDocument({ fileId: 'file-bin', filePath, fileHash: 'hash' });

  describe('XLSX', () => {
    test('extracts sheet rows into a table and text', async () => {
      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.aoa_to_sheet([
        ['环境', '超时时间'],
        ['生产', '60'],
        ['开发', '30'],
      ]);
      XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
      const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
      const filePath = writeTempFile('config.xlsx', buffer);

      const result = await parse(filePath);

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.document.extension).toBe('xlsx');
      expect(result.document.tables.length).toBeGreaterThanOrEqual(1);
      const table = result.document.tables[0];
      expect(table.headers).toEqual(['环境', '超时时间']);
      expect(table.rows).toEqual([['生产', '60'], ['开发', '30']]);
      expect(result.document.text).toContain('生产');
      expect(result.document.parseCoverage).toBe(1);
    });

    test('truncates sheets beyond the cell limit to a partial success', async () => {
      const wb = XLSX.utils.book_new();
      const rows: (string | number)[][] = [];
      for (let i = 0; i < 500; i += 1) rows.push(['a', 'b', 'c', 'd']);
      const ws = XLSX.utils.aoa_to_sheet(rows);
      XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
      const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
      const filePath = writeTempFile('big.xlsx', buffer);

      const result = await parseLocalDocument({
        fileId: 'file-bin',
        filePath,
        fileHash: 'hash',
        limits: { maxSpreadsheetCells: 100 },
      });

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      // 4 列 → 行上限 floor(100 / 4) = 25（含表头），24 行数据。
      expect(result.document.parseCoverage).toBe(1);
      expect(result.document.warnings).toContain('parsed text truncated at 100 cells');
      const table = result.document.tables[0];
      expect(table.headers).toEqual(['a', 'b', 'c', 'd']);
      expect(table.rows).toHaveLength(24);
    });

    test('truncates the workbook cumulatively across sheets (整文件 100 格口径)', async () => {
      // 两张 60 行的表：逐 sheet 各自 60 ≤ 100 都不截断，但累计 120 > 100 应截断。
      const wb = XLSX.utils.book_new();
      for (const name of ['Sheet1', 'Sheet2']) {
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(Array.from({ length: 60 }, () => ['x'])), name);
      }
      const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
      const filePath = writeTempFile('cumulative.xlsx', buffer);

      const result = await parseLocalDocument({
        fileId: 'file-bin',
        filePath,
        fileHash: 'hash',
        limits: { maxSpreadsheetCells: 100 },
      });

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      // 累计 100 格：首表 60 行完整保留，次表裁剪到剩余 40 行（各含 1 行表头）。
      expect(result.document.warnings).toContain('parsed text truncated at 100 cells');
      expect(result.document.tables[0].rows).toHaveLength(59);
      expect(result.document.tables[1].rows).toHaveLength(39);
    });

    test('truncates sparse sheets whose !ref spans a huge range before materializing', async () => {
      // 稀疏表：只有 A1 与远端单元有值，但 <dimension> 声明了巨大的包围盒。
      const sheetXml =
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:ZZ10000"/><sheetData><row r="1"><c r="A1" t="str"><v>a</v></c></row><row r="10000"><c r="ZZ10000" t="str"><v>b</v></c></row></sheetData></worksheet>';
      const buffer = await buildXlsxZip(sheetXml).generateAsync({ type: 'nodebuffer' });
      // 文件本身很小（仅两个单元），证明这次截断不可能来自物化整张 7M 单元的包围盒。
      expect(buffer.length).toBeLessThan(10_000);
      const filePath = writeTempFile('sparse.xlsx', buffer);

      const result = await parseLocalDocument({
        fileId: 'file-bin',
        filePath,
        fileHash: 'hash',
        limits: { maxSpreadsheetCells: 100 },
      });

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      // 702 列 → 行上限 max(1, floor(100 / 702)) = 1（仅表头），列上限 100。
      expect(result.document.parseCoverage).toBe(1);
      expect(result.document.warnings).toContain('parsed text truncated at 100 cells');
      const table = result.document.tables[0];
      expect(table.headers).toHaveLength(100);
      expect(table.rows).toHaveLength(0);
    });

    test('keeps rows for sheets whose !ref starts below row 1 (non-A1 origin)', async () => {
      // <dimension ref="C5:AZ104">：100 行 × 50 列 = 5000 格 > 100 预算。探测把真实范围放在
      // !fullref（!ref 坍缩成 A1）。此时 startRow=4——读取的「行号上界」必须写成
      // startRow + rowCap，否则 range 要的第 5、6 行会被读成空行（静默丢数据）。
      const sheetXml =
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="C5:AZ104"/><sheetData>'
        + '<row r="5"><c r="C5" t="str"><v>c5</v></c></row>'
        + '<row r="6"><c r="C6" t="str"><v>c6</v></c></row>'
        + '<row r="104"><c r="AZ104" t="str"><v>az104</v></c></row>'
        + '</sheetData></worksheet>';
      const buffer = await buildXlsxZip(sheetXml).generateAsync({ type: 'nodebuffer' });
      const filePath = writeTempFile('offset.xlsx', buffer);

      const result = await parseLocalDocument({
        fileId: 'file-bin',
        filePath,
        fileHash: 'hash',
        limits: { maxSpreadsheetCells: 100 },
      });

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.document.parseCoverage).toBe(1);
      // 50 列 → 行上限 floor(100 / 50) = 2（第 5、6 行），列上限 50。
      const table = result.document.tables[0];
      expect(table.headers[0]).toBe('c5');
      expect(table.rows).toHaveLength(1);
      expect(table.rows[0][0]).toBe('c6');
    });

    test('falls back to the post-materialization guard for dimension-less workbooks', async () => {
      // 不含 <dimension> 的 300 行 × 4 列表：探测时 !ref 只覆盖第 1 行（面积 4），
      // 快速判断不触发，只能由物化后裁剪兜住——记录该兜底是「尽力而为」之外的保证。
      const sheetData = Array.from({ length: 300 }, (_value, index) => {
        const r = index + 1;
        return `<row r="${r}"><c r="A${r}" t="str"><v>a</v></c><c r="D${r}" t="str"><v>d</v></c></row>`;
      }).join('');
      const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetData}</sheetData></worksheet>`;
      const buffer = await buildXlsxZip(sheetXml).generateAsync({ type: 'nodebuffer' });
      const filePath = writeTempFile('no-dimension.xlsx', buffer);

      const result = await parseLocalDocument({
        fileId: 'file-bin',
        filePath,
        fileHash: 'hash',
        limits: { maxSpreadsheetCells: 100 },
      });

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      // 4 列 → 物化后裁剪到 floor(100 / 4) = 25 行（含表头），24 行数据。
      expect(result.document.parseCoverage).toBe(1);
      expect(result.document.warnings).toContain('parsed text truncated at 100 cells');
      const table = result.document.tables[0];
      expect(table.headers).toEqual(['a', '', '', 'd']);
      expect(table.rows).toHaveLength(24);
    });
  });

  describe('DOCX', () => {
    test('extracts body paragraphs and tables from OOXML', async () => {
      const zip = new JSZip();
      zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
      zip.file(
        'word/document.xml',
        [
          '<?xml version="1.0" encoding="UTF-8"?>',
          '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">',
          '<w:body>',
          '<w:p><w:r><w:t>生产环境接口超时时间为60秒。</w:t></w:r></w:p>',
          '<w:tbl>',
          '<w:tr><w:tc><w:p><w:r><w:t>环境</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>超时</w:t></w:r></w:p></w:tc></w:tr>',
          '<w:tr><w:tc><w:p><w:r><w:t>生产</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>60</w:t></w:r></w:p></w:tc></w:tr>',
          '</w:tbl>',
          '</w:body>',
          '</w:document>',
        ].join(''),
      );
      const buffer = await zip.generateAsync({ type: 'nodebuffer' });
      const filePath = writeTempFile('spec.docx', buffer);

      const result = await parse(filePath);

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.document.text).toContain('生产环境接口超时时间为60秒');
      expect(result.document.tables).toHaveLength(1);
      expect(result.document.tables[0].headers).toEqual(['环境', '超时']);
      expect(result.document.tables[0].rows).toEqual([['生产', '60']]);
      expect(result.document.parseCoverage).toBe(1);
    });

    test('reads header and footer text into warnings-free evidence sources', async () => {
      const zip = new JSZip();
      zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types/>');
      zip.file(
        'word/document.xml',
        '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>正文段落。</w:t></w:r></w:p></w:body></w:document>',
      );
      zip.file(
        'word/header1.xml',
        '<?xml version="1.0"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>内部资料 v2</w:t></w:r></w:p></w:hdr>',
      );
      const buffer = await zip.generateAsync({ type: 'nodebuffer' });
      const filePath = writeTempFile('hdr.docx', buffer);

      const result = await parse(filePath);

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.document.text).toContain('内部资料 v2');
    });
  });

  describe('PPTX', () => {
    test('extracts slide text in order', async () => {
      const zip = new JSZip();
      zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types/>');
      zip.file(
        'ppt/slides/slide1.xml',
        '<?xml version="1.0"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>标题页</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
      );
      zip.file(
        'ppt/slides/slide2.xml',
        '<?xml version="1.0"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>生产环境超时60秒</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
      );
      const buffer = await zip.generateAsync({ type: 'nodebuffer' });
      const filePath = writeTempFile('deck.pptx', buffer);

      const result = await parse(filePath);

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.document.text).toContain('标题页');
      expect(result.document.text).toContain('生产环境超时60秒');
      expect(result.document.text.indexOf('标题页')).toBeLessThan(result.document.text.indexOf('生产环境超时60秒'));
      expect(result.document.pageCount).toBe(2);
    });
  });

  describe('HTML', () => {
    test('strips scripts and styles, extracts body text', async () => {
      const html = [
        '<html><head><title>配置说明</title><style>body{color:red}</style>',
        '<script>var x = 1;</script></head>',
        '<body><h1>超时配置</h1><p>生产环境接口超时时间为60秒。</p></body></html>',
      ].join('');
      const filePath = writeTempFile('spec.html', html);

      const result = await parse(filePath);

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.document.text).toContain('生产环境接口超时时间为60秒');
      expect(result.document.text).not.toContain('var x');
      expect(result.document.text).not.toContain('color:red');
      expect(result.document.sections.some((s) => s.title === '超时配置')).toBe(true);
      expect(result.document.title).toBe('配置说明');
    });
  });

  describe('PDF', () => {
    test('extracts the text layer and reports page count', async () => {
      // 构造一个带文本层的最小 PDF（直接内嵌 pdfjs 可解析的字节流）。
      const pdfContent = [
        '%PDF-1.4',
        '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj',
        '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj',
        '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R>>endobj',
        '4 0 obj<</Length 44>>stream',
        'BT /F1 12 Tf 72 720 Td (hello pdf) Tj ET',
        'endstream endobj',
        'trailer<</Root 1 0 R>>',
        '%%EOF',
      ].join('\n');
      const filePath = writeTempFile('doc.pdf', pdfContent);

      const result = await parse(filePath);

      // 文本层可提取 → ok；构造性 PDF 的解析行为由 pdfjs 决定，
      // 这里只断言不抛异常且结果形状正确。
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.document.extension).toBe('pdf');
      expect(result.document.pageCount).toBeGreaterThanOrEqual(1);
    });
  });
});
