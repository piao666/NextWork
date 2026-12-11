/**
 * 回归：证据 PDF 解析必须给 pdfjs 传 CMaps/标准字体目录。
 * P1 自然触发验收实测事故：缺 CMaps 时中文 CID 编码 PDF 解出空文本，
 * 有文本层的 PDF 被误判为扫描件（与 knowledgeAudit 的 pdfCmap 回归同源）。
 */
import { describe, expect, test, vi } from 'vitest';

const { getDocumentMock } = vi.hoisted(() => ({ getDocumentMock: vi.fn() }));

vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  getDocument: getDocumentMock,
}));

import { parsePdfEvidence } from './parseAdapter';

describe('parsePdfEvidence pdfjs options', () => {
  test('passes CJK CMaps and standard-font directories', async () => {
    getDocumentMock.mockReturnValue({
      promise: Promise.resolve({ numPages: 0, destroy: vi.fn(async () => undefined) }),
    });
    await parsePdfEvidence(Buffer.from('%PDF-1.4'), 't.pdf', '/tmp/t.pdf');
    const options = getDocumentMock.mock.calls[0][0] as Record<string, unknown>;
    expect(options.cMapPacked).toBe(true);
    expect(String(options.cMapUrl)).toMatch(/cmaps[\\/]$/);
    expect(String(options.standardFontDataUrl)).toMatch(/standard_fonts[\\/]$/);
  });
});