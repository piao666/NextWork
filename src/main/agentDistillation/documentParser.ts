import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import * as cheerio from 'cheerio';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';

import {
  DistillationErrorCode, DistillationLimits, type DocumentBlock, type ParsedDocument,
} from '../../shared/agentDistillation/contracts';
import { DistillationError } from './errors';
import { assertImageDimensions } from './imageDimensions';
import { ParserPhase } from './parserDiagnostics';

const runFile = promisify(execFile);
const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png']);
const TEXT_EXTENSIONS = new Set(['.txt', '.md']);
const TABLE_EXTENSIONS = new Set(['.csv', '.xls', '.xlsx']);
const OOXML_EXTENSIONS = new Set(['.docx', '.pptx', '.xlsx']);
const LEGACY_OFFICE_EXTENSIONS = new Set(['.doc', '.ppt']);
const PDF_IMAGE_MAX_EDGE = 2048;

async function renderPdfPage(page: { getViewport: (options: { scale: number }) => { width: number; height: number }; render: (options: never) => { promise: Promise<void> } }): Promise<Uint8Array> {
  const { createCanvas } = await import('@napi-rs/canvas');
  const initial = page.getViewport({ scale: 1 });
  const scale = Math.min(2, PDF_IMAGE_MAX_EDGE / Math.max(initial.width, initial.height));
  const viewport = page.getViewport({ scale });
  const width = Math.max(1, Math.ceil(viewport.width));
  const height = Math.max(1, Math.ceil(viewport.height));
  const canvas = createCanvas(width, height);
  await page.render({ canvasContext: canvas.getContext('2d'), viewport } as never).promise;
  const image = canvas.toBuffer('image/jpeg', 82);
  if (image.byteLength > DistillationLimits.PdfVisionPageBytes) throw new DistillationError(DistillationErrorCode.TooLarge);
  return image;
}

export function validateZipBudget(buffer: Buffer): void {
  let end = -1;
  for (let offset = buffer.length - 22; offset >= Math.max(0, buffer.length - 65557); offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) { end = offset; break; }
  }
  if (end < 0) throw new DistillationError(DistillationErrorCode.ParseFailed);
  const entries = buffer.readUInt16LE(end + 10);
  let offset = buffer.readUInt32LE(end + 16);
  let expanded = 0;
  if (entries > 10000) throw new DistillationError(DistillationErrorCode.TooLarge);
  for (let index = 0; index < entries; index += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) {
      throw new DistillationError(DistillationErrorCode.ParseFailed);
    }
    expanded += buffer.readUInt32LE(offset + 24);
    if (expanded > DistillationLimits.ExpandedBytes) throw new DistillationError(DistillationErrorCode.TooLarge);
    offset += 46 + buffer.readUInt16LE(offset + 28) + buffer.readUInt16LE(offset + 30) + buffer.readUInt16LE(offset + 32);
  }
}

function decodeText(buffer: Buffer): string {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return new TextDecoder('utf-16le', { fatal: true }).decode(buffer);
  if (buffer[0] === 0xfe && buffer[1] === 0xff) return new TextDecoder('utf-16be', { fatal: true }).decode(buffer);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
  catch { return new TextDecoder('gb18030', { fatal: true }).decode(buffer); }
}

