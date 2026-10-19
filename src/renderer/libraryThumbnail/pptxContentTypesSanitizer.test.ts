import JSZip from 'jszip';
import { describe, expect, test } from 'vitest';

import { sanitizePptxForPreview } from './pptxContentTypesSanitizer';

// 复刻 pptxgenjs ≤4.0.1 多 slide 产物：Content_Types 声明 slideMaster1~N，
// zip 实际只有 slideMaster1（幻灯片内容 XML 均真实存在）
const buildPptxgenjsStyleDeck = async (): Promise<ArrayBuffer> => {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>'
    + '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>'
    + '<Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>'
    + '<Override PartName="/ppt/slideMasters/slideMaster2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>'
    + '<Override PartName="/ppt/slides/slide2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>'
    + '</Types>',
  );
  zip.file('ppt/presentation.xml', '<p:presentation/>');
  zip.file('ppt/slideMasters/slideMaster1.xml', '<p:sldMaster/>');
  zip.file('ppt/slides/slide1.xml', '<p:sld>first</p:sld>');
  zip.file('ppt/slides/slide2.xml', '<p:sld>second</p:sld>');
  return zip.generateAsync({ type: 'arraybuffer' });
};

describe('sanitizePptxForPreview', () => {
  test('剔除指向不存在 part 的幽灵 Override 声明，其余内容原样保留', async () => {
    const content = await buildPptxgenjsStyleDeck();

    const sanitized = await sanitizePptxForPreview(content);

    expect(sanitized).not.toBe(content);
    const zip = await JSZip.loadAsync(sanitized);
    const contentTypes = await zip.file('[Content_Types].xml')!.async('text');

    expect(contentTypes).toContain('/ppt/slideMasters/slideMaster1.xml');
    expect(contentTypes).toContain('/ppt/slides/slide1.xml');
    expect(contentTypes).toContain('/ppt/slides/slide2.xml');
    expect(contentTypes).not.toContain('slideMaster2.xml');
    // slide 内容不被 sanitize 触碰
    expect(await zip.file('ppt/slides/slide1.xml')!.async('text'))
      .toBe('<p:sld>first</p:sld>');
    expect(await zip.file('ppt/slides/slide2.xml')!.async('text'))
      .toBe('<p:sld>second</p:sld>');
    expect(await zip.file('ppt/slideMasters/slideMaster1.xml')!.async('text'))
      .toBe('<p:sldMaster/>');
  });

  test('声明与实际一致时返回同一引用（快路径不重打包）', async () => {
    const zip = new JSZip();
    zip.file(
      '[Content_Types].xml',
      '<Types><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>',
    );
    zip.file('ppt/slides/slide1.xml', '<p:sld/>');
    const content = await zip.generateAsync({ type: 'arraybuffer' });

    await expect(sanitizePptxForPreview(content)).resolves.toBe(content);
  });

  test('非 zip 内容原样返回，交给 pptx-preview 报解析错误', async () => {
    const content = new ArrayBuffer(8);
    await expect(sanitizePptxForPreview(content)).resolves.toBe(content);
  });

  test('真实失败样本：北京天气_2026-09-16.pptx 修后 pptx-preview 可读出 slides', async () => {
    const { promises: fs } = await import('node:fs');
    const samplePath = 'C:/Users/cy599/AppData/Roaming/NextWorkDev/'
      + 'openclaw-8.1/state/workspace-main/北京天气_2026-09-16.pptx';
    try {
      await fs.access(samplePath);
    } catch {
      // 样本文件不存在（机器/路径变化）时跳过，不阻塞 CI
      return;
    }
    const content = await fs.readFile(samplePath);

    const sanitized = await sanitizePptxForPreview(
      content.buffer.slice(
        content.byteOffset,
        content.byteOffset + content.byteLength,
      ) as ArrayBuffer,
    );

    const zip = await JSZip.loadAsync(sanitized);
    const contentTypes = await zip.file('[Content_Types].xml')!.async('text');
    expect(contentTypes).not.toContain('slideMaster2.xml');
    expect(contentTypes).toContain('/ppt/slides/slide4.xml');
    // 复刻 pptx-preview _loadContentTypes 的 slideMaster→slides 遍历：
    // 修后所有被声明的 part 都能读出，slides 循环得以执行到底
    const declaredParts = [...contentTypes.matchAll(/PartName="([^"]+)"/g)]
      .map(match => match[1]);
    for (const partName of declaredParts) {
      const entry = zip.files[partName.slice(1)] as JSZip.JSZipObject | undefined;
      expect(entry, `part ${partName} 应存在`).toBeDefined();
      if (entry && !entry.dir) await entry.async('text');
    }
  });
});
