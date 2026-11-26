import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import {
  KNOWLEDGE_AUDIT_PARSE_LIMITS,
  KNOWLEDGE_AUDIT_SUPPORTED_EXTENSIONS,
  KnowledgeAuditErrorCode,
} from '../../../shared/knowledgeAudit/constants';
import { t } from '../../i18n';
import { checkTianwenUploadGate, isTianwenUploadableFile, parseLocalDocument, stripExportProvenance } from './localDocumentParser';

describe('stripExportProvenance', () => {
  test('removes the DingTalk export provenance line (url + last-updated date)', () => {
    const raw = [
      '> 钉钉原文：https://alidocs.dingtalk.com/i/nodes/abc　最后更新：2025-12-17',
      '',
      '# 正文标题',
      '生产环境接口超时时间为60秒。',
    ].join('\n');

    const stripped = stripExportProvenance(raw);

    expect(stripped).not.toContain('钉钉原文');
    expect(stripped).not.toContain('最后更新');
    expect(stripped).not.toContain('alidocs.dingtalk.com');
    expect(stripped).toContain('生产环境接口超时时间为60秒');
  });
});

describe('parseLocalDocument', () => {
  const localizedUnsupportedMessage = (extension: string): string => {
    const message = t('knowledgeAuditUnsupportedFormat', {
      extension,
      supported: KNOWLEDGE_AUDIT_SUPPORTED_EXTENSIONS.join('/'),
    });
    expect(message).not.toBe('knowledgeAuditUnsupportedFormat');
    return message;
  };

  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ka-parser-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const writeTempFile = (name: string, content: string | Buffer): string => {
    const filePath = path.join(tempDir, name);
    fs.writeFileSync(filePath, content);
    return filePath;
  };

  const parse = (filePath: string, fileId = 'file-1') =>
    parseLocalDocument({ fileId, filePath, fileHash: `hash-${path.basename(filePath)}` });

  describe('TXT', () => {
    test('reads plain text with full coverage and a leading section', async () => {
      const filePath = writeTempFile('notes.txt', '生产环境接口超时时间为60秒。\n开发环境接口超时时间为30秒。');
      const result = await parse(filePath);

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.document.fileId).toBe('file-1');
      expect(result.document.fileName).toBe('notes.txt');
      expect(result.document.extension).toBe('txt');
      expect(result.document.mimeType).toBe('text/plain');
      expect(result.document.text).toContain('生产环境接口超时时间为60秒');
      expect(result.document.parseCoverage).toBe(1);
      expect(result.document.warnings).toEqual([]);
      expect(result.document.sections.length).toBeGreaterThanOrEqual(1);
    });

    test('splits paragraphs into offsets pointing at the original text', async () => {
      const filePath = writeTempFile('notes.txt', '第一段。\n\n第二段。');
      const result = await parse(filePath);

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      for (const section of result.document.sections) {
        const slice = result.document.text.slice(section.startOffset, section.endOffset);
        expect(slice.trim().length).toBeGreaterThan(0);
      }
    });
  });

  describe('Markdown', () => {
    test('splits sections by headings with titles and levels', async () => {
      const content = [
        '# 接口规范',
        '',
        '生产环境超时时间为60秒。',
        '',
        '## 环境差异',
        '',
        '开发环境超时时间为30秒。',
      ].join('\n');
      const filePath = writeTempFile('spec.md', content);
      const result = await parse(filePath);

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const titles = result.document.sections.map((section) => section.title);
      expect(titles).toContain('接口规范');
      expect(titles).toContain('环境差异');
      const headingSection = result.document.sections.find((section) => section.title === '环境差异');
      expect(headingSection?.level).toBe(2);
      expect(result.document.text).toContain('开发环境超时时间为30秒');
      expect(result.document.parseCoverage).toBe(1);
    });

    test('treats .markdown the same as .md', async () => {
      const filePath = writeTempFile('spec.markdown', '# 标题\n\n正文');
      const result = await parse(filePath);

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.document.extension).toBe('markdown');
      expect(result.document.mimeType).toBe('text/markdown');
    });
  });

  describe('CSV', () => {
    test('parses rows into a table with headers', async () => {
      const content = '环境,超时时间,重试次数\n生产,60,3\n开发,30,2\n';
      const filePath = writeTempFile('config.csv', content);
      const result = await parse(filePath);

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.document.mimeType).toBe('text/csv');
      expect(result.document.tables).toHaveLength(1);
      const table = result.document.tables[0];
      expect(table.headers).toEqual(['环境', '超时时间', '重试次数']);
      expect(table.rows).toEqual([
        ['生产', '60', '3'],
        ['开发', '30', '2'],
      ]);
      expect(result.document.text).toContain('生产');
    });

    test('handles quoted cells containing commas', async () => {
      const content = '"名称,完整","备注"\n"超时,上限","无"\n';
      const filePath = writeTempFile('quoted.csv', content);
      const result = await parse(filePath);

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const table = result.document.tables[0];
      expect(table.headers).toEqual(['名称,完整', '备注']);
      expect(table.rows[0]).toEqual(['超时,上限', '无']);
    });

    test('truncates rows beyond the cell budget instead of failing', async () => {
      const content = ['a,b,c', ...Array.from({ length: 200 }, () => '1,2,3')].join('\n');
      const filePath = writeTempFile('big.csv', content);
      const result = await parseLocalDocument({
        fileId: 'file-1',
        filePath,
        fileHash: 'hash',
        limits: { maxSpreadsheetCells: 100 },
      });

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      // 3 列 → 行上限 floor(100 / 3) = 33（含表头），32 行数据。
      // 暂不用 parseCoverage 闸：截断也记 1（只进 warnings）。
      expect(result.document.parseCoverage).toBe(1);
      expect(result.document.warnings).toContain('parsed text truncated at 100 cells');
      const table = result.document.tables[0];
      expect(table.headers).toEqual(['a', 'b', 'c']);
      expect(table.rows).toHaveLength(32);
      expect(result.document.text.split('\n')).toHaveLength(33);
    });
  });

  describe('JSON', () => {
    test.each(['data.json', 'data.JSON'])('rejects %s instead of treating it as plain text', async (name) => {
      const filePath = writeTempFile(name, '{"timeout": 60}');
      expect(await parse(filePath)).toEqual({
        ok: false,
        code: KnowledgeAuditErrorCode.UnsupportedFormat,
        message: localizedUnsupportedMessage('json'),
      });
    });
  });

  describe('error paths', () => {
    test('returns file_missing when the file does not exist', async () => {
      const result = await parse(path.join(tempDir, 'nope.txt'));

      expect(result).toEqual({
        ok: false,
        code: KnowledgeAuditErrorCode.FileMissing,
        message: expect.any(String),
      });
    });

    test('returns file_too_large when size exceeds the limit', async () => {
      const filePath = writeTempFile('big.txt', 'x'.repeat(64));
      const result = await parseLocalDocument({
        fileId: 'file-1',
        filePath,
        fileHash: 'hash',
        limits: { maxFileBytes: 32 },
      });

      expect(result).toEqual({
        ok: false,
        code: KnowledgeAuditErrorCode.FileTooLarge,
        message: expect.any(String),
      });
    });

    test('returns unsupported_format for unknown extensions', async () => {
      const filePath = writeTempFile('archive.zip', 'bytes');
      const result = await parse(filePath);

      expect(result).toEqual({
        ok: false,
        code: KnowledgeAuditErrorCode.UnsupportedFormat,
        message: expect.stringContaining('zip'),
      });
    });

    test('returns unsupported_format for legacy office formats with a hint to convert', async () => {
      const filePath = writeTempFile('legacy.doc', 'legacy office');
      const result = await parse(filePath);

      expect(result).toEqual({
        ok: false,
        code: KnowledgeAuditErrorCode.UnsupportedFormat,
        message: expect.any(String),
      });
    });

    test('caps parsed characters and records a warning', async () => {
      const filePath = writeTempFile('long.txt', 'a'.repeat(5000));
      const result = await parseLocalDocument({
        fileId: 'file-1',
        filePath,
        fileHash: 'hash',
        limits: { maxParsedCharacters: 1000 },
      });

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.document.text.length).toBe(1000);
      expect(result.document.warnings.length).toBeGreaterThan(0);
    });

    test('exposes default parse limits', () => {
      expect(KNOWLEDGE_AUDIT_PARSE_LIMITS.maxParsedCharacters).toBeGreaterThan(0);
    });
  });
});

