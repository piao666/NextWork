import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import JSZip from 'jszip';
import { afterEach, describe, expect, test } from 'vitest';
import * as XLSX from 'xlsx';

import { DistillationErrorCode, DistillationLimits } from '../../shared/agentDistillation/contracts';
import { parseDocument, validateZipBudget } from './documentParser';

const roots: string[] = [];

function pdfData(content: string): Buffer {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
  ];
  let text = '%PDF-1.4\n';
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(text));
    text += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(text);
  text += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(text);
}
function file(name: string, content: Buffer | string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'distillation-test-parser-'));
  roots.push(root);
  const result = path.join(root, name);
  fs.writeFileSync(result, content);
  return result;
}
afterEach(() => {
  for (const root of roots.splice(0)) {
    if (!path.resolve(root).startsWith(path.join(os.tmpdir(), 'distillation-test-parser-'))) throw new Error('Unsafe test directory');
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe('bounded local document parsing', () => {
  test('reads searchable PDF and reports non-text graphics as requiring OCR', async () => {
    const searchable = await parseDocument(file('text.pdf', pdfData('BT /F1 12 Tf 20 40 Td (Approval required) Tj ET')));
    expect(searchable.blocks[0]).toMatchObject({ locator: 'page 1', text: 'Approval required' });
    expect((await parseDocument(file('blank.pdf', pdfData('')))).blocks).toEqual([]);
    await expect(parseDocument(file('graphic.pdf', pdfData('0 0 50 50 re f')))).rejects.toMatchObject({ code: DistillationErrorCode.OcrRequired });
  });

  test('validates image dimensions before decoding large images in the main process', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64');
    expect(await parseDocument(file('pixel.png', png))).toMatchObject({ image: true });
    png.writeUInt32BE(100000, 16);
    await expect(parseDocument(file('huge.png', png))).rejects.toMatchObject({ code: DistillationErrorCode.TooLarge });
  });
  test('preserves text, negation, units and paragraph locations', async () => {
    const parsed = await parseDocument(file('source.md', '超过7天必须审批。\n\n不表示7天内可自动退款。'));
    expect(parsed.blocks).toHaveLength(2);
    expect(parsed.blocks[1]).toMatchObject({ locator: 'paragraph 2', text: '不表示7天内可自动退款。' });
    expect((await parseDocument(file('empty.txt', ''))).blocks).toHaveLength(0);
    expect((await parseDocument(file('utf16.txt', Buffer.concat([Buffer.from([255, 254]), Buffer.from('审批', 'utf16le')])))).blocks[0].text).toBe('审批');
  });

  test('preserves spreadsheet sheet/row provenance and does not evaluate formulas', async () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['条件', '规则'], ['超过7天', '人工审批']]), '售后规则');
    const parsed = await parseDocument(file('table.xlsx', XLSX.write(workbook, { bookType: 'xlsx', type: 'buffer' })));
    expect(parsed.blocks[1]).toMatchObject({ locator: '售后规则!2' });
    expect(parsed.blocks[1].text).toContain('人工审批');
    expect((await parseDocument(file('table.csv', 'condition,rule\n7days,approval'))).blocks).toHaveLength(2);
  });

  test.each(['docx', 'pptx'])('reads %s text without launching office applications', async extension => {
    const archive = new JSZip();
    archive.file(extension === 'docx' ? 'word/document.xml' : 'ppt/slides/slide1.xml', extension === 'docx'
      ? '<w:document xmlns:w="urn:test"><w:body><w:p><w:r><w:t>不得自动退款</w:t></w:r></w:p></w:body></w:document>'
      : '<p:sld xmlns:p="urn:test" xmlns:a="urn:test"><a:p><a:r><a:t>不得自动退款</a:t></a:r></a:p></p:sld>');
    const parsed = await parseDocument(file(`source.${extension}`, await archive.generateAsync({ type: 'nodebuffer' })));
    expect(parsed.blocks[0].text).toBe('不得自动退款');
  });

  test('rejects unsupported, corrupt and oversized containers', async () => {
    await expect(parseDocument(file('script.exe', 'no'))).rejects.toMatchObject({ code: DistillationErrorCode.Unsupported });
    await expect(parseDocument(file('fake.png', 'not an image'))).rejects.toMatchObject({ code: DistillationErrorCode.ParseFailed });
    expect(() => validateZipBudget(Buffer.from('broken'))).toThrow();
    const archive = new JSZip().file('huge.txt', 'text');
    const data = await archive.generateAsync({ type: 'nodebuffer' });
    const central = data.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    data.writeUInt32LE(DistillationLimits.ExpandedBytes + 1, central + 24);
    expect(() => validateZipBudget(data)).toThrow();
  });
});
