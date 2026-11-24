/**
 * Plain-text excerpt extraction for document classification.
 *
 * Mirrors the prototype's loader (common.load_docs / _clean_md / _docx_text /
 * _xlsx_text / _doc_text): only the head of each document is needed, so every
 * reader stops early once it has collected enough text. PDF (pdf.js text layer)
 * and Jupyter notebooks are read the same way. Unsupported or broken files
 * return an empty string and are still classified by file name.
 */
import { execFile } from 'child_process';
import fs from 'fs';
import JSZip from 'jszip';
import path from 'path';
import * as XLSX from 'xlsx';

export const DOC_EXCERPT_CHARS = 2000;

export const DocClassifyTextExt = {
  Md: 'md',
  Markdown: 'markdown',
  Txt: 'txt',
  Csv: 'csv',
  Json: 'json',
  Docx: 'docx',
  Doc: 'doc',
  Xlsx: 'xlsx',
  Xls: 'xls',
  Pptx: 'pptx',
  Pdf: 'pdf',
  Ipynb: 'ipynb',
} as const;
export type DocClassifyTextExt = typeof DocClassifyTextExt[keyof typeof DocClassifyTextExt];

const SUPPORTED_EXTS = new Set<string>(Object.values(DocClassifyTextExt));

/** Formats read as plain text; a DingTalk export header can only appear in these. */
const PLAIN_TEXT_EXTS = new Set<string>([
  DocClassifyTextExt.Md,
  DocClassifyTextExt.Markdown,
  DocClassifyTextExt.Txt,
  DocClassifyTextExt.Csv,
  DocClassifyTextExt.Json,
]);

/** Bytes read from the top of a file when only the export header is needed. */
const HEADER_PROBE_BYTES = 16 * 1024;

export interface ExtractedText {
  /** Cleaned excerpt, at most `maxChars` code points. */
  text: string;
  /** Set when the file itself carries a more reliable "last updated" date. */
  mtimeOverride?: Date;
}

/** Lower-case extension without the dot, same rule as Python `Path.suffix`. */
export function fileExt(fileName: string): string {
  const base = path.basename(fileName);
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1).toLowerCase();
}

export function isTextExtractable(fileName: string): boolean {
  return SUPPORTED_EXTS.has(fileExt(fileName));
}

/** Truncate by code points (Python slicing semantics), not UTF-16 units. */
export function sliceCodePoints(s: string, n: number): string {
  let count = 0;
  let i = 0;
  while (i < s.length && count < n) {
    const cp = s.codePointAt(i) ?? 0;
    i += cp > 0xffff ? 2 : 1;
    count += 1;
  }
  return s.slice(0, i);
}

