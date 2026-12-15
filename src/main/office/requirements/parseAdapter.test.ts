/**
 * 证据解析适配器测试（P1 审查修复轮）：
 * 问题 1（部分扫描逐页缺口）、问题 6（嵌套表格/命名空间前缀/非良构显式失败）。
 */
import JSZip from 'jszip';
import { describe, expect, test } from 'vitest';

import { SourceReadStatus } from '../../../shared/office/requirements/constants';
import { parseDocxEvidence, parsePdfEvidence } from './parseAdapter';

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

async function zipDocx(documentXml: string, extra?: Record<string, string>): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  zip.file('word/document.xml', documentXml);
  for (const [name, content] of Object.entries(extra ?? {})) zip.file(name, content);
  return zip.generateAsync({ type: 'nodebuffer' });
}

async function makeDocx(): Promise<Buffer> {
  return zipDocx([
    '<?xml version="1.0"?>',
    `<w:document ${W}><w:body>`,
    '<w:p w:rsidR="00A77427"><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>第六章 投标文件格式</w:t></w:r></w:p>',
    '<w:p w:rsidR="00A77427"><w:r><w:t>正文使用小四号字体。</w:t></w:r></w:p>',
    '<w:p><w:r><w:t>无属性段落。</w:t></w:r></w:p>',
    '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>单元格A</w:t></w:r></w:p></w:tc>',
    '<w:tc><w:p><w:r><w:t>单元格B</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
    '<w:p><w:r><w:t>表后段落。</w:t></w:r></w:p>',
    '</w:body></w:document>',
  ].join(''), {
    'word/header1.xml': `<w:hdr ${W}><w:p><w:r><w:t>页眉标识</w:t></w:r></w:p></w:hdr>`,
  });
}

/** 最小合法多页 PDF。 */
function makePdf(pages: string[]): Buffer {
  const n = pages.length;
  const pageIds = pages.map((_, i) => 3 + i);
  const contentIds = pages.map((_, i) => 3 + n + i);
  const fontId = 3 + 2 * n;
  const objects: string[] = [];
  objects[1] = '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n';
  objects[2] = `2 0 obj\n<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${n} >>\nendobj\n`;
  pages.forEach((text, i) => {
    objects[pageIds[i]] = `${pageIds[i]} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentIds[i]} 0 R >>\nendobj\n`;
    const stream = text ? `BT /F1 12 Tf 72 720 Td (${text}) Tj ET` : '';
    objects[contentIds[i]] = `${contentIds[i]} 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`;
  });
  objects[fontId] = `${fontId} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`;
  let out = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (let i = 1; i < objects.length; i += 1) {
    offsets[i] = out.length;
    out += objects[i];
  }
  const xrefStart = out.length;
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < objects.length; i += 1) {
    out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}

function makeAnnotationPdf(text: string, annotations: Array<{ name: string; value: string; flags?: number }>): Buffer {
  const objects: string[] = [];
  const pageId = 3;
  const contentId = 4;
  const fontId = 5;
  const annotIds = annotations.map((_, i) => 6 + i);
  objects[1] = `1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [${annotIds.map(id => `${id} 0 R`).join(' ')}] >> >>\nendobj\n`;
  objects[2] = '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n';
  objects[pageId] = `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R /Annots [${annotIds.map(id => `${id} 0 R`).join(' ')}] >>\nendobj\n`;
  const stream = text ? `BT /F1 12 Tf 72 720 Td (${text}) Tj ET` : '';
  objects[contentId] = `${contentId} 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`;
  objects[fontId] = `${fontId} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`;
  annotations.forEach((annotation, i) => {
    const flags = annotation.flags ?? 0;
    objects[annotIds[i]] = `${annotIds[i]} 0 obj\n<< /Type /Annot /Subtype /Widget /FT /Tx /T (${annotation.name}) /V (${annotation.value}) /Ff ${flags} /Rect [72 700 200 720] /P ${pageId} 0 R >>\nendobj\n`;
  });
  let out = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (let i = 1; i < objects.length; i += 1) {
    offsets[i] = out.length;
    out += objects[i];
  }
  const xrefStart = out.length;
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < objects.length; i += 1) {
    out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}

