import { describe, expect, it, vi } from 'vitest';

import { restoreImageAttachmentsFromMessage } from './restoreImageAttachments';

const PNG_DATA_URL = 'data:image/png;base64,AAAA';
const PDF_PAGE_ONE = 'data:image/png;base64,AAAA';
const PDF_PAGE_TWO = 'data:image/png;base64,BBBB';

const preview = (overrides: { name?: string; localPath?: string } = {}) => ({
  name: overrides.name ?? '合同.pdf',
  ...(overrides.localPath !== undefined ? { localPath: overrides.localPath } : { localPath: 'D:\\docs\\合同.pdf' }),
});

describe('restoreImageAttachmentsFromMessage', () => {
  it('现场形态：落库消息只有预览图、没有 imageAttachments，仍能按 localPath 还原出全部页图', async () => {
    // 诊断包「合同内容整理(续1)」seq=16 那条 user 消息的形状：一份 PDF 渲成 10 页，
    // metadata 里只有 10 条 imageAttachmentPreviews，每条带同一个 PDF 的 localPath。
    const previews = Array.from({ length: 10 }, () => preview({
      name: 'ZSHN-XS-2026-328 安宝-基于大模型算力中心安全管理平台（700万）.pdf',
      localPath: '\\\\192.168.30.174\\销售合同\\合同.pdf',
    }));
    const read = vi.fn(async () => Array.from({ length: 10 }, (_, index) => `data:image/png;base64,PAGE${index}`));
    const result = await restoreImageAttachmentsFromMessage(
      { imageAttachments: [], imageAttachmentPreviews: previews },
      read,
    );
    expect(result.ok).toBe(true);
    expect(result.ok && result.attachments).toHaveLength(10);
    expect(result.ok && result.attachments[9]).toEqual({
      name: 'ZSHN-XS-2026-328 安宝-基于大模型算力中心安全管理平台（700万）.pdf',
      mimeType: 'image/png',
      base64Data: 'PAGE9',
      localPath: '\\\\192.168.30.174\\销售合同\\合同.pdf',
    });
  });

  it('消息自带原图时原样返回，不去读磁盘', async () => {
    const read = vi.fn();
    const existing = [{ name: 'a.png', mimeType: 'image/png', base64Data: 'AAAA' }];
    const result = await restoreImageAttachmentsFromMessage(
      { imageAttachments: existing, imageAttachmentPreviews: [preview()] },
      read,
    );
    expect(result).toEqual({ ok: true, attachments: existing });
    expect(read).not.toHaveBeenCalled();
  });

  it('没有预览图的消息返回空数组', async () => {
    const read = vi.fn();
    expect(await restoreImageAttachmentsFromMessage({}, read)).toEqual({ ok: true, attachments: [] });
    expect(await restoreImageAttachmentsFromMessage(null, read)).toEqual({ ok: true, attachments: [] });
    expect(read).not.toHaveBeenCalled();
  });

  it('PDF 预览按原路径重新渲染，每一页都还原成一张图（现场：10 页 PDF 不能只回 1 张）', async () => {
    const read = vi.fn(async () => [PDF_PAGE_ONE, PDF_PAGE_TWO]);
    const result = await restoreImageAttachmentsFromMessage(
      { imageAttachmentPreviews: [preview({ localPath: 'D:\\docs\\合同.pdf' })] },
      read,
    );
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith('D:\\docs\\合同.pdf');
    expect(result).toEqual({
      ok: true,
      attachments: [
        { name: '合同.pdf', mimeType: 'image/png', base64Data: 'AAAA', localPath: 'D:\\docs\\合同.pdf' },
        { name: '合同.pdf', mimeType: 'image/png', base64Data: 'BBBB', localPath: 'D:\\docs\\合同.pdf' },
      ],
    });
  });

  it('普通图片直接读文件', async () => {
    const read = vi.fn(async () => [PNG_DATA_URL]);
    const result = await restoreImageAttachmentsFromMessage(
      { imageAttachmentPreviews: [preview({ name: '截图.png', localPath: 'C:\\pics\\截图.png' })] },
      read,
    );
    expect(result).toEqual({
      ok: true,
      attachments: [{ name: '截图.png', mimeType: 'image/png', base64Data: 'AAAA', localPath: 'C:\\pics\\截图.png' }],
    });
  });

  it('预览图没有原文件路径时判失败，不拿缩略图凑数', async () => {
    const read = vi.fn();
    const result = await restoreImageAttachmentsFromMessage(
      { imageAttachmentPreviews: [preview({ localPath: '  ' })] },
      read,
    );
    expect(result).toEqual({ ok: false });
    expect(read).not.toHaveBeenCalled();
  });

  it('原文件读不回来时判失败', async () => {
    const result = await restoreImageAttachmentsFromMessage(
      { imageAttachmentPreviews: [preview()] },
      async () => null,
    );
    expect(result).toEqual({ ok: false });
  });

  it('读回来的不是 data URL 时判失败', async () => {
    const result = await restoreImageAttachmentsFromMessage(
      { imageAttachmentPreviews: [preview()] },
      async () => ['not-a-data-url'],
    );
    expect(result).toEqual({ ok: false });
  });

  it('多张图片逐张还原，顺序保持', async () => {
    const read = vi.fn(async (path: string) => [path.endsWith('b.png') ? 'data:image/png;base64,BBBB' : PNG_DATA_URL]);
    const result = await restoreImageAttachmentsFromMessage(
      { imageAttachmentPreviews: [preview({ name: 'a.png', localPath: 'C:\\a.png' }), preview({ name: 'b.png', localPath: 'C:\\b.png' })] },
      read,
    );
    expect(result.ok).toBe(true);
    expect(result.ok && result.attachments.map(item => item.base64Data)).toEqual(['AAAA', 'BBBB']);
  });
});

