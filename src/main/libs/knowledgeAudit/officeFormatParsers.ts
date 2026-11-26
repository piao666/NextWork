/**
 * 二进制 / Office 格式解析（开发方案 §7.2）。
 *
 * - XLSX：复用 xlsx 读取单元格；
 * - DOCX：jszip 读取 OOXML 正文、表格、页眉页脚；
 * - PPTX：jszip 读取幻灯片 XML 文本；
 * - HTML：清理脚本和样式后提取正文（cheerio）；
 * - PDF：pdfjs-dist 读取文本层，无文本层标记扫描件。
 *
 * 这些函数都是纯提取逻辑：输入 Buffer/字符串，输出统一结果，
 * 不访问文件系统，便于单测。
 */

import * as cheerio from 'cheerio';
import JSZip from 'jszip';
import path from 'path';

import {
  type LocalDocumentSection,
  type LocalDocumentTable,
} from '../../../shared/knowledgeAudit/constants';

// ---------------------------------------------------------------------------
// XML 文本提取（Node 环境无 DOMParser，用字符串扫描）
// ---------------------------------------------------------------------------

/**
 * 从 XML 片段中按序提取指定标签的文本内容并拼接。
 * OOXML 文本标签（w:t / a:t）不会嵌套自身，字符串扫描安全且零依赖。
 */
function extractXmlText(xml: string, tagName: string): string {
  const open = `<${tagName}`;
  const openEnd = '>';
  const close = `</${tagName}>`;
  const parts: string[] = [];
  let cursor = 0;

  while (true) {
    const openStart = xml.indexOf(open, cursor);
    if (openStart < 0) break;
    const contentStart = xml.indexOf(openEnd, openStart);
    if (contentStart < 0) break;
    const contentEnd = xml.indexOf(close, contentStart);
    if (contentEnd < 0) break;
    parts.push(xml.slice(contentStart + openEnd.length, contentEnd));
    cursor = contentEnd + close.length;
  }

  return parts.join('');
}

// ---------------------------------------------------------------------------
// DOCX（OOXML wordprocessingml）
// ---------------------------------------------------------------------------

/** 按段落切分 OOXML body XML：段落 <w:p>…</w:p>、表格 <w:tbl>…</w:tbl> 交错。 */
function parseDocxBody(xml: string): { paragraphs: string[]; tables: LocalDocumentTable[] } {
  const paragraphs: string[] = [];
  const tables: LocalDocumentTable[] = [];
  const openP = '<w:p>';
  const closeP = '</w:p>';
  const openTbl = '<w:tbl>';
  const closeTbl = '</w:tbl>';

  let cursor = 0;
  const bodyStart = xml.indexOf('<w:body>');
  const bodyEnd = xml.indexOf('</w:body>');
  const bodyXml = bodyStart >= 0 ? xml.slice(bodyStart + '<w:body>'.length, bodyEnd < 0 ? undefined : bodyEnd) : xml;

  while (cursor < bodyXml.length) {
    const nextP = bodyXml.indexOf(openP, cursor);
    const nextTbl = bodyXml.indexOf(openTbl, cursor);
    const next = nextP < 0 && nextTbl < 0 ? -1 : nextP < 0 ? nextTbl : nextTbl < 0 ? nextP : Math.min(nextP, nextTbl);
    if (next < 0) break;

    if (next === nextTbl) {
      const tblEnd = bodyXml.indexOf(closeTbl, next);
      if (tblEnd < 0) break;
      tables.push(parseDocxTable(bodyXml.slice(next, tblEnd + closeTbl.length)));
      cursor = tblEnd + closeTbl.length;
    } else {
      const pEnd = bodyXml.indexOf(closeP, next);
      if (pEnd < 0) break;
      const text = extractXmlText(bodyXml.slice(next, pEnd + closeP.length), 'w:t');
      if (text.trim()) paragraphs.push(text);
      cursor = pEnd + closeP.length;
    }
  }

  return { paragraphs, tables };
}