async function convertLegacyOffice(filePath: string, extension: string): Promise<ParsedDocument> {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'nextwork-distill-'));
  const targetExtension = extension === '.doc' ? 'docx' : 'pptx';
  const executable = process.env.NEXTWORK_LIBREOFFICE_PATH || (process.platform === 'win32'
    ? path.join(process.env.ProgramFiles || 'C:\\Program Files', 'LibreOffice', 'program', 'soffice.exe')
    : process.platform === 'darwin' ? '/Applications/LibreOffice.app/Contents/MacOS/soffice' : '/usr/bin/libreoffice');
  try {
    const profile = path.join(output, 'profile');
    await fs.mkdir(path.join(profile, 'user'), { recursive: true });
    await fs.writeFile(path.join(profile, 'user', 'registrymodifications.xcu'), '<?xml version="1.0"?><oor:items xmlns:oor="http://openoffice.org/2001/registry"><item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item></oor:items>');
    await runFile(executable, [`-env:UserInstallation=${pathToFileURL(profile).href}`, '--headless', '--norestore', '--nofirststartwizard', '--convert-to', targetExtension, '--outdir', output, filePath], {
      timeout: 60000, windowsHide: true, maxBuffer: 1024 * 1024,
    });
    return await parseDocument(path.join(output, `${path.basename(filePath, extension)}.${targetExtension}`));
  } catch (error) {
    if (error instanceof DistillationError) throw error;
    throw new DistillationError(DistillationErrorCode.ConversionUnavailable);
  } finally {
    await fs.rm(output, { recursive: true, force: true });
  }
}