describe('readOriginalImageDataUrls（默认读取器）', () => {
  const loadFresh = async () => {
    vi.resetModules();
    vi.doMock('./pdfVisionRender', () => ({
      isPdfFilePath: (path: string) => path.toLowerCase().endsWith('.pdf'),
      renderPdfPagesForVision: vi.fn(async () => ({ success: true, pageCount: 2, dataUrls: [PDF_PAGE_ONE, PDF_PAGE_TWO] })),
    }));
    return import('./restoreImageAttachments');
  };

  it('PDF 走整份渲染，返回每一页', async () => {
    const fresh = await loadFresh();
    expect(await fresh.readOriginalImageDataUrls('D:\\合同.pdf')).toEqual([PDF_PAGE_ONE, PDF_PAGE_TWO]);
    vi.doUnmock('./pdfVisionRender');
    vi.resetModules();
  });

  it('普通图片直接读文件内容', async () => {
    const fresh = await loadFresh();
    const readFileAsDataUrl = vi.fn(async () => ({ success: true, dataUrl: PNG_DATA_URL }));
    vi.stubGlobal('window', { electron: { dialog: { readFileAsDataUrl } } });
    expect(await fresh.readOriginalImageDataUrls('C:\\pics\\a.png')).toEqual([PNG_DATA_URL]);
    expect(readFileAsDataUrl).toHaveBeenCalledWith('C:\\pics\\a.png');
    vi.unstubAllGlobals();
    vi.doUnmock('./pdfVisionRender');
    vi.resetModules();
  });

  it('读文件抛错时返回 null，不向外抛', async () => {
    const fresh = await loadFresh();
    vi.stubGlobal('window', {
      electron: { dialog: { readFileAsDataUrl: vi.fn(async () => { throw new Error('disk gone'); }) } },
    });
    expect(await fresh.readOriginalImageDataUrls('C:\\pics\\a.png')).toBeNull();
    vi.unstubAllGlobals();
    vi.doUnmock('./pdfVisionRender');
    vi.resetModules();
  });
});