/** 解析单个 <w:tbl>：行 <w:tr>、单元格 <w:tc>。 */
function parseDocxTable(tblXml: string): LocalDocumentTable {
  const rows: string[][] = [];
  let cursor = 0;
  while (cursor < tblXml.length) {
    const trStart = tblXml.indexOf('<w:tr', cursor);
    if (trStart < 0) break;
    const trOpenEnd = tblXml.indexOf('>', trStart);
    const trEnd = tblXml.indexOf('</w:tr>', trStart);
    if (trOpenEnd < 0 || trEnd < 0) break;
    const trXml = tblXml.slice(trOpenEnd + 1, trEnd);

    const cells: string[] = [];
    let cellCursor = 0;
    while (cellCursor < trXml.length) {
      const tcStart = trXml.indexOf('<w:tc', cellCursor);
      if (tcStart < 0) break;
      const tcOpenEnd = trXml.indexOf('>', tcStart);
      const tcEnd = trXml.indexOf('</w:tc>', tcStart);
      if (tcOpenEnd < 0 || tcEnd < 0) break;
      const text = extractXmlText(trXml.slice(tcOpenEnd + 1, tcEnd), 'w:t').trim();
      cells.push(text);
      cellCursor = tcEnd + '</w:tc>'.length;
    }
    if (cells.length) rows.push(cells);
    cursor = trEnd + '</w:tr>'.length;
  }

  const [headers, ...dataRows] = rows;
  return { headers: headers ?? [], rows: dataRows };
}

export interface DocxParseResult {
  text: string;
  sections: LocalDocumentSection[];
  tables: LocalDocumentTable[];
  headerText: string;
  footerText: string;
}

export async function parseDocxBuffer(buffer: Buffer, entryLimit: number): Promise<DocxParseResult> {
  const zip = await JSZip.loadAsync(buffer);
  const entries = Object.keys(zip.files);
  if (entries.length > entryLimit) {
    throw new Error(`OOXML 条目数超过限制 ${entryLimit}`);
  }

  const documentXml = zip.file('word/document.xml');
  if (!documentXml) {
    throw new Error('DOCX 缺少 word/document.xml');
  }

  const documentXmlText = await documentXml.async('string');
  const { paragraphs, tables } = parseDocxBody(documentXmlText);

  const readAux = async (prefix: string): Promise<string> => {
    const parts: string[] = [];
    for (const name of entries) {
      if (!/^word\/(header|footer)/.test(name)) continue;
      if (!name.startsWith(`word/${prefix}`)) continue;
      const xml = zip.file(name);
      if (!xml) continue;
      const text = (await xml.async('string')).trim();
      const wtTexts = parseDocxBody(text).paragraphs;
      parts.push(...wtTexts);
    }
    return parts.join('\n');
  };

  const headerText = await readAux('header');
  const footerText = await readAux('footer');

  // 页眉页脚作为正文前置/后置内容，出现在 text 中供证据引用。
  const bodyText = paragraphs.join('\n');
  const text = [headerText, bodyText, footerText].filter((s) => s.trim()).join('\n');

  return {
    text,
    sections: splitPlainTextIntoSections(text),
    tables,
    headerText,
    footerText,
  };
}

// ---------------------------------------------------------------------------
// PPTX（presentationml）
// ---------------------------------------------------------------------------

export interface PptxParseResult {
  text: string;
  sections: LocalDocumentSection[];
  tables: LocalDocumentTable[];
  pageCount: number;
}

export async function parsePptxBuffer(buffer: Buffer, entryLimit: number): Promise<PptxParseResult> {
  const zip = await JSZip.loadAsync(buffer);
  const entries = Object.keys(zip.files);
  if (entries.length > entryLimit) {
    throw new Error(`OOXML 条目数超过限制 ${entryLimit}`);
  }

  const slidePattern = /^ppt\/slides\/slide(\d+)\.xml$/;
  const slideNumbers: number[] = [];
  for (const name of entries) {
    const match = slidePattern.exec(name);
    if (match) slideNumbers.push(Number(match[1]));
  }
  slideNumbers.sort((a, b) => a - b);

  const slideTexts: string[] = [];
  const limitedSlides = slideNumbers.slice(0, 300);
  for (const slideNumber of limitedSlides) {
    const file = zip.file(`ppt/slides/slide${slideNumber}.xml`);
    if (!file) continue;
    const xml = await file.async('string');
    // a:t 是 DrawingML 顶层文本 run；a:p 段落级切分对 MVP 过细，
    // 每张幻灯片把所有 run 按空格拼接后按换行呈现。
    const text = extractXmlText(xml, 'a:t');
    const runs = text.length ? [text] : [];
    const heading = runs[0] ? `# ${runs[0].slice(0, 80)}` : `# 幻灯片 ${slideNumber}`;
    slideTexts.push([heading, ...runs].join('\n'));
  }

  const text = slideTexts.join('\n\n');
  return {
    text,
    sections: splitMarkdownIntoSections(text),
    tables: [],
    pageCount: slideNumbers.length,
  };
}