export async function parseDocument(filePath: string, onPhase?: (phase: ParserPhase) => void): Promise<ParsedDocument> {
  onPhase?.(ParserPhase.Read);
  let extension = path.extname(filePath).toLowerCase();
  const stat = await fs.lstat(filePath);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new DistillationError(DistillationErrorCode.Security);
  if (stat.size > DistillationLimits.FileBytes) throw new DistillationError(DistillationErrorCode.TooLarge);
  if (!stat.size) return { blocks: [] };
  const buffer = await fs.readFile(filePath);
  onPhase?.(ParserPhase.Parse);
  if (LEGACY_OFFICE_EXTENSIONS.has(extension)) {
    if (buffer.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) {
      validateZipBudget(buffer);
      const archive = await JSZip.loadAsync(buffer);
      const mainPart = extension === '.ppt' ? 'ppt/presentation.xml' : 'word/document.xml';
      if (!archive.file(mainPart)) throw new DistillationError(DistillationErrorCode.ParseFailed);
      extension = extension === '.ppt' ? '.pptx' : '.docx';
    } else {
      if (!buffer.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) {
        throw new DistillationError(DistillationErrorCode.ParseFailed);
      }
      if (extension === '.doc') {
        onPhase?.(ParserPhase.Load);
        const { parseLegacyWord } = await import('./legacyWordParser');
        onPhase?.(ParserPhase.Parse);
        return parseLegacyWord(buffer);
      }
      return convertLegacyOffice(filePath, extension);
    }
  }
  const blocks: DocumentBlock[] = [];
  let characters = 0;
  const add = (text: string, locator: string): void => {
    const cleaned = text.replace(/\u0000/g, '').trim();
    if (!cleaned) return;
    characters += cleaned.length;
    if (characters > DistillationLimits.TextCharacters) throw new DistillationError(DistillationErrorCode.TooLarge);
    blocks.push({ id: `block-${blocks.length + 1}`, locator, text: cleaned });
  };
  if (IMAGE_EXTENSIONS.has(extension)) {
    const png = buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const jpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    if (!png && !jpeg) throw new DistillationError(DistillationErrorCode.ParseFailed);
    assertImageDimensions(buffer);
    return { blocks: [], image: true };
  }
  if (OOXML_EXTENSIONS.has(extension)) validateZipBudget(buffer);
  if (TEXT_EXTENSIONS.has(extension)) {
    decodeText(buffer).split(/\r?\n\s*\r?\n/).forEach((text, index) => add(text, `paragraph ${index + 1}`));
  } else if (TABLE_EXTENSIONS.has(extension)) {
    const workbook = XLSX.read(extension === '.csv' ? decodeText(buffer) : buffer, {
      type: extension === '.csv' ? 'string' : 'buffer', cellFormula: false, cellHTML: false,
    });
    for (const sheetName of workbook.SheetNames) {
      const sheet = workbook.Sheets[sheetName];
      if (!sheet['!ref']) continue;
      const range = XLSX.utils.decode_range(sheet['!ref']);
      if ((range.e.r + 1) * (range.e.c + 1) > 200000) throw new DistillationError(DistillationErrorCode.TooLarge);
      const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: false, defval: '', blankrows: true });
      const header = JSON.stringify(rows[0] ?? []);
      rows.forEach((row, index) => {
        if (row.some(cell => String(cell ?? '').trim())) add(`Headers: ${header}\nRow: ${JSON.stringify(row)}`, `${sheetName}!${index + 1}`);
      });
    }
  } else if (extension === '.docx' || extension === '.pptx') {
    const archive = await JSZip.loadAsync(buffer);
    const parts = extension === '.docx' ? ['word/document.xml'] : Object.keys(archive.files)
      .filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name))
      .sort((left, right) => Number(left.match(/\d+/)?.[0]) - Number(right.match(/\d+/)?.[0]));
    for (const part of parts) {
      const entry = archive.file(part);
      if (!entry) throw new DistillationError(DistillationErrorCode.ParseFailed);
      const xml = await entry.async('string');
      if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new DistillationError(DistillationErrorCode.Security);
      const document = cheerio.load(xml, { xmlMode: true });
      const paragraphTag = extension === '.docx' ? 'w\\:p' : 'a\\:p';
      const textTag = extension === '.docx' ? 'w\\:t' : 'a\\:t';
      document(paragraphTag).each((index, element) => {
        add(document(element).find(textTag).map((_position, text) => document(text).text()).get().join(''), `${part} paragraph ${index + 1}`);
      });
    }
  } else if (extension === '.pdf') {
    if (!buffer.subarray(0, 1024).includes(Buffer.from('%PDF-'))) throw new DistillationError(DistillationErrorCode.ParseFailed);
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const pdfRoot = path.dirname(require.resolve('pdfjs-dist/package.json'));
    const loading = pdfjs.getDocument({
      data: new Uint8Array(buffer), isEvalSupported: false, useSystemFonts: false,
      cMapUrl: path.join(pdfRoot, 'cmaps') + path.sep, cMapPacked: true,
      standardFontDataUrl: path.join(pdfRoot, 'standard_fonts') + path.sep,
      useWorkerFetch: false,
    });
    try {
      const pdf = await loading.promise;
      if (pdf.numPages > 1000) throw new DistillationError(DistillationErrorCode.TooLarge);
      const imageOperators = new Set([
        pdfjs.OPS.paintImageXObject,
        pdfjs.OPS.paintImageMaskXObject,
        pdfjs.OPS.paintImageMaskXObjectGroup,
        pdfjs.OPS.paintInlineImageXObject,
        pdfjs.OPS.paintInlineImageXObjectGroup,
        pdfjs.OPS.paintImageXObjectRepeat,
        pdfjs.OPS.paintImageMaskXObjectRepeat,
        pdfjs.OPS.paintSolidColorImageMask,
      ]);
      const pageImages: Array<{ locator: string; data: Uint8Array }> = [];
      let pageImageBytes = 0;
      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
        const page = await pdf.getPage(pageNumber);
        const text = await page.getTextContent();
        const content = text.items.map(item => 'str' in item ? item.str : '').join(' ');
        const operators = await page.getOperatorList();
        const hasPageImage = operators.fnArray.some(operator => imageOperators.has(operator));
        if (hasPageImage) {
          if (pageImages.length >= DistillationLimits.PdfVisionPages) throw new DistillationError(DistillationErrorCode.TooLarge);
          const data = await renderPdfPage(page);
          pageImageBytes += data.byteLength;
          if (pageImageBytes > DistillationLimits.DistillationVisionPages * DistillationLimits.PdfVisionPageBytes) {
            throw new DistillationError(DistillationErrorCode.TooLarge);
          }
          pageImages.push({ locator: `page ${pageNumber}`, data });
        } else if (!content.trim() && operators.fnArray.length > 0) {
          throw new DistillationError(DistillationErrorCode.OcrRequired);
        }
        add(content, `page ${pageNumber}`);
        page.cleanup();
      }
      if (pageImages.length) return { blocks, pageImages };
      return { blocks };
    } finally { await loading.destroy(); }
  } else {
    throw new DistillationError(DistillationErrorCode.Unsupported);
  }
  return { blocks };
}
