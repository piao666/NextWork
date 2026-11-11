import { describe, expect, test, vi } from 'vitest';

/**
 * 回归：知识冲突检测的 PDF 解析必须给 pdfjs 传 CMaps / 标准字体目录。
 *
 * 中文 PDF 常用 CID 字体编码且不内嵌 ToUnicode；缺 CMaps 时 pdfjs 只解出少数字形，
 * 金额、日期、名称等正文整段丢失，检测拿到近乎空的正文（线上表现为「解析/检测没反应」）。
 */
const { getDocumentMock } = vi.hoisted(() => ({ getDocumentMock: vi.fn() }));

vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  getDocument: getDocumentMock,
}));

import { parsePdfBuffer } from './officeFormatParsers';

describe('parsePdfBuffer pdfjs options', () => {
  test('passes CJK CMaps and standard-font directories', async () => {
    getDocumentMock.mockReturnValue({
      promise: Promise.resolve({ numPages: 0, destroy: vi.fn(async () => undefined) }),
    });

    await parsePdfBuffer(Buffer.from('%PDF-1.4'), 10);

    const options = getDocumentMock.mock.calls[0][0] as Record<string, unknown>;
    expect(options.cMapPacked).toBe(true);
    expect(String(options.cMapUrl)).toMatch(/cmaps[\\/]$/);
    expect(String(options.standardFontDataUrl)).toMatch(/standard_fonts[\\/]$/);
  });
});
