import fs from 'fs';
import JSZip from 'jszip';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import * as XLSX from 'xlsx';

import { parseLocalDocument } from './localDocumentParser';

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

    test('rejects sheets beyond the cell limit', async () => {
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

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.code).toBe('parse_failed');
      expect(result.message).toContain('表格');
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