// ---------------------------------------------------------------------------
// XLSX
// ---------------------------------------------------------------------------

export interface XlsxParseResult {
  text: string;
  sections: LocalDocumentSection[];
  tables: LocalDocumentTable[];
  /** 单元格数超限、已按预算截断（行列都被裁剪）。 */
  truncated: boolean;
}

export async function parseXlsxBuffer(buffer: Buffer, cellLimit: number): Promise<XlsxParseResult> {
  const XLSX = await import('xlsx');

  // 两遍读取：第一遍只解析 1 行做「探测」，用包围盒面积估算单元格上界，超限时在物化前
  // 先算出裁剪上限——否则 sheet_to_json 会先展开整张表（可能数百万单元格），在主进程上同步
  // 执行，导致界面卡死数分钟。
  //
  // 这是「尽力而为」的快速判断，不是保证：
  // - 包围盒取 `!fullref ?? !ref`。xlsx 只在「探测截断 + 截断前 !ref 已跨多行」时才写入
  //   !fullref（保存真实的完整范围），否则退回 !ref。
  // - 不含 <dimension> 的工作表，parse_ws_xml_data 在探测时会跳过第 1 行之后的行且不更新
  //   refguess，于是 !ref 坍缩成第 1 行（如 A1:D1），面积偏小、探测不触发；这类文件只能由
  //   下面的「物化后裁剪」兜住。
  // - 不能用 sheetRows 的行数上限间接限制单元格——它只约束行、不约束列。
  // 代价：探测仍会完整解压并扫描一遍工作簿（未超限路径约多 5–10%），并非纯降本。
  //
  // 超限时按预算截断（**整个工作簿累计** rows × cols ≤ cellLimit），文档照常入库而不是解析失败。
  // 逐 sheet 各自 10 万会漏掉「合计超限」（如两张 6 万），与 CSV 的「整文件」口径也不一致。
  const probe = XLSX.read(buffer, { type: 'buffer', sheetRows: 1 });
  let truncated = false;
  // 每个超限工作表的行列上限；物化时通过 sheet_to_json 的 range 裁剪。
  const sheetCaps = new Map<string, { rowCap: number; colCap: number; startRow: number; startCol: number }>();
  // 预算耗尽后整体丢弃的工作表（不再物化）。
  const droppedSheets = new Set<string>();
  // 全工作簿共用的行数上限（XLSX.read 只有 sheetRows 一个全局行界）。取各表行数上界，避免把
  // 探测未超限的工作表一并截短。
  let sheetRows = 0;
  // 累计剩余预算：按 SheetNames 顺序消耗，前面的表优先完整保留。
  let remaining = cellLimit;
  for (const sheetName of probe.SheetNames) {
    const sheet = probe.Sheets[sheetName];
    if (!sheet) continue;
    const ref = sheet['!fullref'] ?? sheet['!ref'];
    if (!ref) continue; // 空表 / 缺失 !ref
    const range = XLSX.utils.decode_range(ref);
    const rows = range.e.r - range.s.r + 1;
    const cols = range.e.c - range.s.c + 1;
    if (rows * cols <= remaining) {
      // 未截断的表要整表读：上界取最后一行的下一行。
      remaining -= rows * cols;
      sheetRows = Math.max(sheetRows, range.e.r + 1);
      continue;
    }
    truncated = true;
    if (remaining <= 0) {
      // 预算已被前面的表吃满：整表丢弃。
      droppedSheets.add(sheetName);
      continue;
    }
    const rowCap = Math.max(1, Math.floor(remaining / cols));
    const colCap = Math.max(1, Math.floor(remaining / rowCap));
    sheetCaps.set(sheetName, { rowCap, colCap, startRow: range.s.r, startCol: range.s.c });
    // `sheetRows` 是「行号上界」（读取时行号 >= sheetRows 的单元格被跳过），不是行数：
    // 表从第 s.r 行开始时，要保留到 s.r + rowCap - 1 行，上界得写 s.r + rowCap。
    sheetRows = Math.max(sheetRows, range.s.r + rowCap);
    remaining = 0;
  }

  // 已知范围缺口（留作后续项，本次不改）：maxFileBytes 限制的是压缩后体积，探测仍会完整解压
  // zip；knowledgeAudit 层缺少解压/条目预算（可对齐 src/main/agentDistillation/documentParser.ts
  // 的 validateZipBudget）。同类 xlsx 解析路径也有此缺口：
  // src/main/agentDistillation/documentParser.ts（!ref 面积校验在 XLSX.read 之后）、
  // src/main/libs/docClassify/textExtract.ts（SHEET_MAX_ROWS = 200）。

  const workbook = truncated
    ? XLSX.read(buffer, { type: 'buffer', sheetRows })
    : XLSX.read(buffer, { type: 'buffer' });
  const tables: LocalDocumentTable[] = [];
  const textParts: string[] = [];
  // 物化阶段的累计剩余预算（对不含 <dimension> 的工作表是主守卫）。
  let remainingCells = cellLimit;

  for (const sheetName of workbook.SheetNames) {
    if (droppedSheets.has(sheetName)) continue;
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;
    const cap = sheetCaps.get(sheetName);
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      raw: false,
      defval: '',
      // 探测命中时按行列上限裁剪；SheetJS 的 read 只约束行，列只能在这里限。
      ...(cap
        ? {
          range: {
            s: { r: cap.startRow, c: cap.startCol },
            e: { r: cap.startRow + cap.rowCap - 1, c: cap.startCol + cap.colCap - 1 },
          },
        }
        : {}),
    });
    let stringRows = rows.map((row) => (row as unknown[]).map((cell) => String(cell ?? '')));
    // 物化后裁剪（累计口径）：对不含 <dimension> 的工作表它是**主守卫**（探测的 !ref 会坍缩到
    // 第 1 行、拿不到真实上界），对普通工作簿是探测命中后的兜底。对**未裁剪**的表，这个口径等于
    // !ref 包围盒面积——因为 sheet_to_json 用 header: 1、defval: ''（blankrows 默认 true）
    // 会对 !ref 内每一行产出等长数组，故 numRows * numCols === area；裁剪过的表则不成立
    //（range 已限定在 rowCap × colCap 内）。若这些选项变化，两个口径会分叉。
    const numCols = Math.max(1, ...stringRows.map((r) => r.length), 1);
    const rowsAllowed = Math.max(1, Math.floor(remainingCells / numCols));
    if (stringRows.length > rowsAllowed) {
      truncated = true;
      stringRows = stringRows.slice(0, rowsAllowed);
    }
    remainingCells = Math.max(0, remainingCells - stringRows.length * numCols);
    const [headers, ...dataRows] = stringRows;
    tables.push({ name: sheetName, headers: headers ?? [], rows: dataRows });
    const textPart = stringRows.map((row) => row.join(' ')).join('\n');
    textParts.push(textPart);
  }

  const text = textParts.join('\n');
  return { text, sections: splitPlainTextIntoSections(text), tables, truncated };
}

