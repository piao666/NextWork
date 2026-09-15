import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

import * as xmldom from '@xmldom/xmldom';

// pptxFix runs in the renderer (Chromium), where DOMParser / XMLSerializer are
// built-in. Vitest runs in node, so polyfill from @xmldom/xmldom — the fix
// functions look the globals up lazily, so assigning at module scope is enough.
(globalThis as unknown as Record<string, unknown>).DOMParser = xmldom.DOMParser;
(globalThis as unknown as Record<string, unknown>).XMLSerializer = xmldom.XMLSerializer;

import { fixPptxData } from './pptxFix';

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
<Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
<Override PartName="/ppt/charts/chart1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>
</Types>`;

const PRESENTATION = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>`;

// Mirrors what html2pptx / AI PPT builders emit: a <c:chart> shape whose
// chartN.xml part is never embedded (北京本周天气预报.pptx bug).
const SLIDE_WITH_CHART = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
<p:cSld><p:spTree>
<p:graphicFrame>
<p:nvGraphicFramePr><p:cNvPr id="2" name="Chart 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
<p:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></p:xfrm>
<p:graphic><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rId1" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"/></a:graphicData></a:graphic></p:graphic>
</p:graphicFrame>
<p:sp><p:nvSpPr><p:cNvPr id="1" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Beijing weather</a:t></a:r></a:p></p:txBody></p:sp>
</p:spTree></p:cSld></p:sld>`;

const SLIDE_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="/ppt/charts/chart1.xml"/>
<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
</Relationships>`;

async function buildPptx(options: { includeChartPart?: boolean }): Promise<ArrayBuffer> {
  const JSZip = (await import('jszip')).default;
  const zip = new JSZip();
  zip.file('[Content_Types].xml', CONTENT_TYPES);
  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>`);
  zip.file('ppt/presentation.xml', PRESENTATION);
  zip.file('ppt/slides/slide1.xml', SLIDE_WITH_CHART);
  zip.file('ppt/slides/_rels/slide1.xml.rels', SLIDE_RELS);
  if (options.includeChartPart) {
    zip.file(
      'ppt/charts/chart1.xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea/></c:chart></c:chartSpace>`,
    );
  }

  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
}

async function readZipText(fixed: ArrayBuffer, path: string): Promise<string> {
  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(fixed);
  return (await zip.file(path)!.async('string')).replace(/^\s*\S+\?>\s*/, '');
}

describe('pptxFix - dangling chart frames', () => {
  test('removes a graphic frame whose chart part is missing', async () => {
    const fixed = await fixPptxData(await buildPptx({ includeChartPart: false }));

    const slide = await readZipText(fixed, 'ppt/slides/slide1.xml');
    expect(slide).not.toContain('c:chart');
    expect(slide).not.toContain('p:graphicFrame');
    // The title text survives the frame removal.
    expect(slide).toContain('Beijing weather');

    const rels = await readZipText(fixed, 'ppt/slides/_rels/slide1.xml.rels');
    expect(rels).not.toContain('rId1');
    // Non-chart relationships are kept.
    expect(rels).toContain('slideLayout1');

    const ct = await readZipText(fixed, '[Content_Types].xml');
    // The Override for the missing part is dropped too.
    expect(ct).not.toContain('chart1.xml');
  });

  test('leaves chart frames alone when the chart part exists', async () => {
    const fixed = await fixPptxData(await buildPptx({ includeChartPart: true }));

    const slide = await readZipText(fixed, 'ppt/slides/slide1.xml');
    expect(slide).toContain('c:chart');
    expect(slide).toContain('p:graphicFrame');

    const ct = await readZipText(fixed, '[Content_Types].xml');
    expect(ct).toContain('chart1.xml');
  });

  test('fixes the real broken generated pptx referenced in the bug report (when present)', async () => {
    const realFile = 'C:\\Users\\cy599\\Downloads\\download (7)\\北京本周天气预报.pptx';
    if (!existsSync(realFile)) return;

    const source = readFileSync(realFile);
    const arrayBuffer = source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength) as ArrayBuffer;
    const fixed = await fixPptxData(arrayBuffer);

    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(fixed);
    const sourceZip = await JSZip.loadAsync(source);
    const slideNames = (archive: InstanceType<typeof JSZip>) =>
      Object.keys(archive.files).filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name)).sort();

    // 这份真实文件现在的形态是纯文本天气卡片：ppt/charts 只有空目录、各 slide
    // 都没有 <c:chart>，所以能验的不是"图表帧存活"，而是"真实的已生成文件过一遍
    // 修复后结构零改动"——slide 集合不丢、每个 slide 的 XML 逐字节保持原样。
    // （原来的 `zip.file('ppt/charts/chartN.xml')` + toBeDefined() 是恒真断言：
    // JSZip 对缺失条目返回 null，null 也是 defined。）
    expect(slideNames(zip)).toEqual(slideNames(sourceZip));
    expect(slideNames(zip).length).toBeGreaterThan(0);
    for (const name of slideNames(sourceZip)) {
      expect(await zip.file(name)!.async('string'))
        .toBe(await sourceZip.file(name)!.async('string'));
    }
    expect(zip.file('ppt/presentation.xml')).toBeDefined();
  });
});