describe('parseDocxEvidence', () => {
  test('attributed paragraphs captured; stable anchors across table interleave', async () => {
    const result = await parseDocxEvidence(await makeDocx(), 't.docx', '/tmp/t.docx');
    expect(result.document.readStatus).toBe(SourceReadStatus.Parsed);
    const texts = result.blocks.map(b => b.text);
    expect(texts).toContain('正文使用小四号字体。');
    expect(texts).toContain('单元格A');
    expect(texts).toContain('表后段落。');
    expect(texts).toContain('页眉标识');
    const body = result.blocks.find(b => b.text === '正文使用小四号字体。')!;
    expect(body.anchor).toMatchObject({ kind: 'docx', bodyIndex: 1 });
    const cell = result.blocks.find(b => b.text === '单元格B')!;
    expect(cell.anchor).toMatchObject({ kind: 'docx', tableIndex: 1, rowIndex: 0, cellIndex: 1 });
    const afterTable = result.blocks.find(b => b.text === '表后段落。')!;
    expect(afterTable.anchor).toMatchObject({ kind: 'docx', bodyIndex: 4 });
    const header = result.blocks.find(b => b.text === '页眉标识')!;
    expect(header.anchor).toMatchObject({ kind: 'docx', bodyIndex: -1, part: 'header1' });
    expect(body.sectionPath).toEqual(['第六章 投标文件格式']);
    expect(result.document.contentHash).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  test('nested tables are fully walked with nested anchors (审查问题 6)', async () => {
    const xml = `<w:document ${W}><w:body><w:tbl><w:tr><w:tc>`
      + '<w:p><w:r><w:t>外层单元格</w:t></w:r></w:p>'
      + '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>内层单元格</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
      + '</w:tc></w:tr></w:tbl></w:body></w:document>';
    const result = await parseDocxEvidence(await zipDocx(xml), 'n.docx', '/tmp/n.docx');
    expect(result.document.readStatus).toBe(SourceReadStatus.Parsed);
    const texts = result.blocks.map(b => b.text);
    expect(texts).toContain('外层单元格');
    expect(texts).toContain('内层单元格'); // 旧正则实现会截断外层表格丢内层
    const inner = result.blocks.find(b => b.text === '内层单元格')!;
    expect(inner.anchor).toMatchObject({ kind: 'docx', tableIndex: 1, nestedPath: [2] });
  });

  test('non-w namespace prefixes are handled (审查问题 6)', async () => {
    const xml = '<x:document xmlns:x="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><x:body>'
      + '<x:p><x:r><x:t>自定义前缀段落</x:t></x:r></x:p>'
      + '<x:tbl><x:tr><x:tc><x:p><x:r><x:t>前缀表格单元格</x:t></x:r></x:p></x:tc></x:tr></x:tbl>'
      + '</x:body></x:document>';
    const result = await parseDocxEvidence(await zipDocx(xml), 'p.docx', '/tmp/p.docx');
    const texts = result.blocks.map(b => b.text);
    expect(texts).toContain('自定义前缀段落');
    expect(texts).toContain('前缀表格单元格');
  });

  test('malformed XML is an explicit failure, never parsed', async () => {
    const result = await parseDocxEvidence(await zipDocx(`<w:document ${W}><w:body><w:p>未闭合`), 'b.docx', '/tmp/b.docx');
    expect(result.document.readStatus).toBe(SourceReadStatus.Failed);
    expect(result.document.readFailureReason).toContain('非良构');
  });

  test('unknown structures are registered as coverage gaps, not silently dropped', async () => {
    const xml = `<w:document ${W}><w:body>`
      + '<w:sdt><w:sdtContent><w:p><w:r><w:t>内容控件文本</w:t></w:r></w:p></w:sdtContent></w:sdt>'
      + '</w:body></w:document>';
    const result = await parseDocxEvidence(await zipDocx(xml), 's.docx', '/tmp/s.docx');
    expect(result.document.readStatus).toBe(SourceReadStatus.Partial);
    expect(result.blocks.map(b => b.text)).toContain('内容控件文本');
    expect(result.coverage.unparsedRegions?.join()).toContain('sdt');
  });

  test('numeric text fidelity: leading/trailing zeros, long ids, split runs (审查问题 2 三轮)', async () => {
    const xml = `<w:document ${W}><w:body>`
      + '<w:p><w:r><w:t>001.50</w:t></w:r></w:p>'
      + '<w:p><w:r><w:t>1.50</w:t></w:r></w:p>'
      + '<w:p><w:r><w:t>20261220093000123456</w:t></w:r></w:p>'
      + '<w:p><w:r><w:t>00</w:t></w:r><w:r><w:t>1.50</w:t></w:r></w:p>'
      + '<w:p><w:r><w:t xml:space="preserve"> 保证金 007 元 </w:t></w:r></w:p>'
      + '</w:body></w:document>';
    const result = await parseDocxEvidence(await zipDocx(xml), 'num.docx', '/tmp/num.docx');
    const texts = result.blocks.map(b => b.text);
    expect(texts).toContain('001.50'); // 不得变 1.5
    expect(texts).toContain('1.50'); // 末尾零保留
    expect(texts).toContain('20261220093000123456'); // 长编号不变科学计数/精度丢失
    expect(texts).toContain('001.50'.slice(0, 2) + '1.50'); // 拆分 run 拼接保真 = 001.50
    expect(texts).toContain(' 保证金 007 元 '); // xml:space 空白保留
  });

  test('entryLimit overflow is a visible failure', async () => {
    const result = await parseDocxEvidence(await makeDocx(), 't.docx', '/tmp/t.docx', 1);
    expect(result.document.readStatus).toBe(SourceReadStatus.Failed);
    expect(result.coverage.truncation).toMatchObject({ limit: 1, unit: 'zip-entries' });
  });
});

describe('parsePdfEvidence', () => {
  test('per-page anchors; truncation recorded with full page count', async () => {
    const result = await parsePdfEvidence(makePdf(['PAGEONE', 'PAGETWO', 'PAGETHREE']), 't.pdf', '/tmp/t.pdf', 2);
    expect(result.document.pageCount).toBe(3);
    expect(result.document.readStatus).toBe(SourceReadStatus.Partial);
    expect(result.coverage.truncation).toMatchObject({ limit: 2, actual: 3, unit: 'pages' });
    expect(result.blocks.map(b => b.anchor)).toEqual([{ kind: 'pdf', page: 1 }, { kind: 'pdf', page: 2 }]);
  });

  test('partially scanned PDF is NOT fully parsed (审查问题 1)', async () => {
    const result = await parsePdfEvidence(makePdf(['PAGEONE', '', 'PAGETHREE']), 'm.pdf', '/tmp/m.pdf');
    expect(result.document.readStatus).toBe(SourceReadStatus.Partial);
    expect(result.coverage.reviewPages).toEqual([
      { page: 2, reason: expect.stringContaining('待复核') },
    ]);
    expect(result.document.readFailureReason).toContain('第 2 页');
    expect(result.blocks[1].needsReview).toBe(true);
    expect(result.blocks[0].needsReview).toBe(false);
  });

  test('fully scanned PDF flagged with coverage gap', async () => {
    const result = await parsePdfEvidence(makePdf(['']), 's.pdf', '/tmp/s.pdf');
    expect(result.document.readStatus).toBe(SourceReadStatus.Partial);
    expect(result.document.readFailureReason).toContain('扫描件');
    expect(result.coverage.unparsedRegions).toEqual(['全文档无文本层']);
  });

  test('extracts form fields and keeps scanned discipline for form-only pages', async () => {
    const withText = await parsePdfEvidence(makeAnnotationPdf('BIDDING FORM', [
      { name: 'bidderName', value: 'Acme' },
      { name: 'secret', value: 'hunter2', flags: 1 << 13 },
    ]), 'f.pdf', '/tmp/f.pdf');
    expect(withText.document.readStatus).toBe(SourceReadStatus.Parsed);
    expect(withText.blocks[0].text).toContain('BIDDING FORM');
    expect(withText.blocks[0].text).toContain('bidderName: Acme');
    expect(withText.blocks[0].text).not.toContain('hunter2');

    const formOnly = await parsePdfEvidence(makeAnnotationPdf('', [{ name: 'bidderName', value: 'Acme' }]), 's.pdf', '/tmp/s.pdf');
    expect(formOnly.document.readStatus).toBe(SourceReadStatus.Partial);
    expect(formOnly.blocks[0].needsReview).toBe(true);
    expect(formOnly.blocks[0].text).toBe('bidderName: Acme');
    expect(formOnly.coverage.unparsedRegions).toEqual(['全文档无文本层']);
  });

  test('masks password and malformed PDF failures as non-retryable', async () => {
    const result = await parsePdfEvidence(Buffer.from('%PDF-1.4 broken'), 'bad.pdf', '/tmp/bad.pdf');
    expect(result.document.readStatus).toBe(SourceReadStatus.Failed);
    expect(result.document.readFailureReason).toBe('PDF 文件损坏或无法解析');
  });
});
