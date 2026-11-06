import fs from 'fs';
import JSZip from 'jszip';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  cleanMarkdown,
  cleanPdfText,
  docxText,
  extractText,
  fileExt,
  formatG4,
  isTextExtractable,
  notebookText,
  pdfText,
  readDocumentDateSync,
  sliceCodePoints,
} from './textExtract';

const tmpDirs: string[] = [];

function tmpFile(name: string, content: string | Buffer): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-classify-text-'));
  tmpDirs.push(dir);
  const p = path.join(dir, name);
  fs.writeFileSync(p, content);
  return p;
}

afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const HELVETICA = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';

/** Hand-written PDF, one content stream per page, all pages sharing font F1; xref offsets computed. */
function buildPdf(pageStreams: string[], font = HELVETICA): Buffer {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pageStreams.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] /Count ${pageStreams.length} >>`,
    font,
  ];
  pageStreams.forEach((stream, i) => {
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`);
    objs.push(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
  });
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefAt = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

const textOp = (s: string): string => `BT /F1 12 Tf 20 100 Td (${s}) Tj ET`;

const DINGTALK_HEADER = '> 钉钉原文：https://alidocs.dingtalk.com/i/nodes/abc  最后更新：2024-03-05 10:20\n';

describe('fileExt / isTextExtractable', () => {
  test('lower-cases the extension like Path.suffix', () => {
    expect(fileExt('/a/b/Report.MD')).toBe('md');
    expect(fileExt('archive.tar.gz')).toBe('gz');
    expect(fileExt('.env')).toBe('');
    expect(fileExt('noext')).toBe('');
    expect(fileExt('trailing.')).toBe('');
  });

  test('accepts only supported formats', () => {
    for (const name of [
      'a.md', 'a.markdown', 'a.txt', 'a.csv', 'a.json', 'a.docx', 'a.doc', 'a.xlsx', 'a.xls', 'a.pptx', 'a.pdf', 'a.ipynb',
    ]) {
      expect(isTextExtractable(name)).toBe(true);
    }
    expect(isTextExtractable('A.PDF')).toBe(true);
    expect(isTextExtractable('a.png')).toBe(false);
    expect(isTextExtractable('a.zip')).toBe(false);
  });
});

describe('extractText: plain-text formats', () => {
  test('md is cleaned like the prototype _clean_md', async () => {
    const p = tmpFile('note.md', '# 标题\n\n![图](a.png)正文 **加粗** [链接文字](https://x.com/a?b=1)\n\n\n  第二段 &amp; 结束\n');
    const r = await extractText(p);
    // Same regexes as Python: the blank-line collapse leaves the leading space of the next line
    expect(r.text).toBe('# 标题\n正文 加粗 链接文字\n 第二段 & 结束');
    expect(r.mtimeOverride).toBeUndefined();
  });

  test('txt goes through the same markdown clean-up', async () => {
    const p = tmpFile('memo.txt', '第一行 **重点**\n\n\n第二行');
    expect((await extractText(p)).text).toBe('第一行 重点\n第二行');
  });

  test('csv and json keep their raw text, only whitespace is normalised', async () => {
    const csv = tmpFile('table.csv', '名称,**数量**\n苹果,3\n\n\n梨,4\n');
    expect((await extractText(csv)).text).toBe('名称,**数量**\n苹果,3\n梨,4');
    const json = tmpFile('data.json', '{\n  "a":   [1, 2],\n\n  "b": "<x>"\n}\n');
    expect((await extractText(json)).text).toBe('{\n "a": [1, 2],\n "b": "<x>"\n}');
  });

  test('truncates by code points, not UTF-16 units', async () => {
    const p = tmpFile('emoji.md', '😀'.repeat(10));
    const r = await extractText(p, 3);
    expect(r.text).toBe('😀😀😀');
    expect(sliceCodePoints('a😀b', 2)).toBe('a😀');
  });

  test('unsupported and missing files return an empty excerpt instead of throwing', async () => {
    expect(await extractText(tmpFile('pic.png', 'binary'))).toEqual({ text: '' });
    expect(await extractText(path.join(os.tmpdir(), 'does-not-exist-doc-classify.md'))).toEqual({ text: '' });
  });
});