/** Final whitespace normalisation shared by every reader (load_docs tail). */
export function normalizeExcerpt(s: string, maxChars = DOC_EXCERPT_CHARS): string {
  const t = s
    .replace(/[ \t\u3000]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
  return sliceCodePoints(t, maxChars);
}

/** Markdown clean-up, same steps and order as the prototype's _clean_md. */
export function cleanMarkdown(input: string): string {
  let s = input;
  s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, '');
  s = s.replace(/\[([^\]]*)\]\(([^)]*)\)/g, (_m, text: string, href: string) => text || href);
  s = s.replace(/(https?:\/\/[^\s?)\]]+)\?\S*/g, '$1');
  s = s.replace(/<[^>]+>/g, '');
  s = s.split('**').join('').split(':::').join('');
  s = s.replace(/\\([\\`*_{}[\]()#+\-.!>|])/g, '$1');
  s = s.replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
  s = s.replace(/[ \t\u3000]+/g, ' ');
  s = s.replace(/\n\s*\n+/g, '\n');
  return s.trim();
}

/** DingTalk exports start with "> 钉钉原文：… 最后更新：YYYY-MM-DD"; use that date. */
const DINGTALK_HEADER_RE = /^\s*>\s*钉钉原文：\S*\s*最后更新：(\d{4})-(\d{2})-(\d{2})[^\n]*\n/;

/** Match the DingTalk export header at the top of a BOM-stripped body. The date is local midnight. */
function matchDingTalkHeader(body: string): { date: Date; length: number } | null {
  const m = DINGTALK_HEADER_RE.exec(body);
  if (!m) return null;
  return { date: new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])), length: m[0].length };
}

/**
 * The date written in a DingTalk export header, reading only the head of the file.
 * Same rule as extractText's mtimeOverride; null for other formats, files without
 * the header, or unreadable files. Never throws.
 */
export function readDocumentDateSync(filePath: string): Date | null {
  if (!PLAIN_TEXT_EXTS.has(fileExt(filePath))) return null;
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(HEADER_PROBE_BYTES);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const head = buf.subarray(0, n).toString('utf8').replace(/^\uFEFF/, '');
    return matchDingTalkHeader(head)?.date ?? null;
  } catch {
    return null;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

function readMarkdownLike(raw: string, ext: string): ExtractedText {
  let body = raw.replace(/^\uFEFF/, '');
  let mtimeOverride: Date | undefined;
  const header = matchDingTalkHeader(body);
  if (header) {
    mtimeOverride = header.date;
    body = body.slice(header.length);
  }
  const isMarkdown = ext === DocClassifyTextExt.Md || ext === DocClassifyTextExt.Markdown
    || ext === DocClassifyTextExt.Txt;
  return { text: isMarkdown ? cleanMarkdown(body) : body, mtimeOverride };
}

// ---------------------------------------------------------------- XML helpers

const decodeXml = (value: string): string => value.replace(
  /&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi,
  (entity, name: string) => {
    const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
    const key = name.toLowerCase();
    if (key in named) return named[key];
    const code = key.startsWith('#x') ? parseInt(key.slice(2), 16) : Number(key.slice(1));
    return Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  },
);

/**
 * Return the outer XML of direct children whose tag is in `names`.
 * Works on the inner XML of a parent element; nested elements of the same
 * name are kept inside their top-level parent.
 */
export function topLevelElements(xml: string, names: string[]): Array<{ name: string; xml: string }> {
  const wanted = new Set(names);
  const out: Array<{ name: string; xml: string }> = [];
  const tagRe = /<(\/?)([A-Za-z_][\w.:-]*)\b[^>]*?(\/?)>/g;
  let depth = 0;
  let start = -1;
  let current = '';
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(xml)) !== null) {
    const [whole, closing, name, selfClosing] = m;
    if (whole.startsWith('<?') || whole.startsWith('<!')) continue;
    if (closing) {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        out.push({ name: current, xml: xml.slice(start, m.index + whole.length) });
        start = -1;
      }
      continue;
    }
    if (depth === 0 && wanted.has(name)) {
      if (selfClosing) {
        out.push({ name, xml: whole });
        continue;
      }
      start = m.index;
      current = name;
    }
    if (!selfClosing) depth += 1;
  }
  return out;
}

function innerXml(elementXml: string): string {
  const open = elementXml.indexOf('>');
  const close = elementXml.lastIndexOf('</');
  if (open < 0 || close < 0 || close <= open) return '';
  return elementXml.slice(open + 1, close);
}

/** python-docx Paragraph.text: w:t runs, w:tab as \t, w:br / w:cr as \n. */
function wordParagraphText(pXml: string): string {
  const re = /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br\b[^>]*\/>|<w:cr\/>/g;
  let out = '';
  let m: RegExpExecArray | null;
  while ((m = re.exec(pXml)) !== null) {
    if (m[1] !== undefined) out += decodeXml(m[1]);
    else if (m[0].startsWith('<w:tab')) out += '\t';
    else out += '\n';
  }
  return out;
}

function wordTableText(tblXml: string): string {
  const rows: string[] = [];
  for (const tr of topLevelElements(innerXml(tblXml), ['w:tr'])) {
    const cells: string[] = [];
    for (const tc of topLevelElements(innerXml(tr.xml), ['w:tc'])) {
      const ct = topLevelElements(innerXml(tc.xml), ['w:p'])
        .map((p) => wordParagraphText(p.xml))
        .join('\n')
        .trim();
      if (ct && (cells.length === 0 || cells[cells.length - 1] !== ct)) cells.push(ct);
    }
    if (cells.length > 0) rows.push(cells.join(' | '));
  }
  return rows.join('\n');
}

export async function docxText(buf: Buffer, maxChars = DOC_EXCERPT_CHARS): Promise<string> {
  const zip = await JSZip.loadAsync(buf);
  const doc = zip.file('word/document.xml');
  if (!doc) return '';
  const xml = await doc.async('string');
  const bodyStart = xml.indexOf('<w:body');
  const bodyEnd = xml.lastIndexOf('</w:body>');
  if (bodyStart < 0 || bodyEnd < 0) return '';
  const body = innerXml(xml.slice(bodyStart, bodyEnd + '</w:body>'.length));
  const parts: string[] = [];
  let total = 0;
  for (const el of topLevelElements(body, ['w:p', 'w:tbl'])) {
    const t = el.name === 'w:p' ? wordParagraphText(el.xml).trim() : wordTableText(el.xml);
    if (!t) continue;
    parts.push(t);
    total += t.length;
    if (total > maxChars * 2) break;
  }
  return parts.join('\n');
}

export async function pptxText(buf: Buffer, maxChars = DOC_EXCERPT_CHARS): Promise<string> {
  const zip = await JSZip.loadAsync(buf);
  const slideNames = Object.keys(zip.files)
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => Number(a.match(/\d+/g)?.pop()) - Number(b.match(/\d+/g)?.pop()));
  const parts: string[] = [];
  let total = 0;
  for (const name of slideNames) {
    const xml = await zip.file(name)!.async('string');
    for (const p of xml.split(/<\/a:p>/)) {
      const t = Array.from(p.matchAll(/<a:t>([^<]*)<\/a:t>/g)).map((m) => decodeXml(m[1])).join('').trim();
      if (!t) continue;
      parts.push(t);
      total += t.length;
    }
    if (total > maxChars * 2) break;
  }
  return parts.join('\n');
}

// ---------------------------------------------------------------- spreadsheets

/** Python "%.4g" formatting. */
export function formatG4(v: number): string {
  if (!Number.isFinite(v)) return Number.isNaN(v) ? 'nan' : (v > 0 ? 'inf' : '-inf');
  if (v === 0) return Object.is(v, -0) ? '-0' : '0';
  const exp = Math.floor(Math.log10(Math.abs(Number(v.toPrecision(4)))));
  if (exp < -4 || exp >= 4) {
    const [mant, e] = v.toExponential(3).split('e');
    const m = mant.includes('.') ? mant.replace(/0+$/, '').replace(/\.$/, '') : mant;
    const en = Number(e);
    return `${m}e${en < 0 ? '-' : '+'}${String(Math.abs(en)).padStart(2, '0')}`;
  }
  const fixed = v.toFixed(Math.max(0, 3 - exp));
  return fixed.includes('.') ? fixed.replace(/0+$/, '').replace(/\.$/, '') : fixed;
}

const SHEET_MAX_ROWS = 200;

/**
 * Cell value as the prototype printed it: openpyxl gives int for integral
 * numbers and float otherwise, xlrd (legacy .xls) gives float for every number;
 * floats are printed with "%.4g". Error cells keep their text (e.g. "#REF!").
 */
/** openpyxl's is_date_format: first section, quoted text and [..] tags removed. */
export function isDateFormat(fmt: string | undefined): boolean {
  if (!fmt) return false;
  const first = fmt.split(';')[0].replace(/\[(?!hh?\]|mm?\]|ss?\])[^\]]*\]|"[^"]*"/g, '');
  return /(^|[^_\\])[dmhysDMHYS]/.test(first);
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** Excel serial date printed like Python str(datetime). */
function serialToDateString(v: number): string | null {
  const p = XLSX.SSF.parse_date_code(v);
  if (!p) return null;
  return `${p.y}-${pad2(p.m)}-${pad2(p.d)} ${pad2(p.H)}:${pad2(p.M)}:${pad2(p.S)}`;
}

function cellToString(cell: XLSX.CellObject | undefined, legacyXls: boolean): string | null {
  if (!cell) return null;
  if (cell.t === 'e') return cell.w ?? null;
  const v = cell.v;
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number' && !legacyXls && isDateFormat(typeof cell.z === 'string' ? cell.z : undefined)) {
    const ds = serialToDateString(v);
    if (ds) return ds;
  }
  if (typeof v === 'number') return !legacyXls && Number.isInteger(v) ? String(v) : formatG4(v);
  if (typeof v === 'boolean') return v ? 'True' : 'False';
  return String(v).trim();
}

function sheetRows(ws: XLSX.WorkSheet, legacyXls: boolean): string[][] {
  if (!ws['!ref']) return [];
  const range = XLSX.utils.decode_range(ws['!ref']);
  const lastRow = Math.min(range.e.r, SHEET_MAX_ROWS - 1);
  const rows: string[][] = [];
  for (let r = 0; r <= lastRow; r += 1) {
    const vals: string[] = [];
    for (let c = 0; c <= range.e.c; c += 1) {
      const s = cellToString(ws[XLSX.utils.encode_cell({ r, c })] as XLSX.CellObject | undefined, legacyXls);
      if (s !== null && s !== '') vals.push(s);
    }
    rows.push(vals);
  }
  return rows;
}

export function spreadsheetText(buf: Buffer, maxChars = DOC_EXCERPT_CHARS, legacyXls = false): string {
  const wb = XLSX.read(buf, { type: 'buffer', cellDates: false, cellNF: true, sheetRows: SHEET_MAX_ROWS });
  const names = wb.SheetNames;
  const out = [`工作表：${names.slice(0, 30).join('、')}`];
  let total = out[0].length;
  for (const sn of names) {
    out.push(`【${sn}】`);
    const ws = wb.Sheets[sn];
    if (!ws) continue;
    for (const vals of sheetRows(ws, legacyXls)) {
      if (vals.length === 0) continue;
      const line = vals.join(' | ');
      out.push(line);
      total += line.length;
      if (total > maxChars * 1.5) return out.join('\n');
    }
  }
  return out.join('\n');
}

// ---------------------------------------------------------------- legacy .doc

function legacyDocText(filePath: string): Promise<string> {
  if (process.platform !== 'darwin') return Promise.resolve('');
  return new Promise((resolve) => {
    execFile('textutil', ['-convert', 'txt', '-stdout', filePath], { timeout: 120_000, maxBuffer: 32 * 1024 * 1024 },
      (err, stdout) => {
        if (err) {
          resolve('');
          return;
        }
        let s = String(stdout);
        s = s.replace(/TOC \\[Oo] "[^"]*"( \\[A-Za-z])*/g, '');
        s = s.replace(/HYPERLINK \\[Ll] "[^"]*"/g, '');
        s = s.replace(/PAGEREF \S+ \\[Hh]/g, '');
        resolve(s);
      });
  });
}

// ---------------------------------------------------------------- PDF

/** Only the first pages are read; the excerpt is usually full well before this. */
const PDF_MAX_PAGES = 20;

type PdfJsModule = typeof import('pdfjs-dist');

let pdfjsModule: PdfJsModule | null = null;

/**
 * Load the pdf.js legacy build on first use (require(esm), Node >= 22.12).
 * The worker module is loaded here as well and exposed as globalThis.pdfjsWorker,
 * so pdf.js parses in-process with its WorkerMessageHandler instead of importing
 * pdf.worker.mjs by URL, which is fragile inside app.asar.
 */
function loadPdfJs(): PdfJsModule {
  if (pdfjsModule) return pdfjsModule;
  const worker = require('pdfjs-dist/legacy/build/pdf.worker.mjs') as { WorkerMessageHandler: unknown };
  (globalThis as typeof globalThis & { pdfjsWorker?: unknown }).pdfjsWorker = {
    WorkerMessageHandler: worker.WorkerMessageHandler,
  };
  pdfjsModule = require('pdfjs-dist/legacy/build/pdf.mjs') as PdfJsModule;
  return pdfjsModule;
}

/** pdf.js predefined CMaps, needed by CJK fonts that do not embed a ToUnicode map. */
function pdfjsCMapDir(): string | undefined {
  try {
    return path.join(path.dirname(require.resolve('pdfjs-dist/package.json')), 'cmaps') + path.sep;
  } catch {
    return undefined;
  }
}

/**
 * Text-layer artifacts seen in real PDFs: some fonts map the space glyph to a
 * control character (often U+0001), and some CJK fonts map common characters to
 * Kangxi radicals (U+2F00–U+2FD5, e.g. ⼀ for 一), which NFKC folds back.
 */
export function cleanPdfText(s: string): string {
  return s
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ')
    .replace(/[\u2f00-\u2fd5]/g, (c) => c.normalize('NFKC'));
}

/**
 * Text layer of the first pages of a PDF, one line per pdf.js end-of-line mark,
 * pages joined by a newline. Stops once the normalised excerpt is full.
 * Throws on encrypted or broken files; the document is always destroyed.
 */
export async function pdfText(data: Uint8Array, maxChars = DOC_EXCERPT_CHARS): Promise<string> {
  const pdfjs = loadPdfJs();
  const loadingTask = pdfjs.getDocument({
    data,
    isEvalSupported: false,
    cMapUrl: pdfjsCMapDir(),
    cMapPacked: true,
    verbosity: pdfjs.VerbosityLevel.ERRORS,
  });
  try {
    const doc = await loadingTask.promise;
    const pages: string[] = [];
    const lastPage = Math.min(doc.numPages, PDF_MAX_PAGES);
    for (let n = 1; n <= lastPage; n += 1) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      let pageText = '';
      for (const item of content.items) {
        if (!('str' in item)) continue;
        pageText += item.str;
        if (item.hasEOL) pageText += '\n';
      }
      pages.push(cleanPdfText(pageText));
      if (Array.from(normalizeExcerpt(pages.join('\n'), maxChars)).length >= maxChars) break;
    }
    return pages.join('\n');
  } finally {
    await loadingTask.destroy();
  }
}

/** Never throws: any failure is logged and the document is classified by file name. */
async function readPdfText(filePath: string, maxChars: number): Promise<string> {
  try {
    // pdf.js transfers the bytes to its worker side, so hand it a private copy
    const data = new Uint8Array(await fs.promises.readFile(filePath));
    return await pdfText(data, maxChars);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.warn(`[DocClassify] pdf text extraction failed, using file name only: ${path.basename(filePath)}: ${reason}`);
    return '';
  }
}

// ---------------------------------------------------------------- notebooks

/** Jupyter cell types whose text is kept; `heading` only exists in nbformat 3. */
const NotebookCellType = {
  Markdown: 'markdown',
  Heading: 'heading',
  Code: 'code',
} as const;

interface NotebookCell {
  cell_type?: unknown;
  source?: unknown;
  input?: unknown;
}

/** Cell text is a string or a list of lines that already end with "\n". */
function notebookSource(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.filter((s): s is string => typeof s === 'string').join('');
  return '';
}

/**
 * Markdown and code cells of a Jupyter notebook in order, a blank line between
 * cells; outputs and raw cells are left out. nbformat 4 keeps `cells` at the top
 * level; nbformat 3 nests them in `worksheets` and stores code in `input`.
 * Markdown cells get the same clean-up as .md files. Throws on invalid JSON.
 */
export function notebookText(raw: string, maxChars = DOC_EXCERPT_CHARS): string {
  const nb = JSON.parse(raw.replace(/^\uFEFF/, '')) as { cells?: unknown; worksheets?: unknown } | null;
  let cells: unknown[] = [];
  if (Array.isArray(nb?.cells)) {
    cells = nb.cells;
  } else if (Array.isArray(nb?.worksheets)) {
    cells = nb.worksheets.flatMap((ws: { cells?: unknown } | null) => (Array.isArray(ws?.cells) ? ws.cells : []));
  }
  const parts: string[] = [];
  let total = 0;
  for (const value of cells) {
    if (!value || typeof value !== 'object') continue;
    const cell = value as NotebookCell;
    let t: string;
    switch (cell.cell_type) {
      case NotebookCellType.Markdown:
      case NotebookCellType.Heading:
        t = cleanMarkdown(notebookSource(cell.source));
        break;
      case NotebookCellType.Code:
        t = notebookSource(cell.source ?? cell.input).trim();
        break;
      default:
        continue;
    }
    if (!t) continue;
    parts.push(t);
    total += t.length;
    if (total > maxChars * 2) break;
  }
  return parts.join('\n\n');
}

// ---------------------------------------------------------------- entry

/**
 * Read the head of a document as cleaned plain text.
 * Never throws: unreadable files come back as an empty excerpt.
 */
export async function extractText(filePath: string, maxChars = DOC_EXCERPT_CHARS): Promise<ExtractedText> {
  const ext = fileExt(filePath);
  try {
    switch (ext) {
      case DocClassifyTextExt.Md:
      case DocClassifyTextExt.Markdown:
      case DocClassifyTextExt.Txt:
      case DocClassifyTextExt.Csv:
      case DocClassifyTextExt.Json: {
        const raw = await fs.promises.readFile(filePath, 'utf8');
        const r = readMarkdownLike(raw, ext);
        return { text: normalizeExcerpt(r.text, maxChars), mtimeOverride: r.mtimeOverride };
      }
      case DocClassifyTextExt.Docx:
        return { text: normalizeExcerpt(await docxText(await fs.promises.readFile(filePath), maxChars), maxChars) };
      case DocClassifyTextExt.Pptx:
        return { text: normalizeExcerpt(await pptxText(await fs.promises.readFile(filePath), maxChars), maxChars) };
      case DocClassifyTextExt.Xlsx:
      case DocClassifyTextExt.Xls:
        return {
          text: normalizeExcerpt(
            spreadsheetText(await fs.promises.readFile(filePath), maxChars, ext === DocClassifyTextExt.Xls),
            maxChars,
          ),
        };
      case DocClassifyTextExt.Doc:
        return { text: normalizeExcerpt(await legacyDocText(filePath), maxChars) };
      case DocClassifyTextExt.Pdf:
        return { text: normalizeExcerpt(await readPdfText(filePath, maxChars), maxChars) };
      case DocClassifyTextExt.Ipynb:
        return { text: normalizeExcerpt(notebookText(await fs.promises.readFile(filePath, 'utf8'), maxChars), maxChars) };
      default:
        return { text: '' };
    }
  } catch (error) {
    console.warn('[DocClassify] text extraction failed:', path.basename(filePath), error);
    return { text: '' };
  }
}