// ---------------------------------------------------------------------------
// HTML
// ---------------------------------------------------------------------------

export interface HtmlParseResult {
  text: string;
  sections: LocalDocumentSection[];
  title?: string;
}

export function parseHtmlContent(content: string): HtmlParseResult {
  const $ = cheerio.load(content);
  $('script, style, noscript, iframe, svg').remove();
  const title = $('head > title').text().trim() || undefined;

  // 按块级元素逐行提取；标题转为 Markdown 井号以复用章节切分。
  const lines: string[] = [];
  $('body').find('h1, h2, h3, h4, h5, h6, p, li, th, td, pre, blockquote').each((_i, el) => {
    const tagName = el.tagName.toLowerCase();
    const text = $(el).text().replace(/\s+/g, ' ').trim();
    if (!text) return;
    const headingMatch = /^h([1-6])$/.exec(tagName);
    lines.push(headingMatch ? `${'#'.repeat(Number(headingMatch[1]))} ${text}` : text);
  });

  const text = lines.join('\n');
  return {
    text,
    sections: splitMarkdownIntoSections(text),
    title,
  };
}

// ---------------------------------------------------------------------------
// 章节 / 殠落切分（与 localDocumentParser 保持一致语义）
// ---------------------------------------------------------------------------

const findHeadingLevel = (line: string): { level: number; title: string } | null => {
  const match = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
  if (!match) return null;
  return { level: match[1].length, title: match[2].trim() };
};