describe('DingTalk export header', () => {
  test('md: the header date becomes mtimeOverride and the header line is dropped', async () => {
    const p = tmpFile('导出.md', `${DINGTALK_HEADER}\n正文第一段\n`);
    const r = await extractText(p);
    expect(r.text).toBe('正文第一段');
    expect(r.mtimeOverride?.getTime()).toBe(new Date(2024, 2, 5).getTime());
  });

  test('a UTF-8 BOM before the header is ignored', async () => {
    const p = tmpFile('bom.md', `\uFEFF${DINGTALK_HEADER}正文`);
    expect((await extractText(p)).mtimeOverride?.getTime()).toBe(new Date(2024, 2, 5).getTime());
    expect(readDocumentDateSync(p)?.getTime()).toBe(new Date(2024, 2, 5).getTime());
  });

  test('csv and json exports carry the header too', async () => {
    const p = tmpFile('表.csv', `${DINGTALK_HEADER}a,b\n1,2\n`);
    const r = await extractText(p);
    expect(r.text).toBe('a,b\n1,2');
    expect(r.mtimeOverride?.getTime()).toBe(new Date(2024, 2, 5).getTime());
  });

  test('the header only counts on the first line', async () => {
    const p = tmpFile('later.md', `前言\n${DINGTALK_HEADER}正文`);
    expect((await extractText(p)).mtimeOverride).toBeUndefined();
    expect(readDocumentDateSync(p)).toBeNull();
  });

  test('readDocumentDateSync agrees with extractText and reads only the head of the file', async () => {
    const big = `${DINGTALK_HEADER}${'很长的正文。'.repeat(200_000)}`;
    const p = tmpFile('big.md', big);
    const sync = readDocumentDateSync(p);
    expect(sync?.getTime()).toBe((await extractText(p)).mtimeOverride?.getTime());
  });

  test('readDocumentDateSync returns null without a header, for other formats and for missing files', () => {
    expect(readDocumentDateSync(tmpFile('plain.md', '没有导出头'))).toBeNull();
    expect(readDocumentDateSync(tmpFile('x.docx', DINGTALK_HEADER))).toBeNull();
    expect(readDocumentDateSync(path.join(os.tmpdir(), 'missing-doc-classify.md'))).toBeNull();
  });
});

describe('other readers', () => {
  test('docx: paragraphs and table rows in order, repeated merged cells kept once', async () => {
    const zip = new JSZip();
    zip.file('word/document.xml', [
      '<?xml version="1.0"?><w:document><w:body>',
      '<w:p><w:r><w:t>第一段</w:t></w:r><w:r><w:tab/><w:t>&amp;续</w:t></w:r></w:p>',
      '<w:tbl><w:tr>',
      '<w:tc><w:p><w:r><w:t>甲</w:t></w:r></w:p></w:tc>',
      '<w:tc><w:p><w:r><w:t>甲</w:t></w:r></w:p></w:tc>',
      '<w:tc><w:p><w:r><w:t>乙</w:t></w:r></w:p></w:tc>',
      '</w:tr></w:tbl>',
      '<w:p/>',
      '</w:body></w:document>',
    ].join(''));
    const buf = await zip.generateAsync({ type: 'nodebuffer' });
    expect(await docxText(buf)).toBe('第一段\t&续\n甲 | 乙');
    expect((await extractText(tmpFile('a.docx', buf))).text).toBe('第一段 &续\n甲 | 乙');
  });

  test('formatG4 prints like Python "%.4g"', () => {
    expect(formatG4(3.14159)).toBe('3.142');
    expect(formatG4(12345.6)).toBe('1.235e+04');
    expect(formatG4(0.0001234)).toBe('0.0001234');
    expect(formatG4(0.00001234)).toBe('1.234e-05');
    expect(formatG4(2.5)).toBe('2.5');
  });

  test('cleanMarkdown strips markdown escapes and HTML tags', () => {
    expect(cleanMarkdown('a\\_b <span>c</span> &lt;d&gt;')).toBe('a_b c <d>');
  });
});