describe('checkTianwenUploadGate', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ka-gate-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const writeTempFile = (name: string, content: string | Buffer): string => {
    const filePath = path.join(tempDir, name);
    fs.writeFileSync(filePath, content);
    return filePath;
  };

  test('isTianwenUploadableFile accepts only the Tianwen ∩ NextWork whitelist', () => {
    for (const ext of ['pdf', 'txt', 'md', 'markdown', 'docx', 'pptx', 'csv', 'xlsx']) {
      expect(isTianwenUploadableFile(`doc.${ext}`)).toBe(true);
      expect(isTianwenUploadableFile(`doc.${ext.toUpperCase()}`)).toBe(true);
    }
    // html/htm 是 NextWork 本地可解析但天问不接受的格式；其余是别的入口的白名单。
    for (const ext of ['html', 'htm', 'json', 'doc', 'ppt', 'xls', 'png', 'mp3', 'dwg']) {
      expect(isTianwenUploadableFile(`doc.${ext}`)).toBe(false);
    }
  });

  test.each(['html', 'htm', 'exe'])('rejects .%s as unsupported format', (ext) => {
    expect(checkTianwenUploadGate(`document.${ext}`)).toMatchObject({
      ok: false,
      code: KnowledgeAuditErrorCode.UnsupportedFormat,
    });
  });

  test.each(['pdf', 'xlsx', 'md', 'markdown', 'txt', 'csv', 'docx', 'pptx'])(
    'accepts .%s',
    (ext) => {
      const filePath = writeTempFile(`ok.${ext}`, 'x');
      expect(checkTianwenUploadGate(filePath)).toEqual({ ok: true });
    },
  );

  test('a missing path returns ok:true instead of throwing', () => {
    const missing = path.join(tempDir, 'missing.md');
    expect(() => checkTianwenUploadGate(missing)).not.toThrow();
    // 缺失文件由下游 pruneMissingJobs / checkUploadGate（→ FileMissing）处理。
    expect(checkTianwenUploadGate(missing)).toEqual({ ok: true });
  });

  test('accepts a file exactly at the limit and rejects one byte over', () => {
    const atLimit = writeTempFile('at-limit.txt', 'x'.repeat(64));
    expect(checkTianwenUploadGate(atLimit, { maxFileBytes: 64 })).toEqual({ ok: true });

    const overLimit = writeTempFile('over-limit.txt', 'x'.repeat(65));
    expect(checkTianwenUploadGate(overLimit, { maxFileBytes: 64 })).toEqual({
      ok: false,
      code: KnowledgeAuditErrorCode.FileTooLarge,
      message: expect.any(String),
    });
  });
});