export function splitMarkdownIntoSections(text: string): LocalDocumentSection[] {
  const chunks: Array<{ title?: string; level: number; startOffset: number; endOffset: number }> = [];
  let cursor = 0;
  let current: { title?: string; level: number; startOffset: number; endOffset: number } | null = null;
  const lines = text.split('\n');

  for (const line of lines) {
    const lineStart = cursor;
    const lineEnd = lineStart + line.length + 1;
    cursor = lineEnd;

    const heading = findHeadingLevel(line);
    if (heading) {
      if (current) {
        current.endOffset = lineStart;
        chunks.push(current);
      } else if (lineStart > 0 && text.slice(0, lineStart).trim()) {
        chunks.push({ level: 0, startOffset: 0, endOffset: lineStart });
      }
      current = { title: heading.title, level: heading.level, startOffset: lineStart, endOffset: lineEnd };
    }
  }

  if (current) {
    current.endOffset = text.length;
    chunks.push(current);
  } else if (text.trim()) {
    chunks.push({ level: 0, startOffset: 0, endOffset: text.length });
  }

  return chunks.filter((chunk) => text.slice(chunk.startOffset, chunk.endOffset).trim().length > 0);
}

/** 纯文本（无标题标记）按空行切分为段落章节。 */
export function splitPlainTextIntoSections(text: string): LocalDocumentSection[] {
  if (!text.trim()) return [];
  const chunks: LocalDocumentSection[] = [];
  let offset = 0;
  for (const paragraph of text.split(/\n\s*\n/)) {
    if (!paragraph.trim()) {
      offset += paragraph.length + 2;
      continue;
    }
    const start = text.indexOf(paragraph, offset);
    chunks.push({ level: 0, startOffset: start, endOffset: start + paragraph.length });
    offset = start + paragraph.length;
  }
  return chunks;
}

// ---------------------------------------------------------------------------
// PDF（pdfjs 文本层）
// ---------------------------------------------------------------------------

export interface PdfParseResult {
  text: string;
  sections: LocalDocumentSection[];
  pageCount: number;
  scanned: boolean;
}

/**
 * pdfjs 静态资源目录（CMaps / 标准字体）。
 *
 * 中文 PDF 常用 CID 字体编码且不内嵌 ToUnicode：缺 CMaps 时 pdfjs 只解出少数字形，
 * 金额、日期、名称这些正文整段丢失，检测拿到近乎空的正文——表现为「解析/检测没反应」。
 * docClassify（textExtract）与 agentDistillation（documentParser）的 PDF 解析都传了这两个
 * 目录，这里必须对齐，否则同一份 PDF 在分类侧能读到正文、在冲突检测侧却读不到。
 */
function resolvePdfjsAssetDirs(): {
  cMapUrl?: string;
  cMapPacked?: boolean;
  standardFontDataUrl?: string;
} {
  try {
    const pdfRoot = path.dirname(require.resolve('pdfjs-dist/package.json'));
    return {
      cMapUrl: path.join(pdfRoot, 'cmaps') + path.sep,
      cMapPacked: true,
      standardFontDataUrl: path.join(pdfRoot, 'standard_fonts') + path.sep,
    };
  } catch {
    // 资源目录解析失败时退回 pdfjs 默认行为（CID 字体文本可能丢失）。
    return {};
  }
}

export async function parsePdfBuffer(buffer: Buffer, maxPages: number): Promise<PdfParseResult> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
    ...resolvePdfjsAssetDirs(),
  }).promise;
  const pageTexts: string[] = [];
  const pageCount = Math.min(doc.numPages, maxPages);
  let totalChars = 0;

  for (let pageNo = 1; pageNo <= pageCount; pageNo += 1) {
    const page = await doc.getPage(pageNo);
    const content = await page.getTextContent();
    const pageText = content.items
      .map((item) => ('str' in item ? item.str : ''))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    totalChars += pageText.length;
    pageTexts.push(pageText);
  }

  await doc.destroy();

  const text = pageTexts.map((p) => p || '(空白页)').join('\n\n');
  const scanned = totalChars < 10;
  return {
    text,
    sections: splitPlainTextIntoSections(text),
    pageCount: doc.numPages,
    scanned,
  };
}