describe('ipynb', () => {
  test('nbformat 4: markdown and code cells in order, list sources joined, outputs and raw cells dropped', async () => {
    const nb = {
      nbformat: 4,
      nbformat_minor: 5,
      metadata: {},
      cells: [
        { cell_type: 'markdown', metadata: {}, source: ['# 模型微调\n', '\n', '**LoRA** 实验 ![loss](data:image/png;base64,AAAA)\n'] },
        {
          cell_type: 'code', metadata: {}, execution_count: 1, source: ['import torch\n', 'print(1)'],
          outputs: [{ output_type: 'stream', name: 'stdout', text: ['输出不要\n'] }],
        },
        { cell_type: 'raw', metadata: {}, source: 'raw 不要' },
        { cell_type: 'code', metadata: {}, source: '', outputs: [] },
        { cell_type: 'markdown', metadata: {}, source: '结论' },
      ],
    };
    const raw = JSON.stringify(nb);
    expect(notebookText(raw)).toBe('# 模型微调\nLoRA 实验\n\nimport torch\nprint(1)\n\n结论');
    expect((await extractText(tmpFile('train.ipynb', raw))).text).toBe('# 模型微调\nLoRA 实验\nimport torch\nprint(1)\n结论');
  });

  test('nbformat 3: cells nested in worksheets, code read from input', () => {
    const nb = {
      nbformat: 3,
      worksheets: [
        { cells: [{ cell_type: 'heading', level: 1, source: ['数据清洗'] }, { cell_type: 'code', input: ['df = load()\n', 'df.head()'], outputs: [] }] },
        { cells: [{ cell_type: 'markdown', source: '第二页' }] },
      ],
    };
    expect(notebookText(JSON.stringify(nb))).toBe('数据清洗\n\ndf = load()\ndf.head()\n\n第二页');
  });

  test('broken JSON or a JSON file without cells gives an empty excerpt', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(await extractText(tmpFile('broken.ipynb', '{"cells": [ {"cell_type": "code",'))).toEqual({ text: '' });
    expect(await extractText(tmpFile('other.ipynb', '{"hello": 1}'))).toEqual({ text: '' });
    expect(notebookText('null')).toBe('');
  });
});

describe('pdf', () => {
  test('reads the text layer of a hand-written PDF, one line per text line', async () => {
    const pdf = buildPdf([`BT /F1 12 Tf 20 100 Td (Hello PDF world) Tj 0 -20 Td (Second line) Tj ET`]);
    expect((await extractText(tmpFile('hello.pdf', pdf))).text).toBe('Hello PDF world\nSecond line');
  });

  test('stops at the first page that fills the excerpt and never reads past page 20', async () => {
    const pages = Array.from({ length: 25 }, (_, i) => textOp(`Page${i + 1} text`));
    const pdf = buildPdf(pages);
    expect(await pdfText(new Uint8Array(pdf), 5)).toBe('Page1 text');
    const all = await pdfText(new Uint8Array(pdf));
    expect(all).toContain('Page20 text');
    expect(all).not.toContain('Page21');
  });

  test('CJK text through a predefined CMap needs the bundled cmaps', async () => {
    const font = [
      '<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [',
      '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light',
      ' /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 2 >>',
      ' /FontDescriptor << /Type /FontDescriptor /FontName /STSong-Light /Flags 6 /FontBBox [0 -200 1000 900]',
      ' /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 880 /StemV 93 >> >>] >>',
    ].join('');
    const pdf = buildPdf(['BT /F1 12 Tf 20 100 Td <4E2D658765876863> Tj ET'], font);
    expect((await extractText(tmpFile('中文.pdf', pdf))).text).toBe('中文文档');
  });

  test('cleanPdfText turns control-character spaces into spaces and folds Kangxi radicals', () => {
    expect(cleanPdfText('Naive\u0001RAG\u0001\n⼀、检索增强⽣成')).toBe('Naive RAG \n一、检索增强生成');
  });

  test('a broken PDF logs one warning and falls back to an empty excerpt', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(await extractText(tmpFile('broken.pdf', 'not a pdf at all'))).toEqual({ text: '' });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toMatch(/^\[DocClassify\] pdf text extraction failed.*broken\.pdf/);
  });
});
