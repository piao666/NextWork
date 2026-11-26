/**
 * 本地文档解析器（开发方案 §7）。
 *
 * 职责：
 * - 校验扩展名和文件大小；
 * - 解析 TXT、MD、CSV、XLSX、DOCX、文本 PDF、HTML、PPTX；
 * - 输出统一正文、章节、表格和覆盖率；
 * - 不调用天问，不负责冲突判断。
 *
 * 解析失败返回 { ok: false, code } 而不是抛异常，
 * 由协调器把 error_code / error_message 落库。
 */

import fs from 'fs';
import path from 'path';

import {
  KNOWLEDGE_AUDIT_BLOCKED_EXTENSIONS,
  KNOWLEDGE_AUDIT_PARSE_LIMITS,
  KNOWLEDGE_AUDIT_SUPPORTED_EXTENSIONS,
  KNOWLEDGE_AUDIT_UPLOADABLE_EXTENSIONS,
  KnowledgeAuditErrorCode,
  type LocalDocumentSection,
  type LocalDocumentTable,
  type LocalParsedDocument,
} from '../../../shared/knowledgeAudit/constants';
import { t } from '../../i18n';
import {
  parseDocxBuffer,
  parseHtmlContent,
  parsePdfBuffer,
  parsePptxBuffer,
  parseXlsxBuffer,
  splitMarkdownIntoSections,
} from './officeFormatParsers';

// ---------------------------------------------------------------------------
// 输入 / 输出
// ---------------------------------------------------------------------------

type ParseLimits = typeof KNOWLEDGE_AUDIT_PARSE_LIMITS;

export interface ParseLocalDocumentInput {
  fileId: string;
  filePath: string;
  fileHash: string;
  /** 测试注入的限额覆盖。 */
  limits?: Partial<ParseLimits>;
}

export type ParseLocalDocumentResult =
  | { ok: true; document: LocalParsedDocument }
  | { ok: false; code: KnowledgeAuditErrorCode; message: string };

type Format =
  | 'text'
  | 'markdown'
  | 'csv'
  | 'xlsx'
  | 'docx'
  | 'pdf'
  | 'html'
  | 'pptx';

const EXTENSION_TO_FORMAT: Record<string, Format> = {
  txt: 'text',
  md: 'markdown',
  markdown: 'markdown',
  csv: 'csv',
  xlsx: 'xlsx',
  docx: 'docx',
  pdf: 'pdf',
  html: 'html',
  htm: 'html',
  pptx: 'pptx',
};

const EXTENSION_TO_MIME: Record<string, string> = {
  txt: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  csv: 'text/csv',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pdf: 'application/pdf',
  html: 'text/html',
  htm: 'text/html',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

const fail = (code: KnowledgeAuditErrorCode, message: string): ParseLocalDocumentResult => ({
  ok: false,
  code,
  message,
});

/**
 * 去掉导出工具注入的「文档来源」行（钉钉导出的 `> 钉钉原文：<url> 最后更新：<date>`）。
 *
 * 这类行每篇文档各不相同，且是**文档自身的元信息**，不是可跨文档比对的事实；留着会让
 * 「最后更新」日期在每篇文档之间互判冲突（线上一次送检 54 条关系里 51 条都出在这一行）。
 * 顺带把行内的网页链接一并去掉。
 */
const EXPORT_PROVENANCE_LINE = /^[ \t]*>?[ \t]*(钉钉原文|原文链接)[:：].*$/gm;

export function stripExportProvenance(text: string): string {
  // 直接 replace（全局正则无匹配时原样返回）：不要用带 g 的 .test() 预判——
  // 全局正则的 lastIndex 会被 .test() 改动，跨文件复用时可能漏剥。
  return text.replace(EXPORT_PROVENANCE_LINE, '');
}

// 章节 / 窗口切分统一复用 officeFormatParsers（单一实现）。

// ---------------------------------------------------------------------------
// CSV 解析
// ---------------------------------------------------------------------------

/** 解析一行 CSV，处理双引号包裹与转义。 */
export function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (inQuotes) {
      if (char === '"') {
        if (line[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      cells.push(cell.trim());
      cell = '';
    } else {
      cell += char;
    }
  }

  cells.push(cell.trim());
  return cells;
}

interface CsvTableResult {
  table: LocalDocumentTable;
  text: string;
  /** 行数超限、已按预算截断。 */
  truncated: boolean;
}

function parseCsvContent(fileName: string, content: string, maxCells: number): CsvTableResult {
  const lines = content.split(/\r?\n/).filter((line) => line.trim().length > 0);
  // 列数按表头行估（与下方 cellCount 口径一致）；行数上限 = floor(maxCells / 列数)，
  // 避免物化整表后才发现超限——超限时截断而不是解析失败。
  const columnCount = lines.length ? Math.max(1, parseCsvLine(lines[0]).length) : 1;
  const rowLimit = Math.max(1, Math.floor(maxCells / columnCount));
  const truncated = lines.length > rowLimit;
  const retained = truncated ? lines.slice(0, rowLimit) : lines;
  const rows = retained.map((line) => parseCsvLine(line));
  const [headers, ...dataRows] = rows;
  const table: LocalDocumentTable = {
    name: fileName,
    headers: headers ?? [],
    rows: dataRows,
  };
  const text = retained.join('\n');
  return { table, text, truncated };
}

// ---------------------------------------------------------------------------
// 统一结果构造
// ---------------------------------------------------------------------------

interface BuildDocumentArgs {
  input: ParseLocalDocumentInput;
  limits: ParseLimits;
  text: string;
  sections: LocalDocumentSection[];
  tables: LocalDocumentTable[];
  pageCount?: number;
  parseCoverage: number;
  warnings: string[];
  title?: string;
}

function buildDocument(args: BuildDocumentArgs): ParseLocalDocumentResult {
  const { input, limits, text, sections, tables } = args;
  let boundedText = text;
  const warnings = [...args.warnings];

  if (boundedText.length > limits.maxParsedCharacters) {
    warnings.push(`parsed text truncated at ${limits.maxParsedCharacters} characters`);
    boundedText = boundedText.slice(0, limits.maxParsedCharacters);
  }

  const extension = extensionOf(input.filePath);

  return {
    ok: true,
    document: {
      fileId: input.fileId,
      filePath: input.filePath,
      fileName: path.basename(input.filePath),
      fileHash: input.fileHash,
      extension,
      mimeType: EXTENSION_TO_MIME[extension] ?? 'application/octet-stream',
      title: args.title,
      text: boundedText,
      sections,
      tables,
      pageCount: args.pageCount,
      parseCoverage: args.parseCoverage,
      warnings,
    },
  };
}

const extensionOf = (filePath: string): string => path.extname(filePath).replace('.', '').toLowerCase();

/** Apply the current format policy even when a cached audit would otherwise skip parsing. */
export const isSupportedKnowledgeAuditFile = (filePath: string): boolean => (
  (KNOWLEDGE_AUDIT_SUPPORTED_EXTENSIONS as readonly string[]).includes(extensionOf(filePath))
);

/** 扩展名是否属于「可上传天问云端」白名单（天问接受的格式 ∩ NextWork 可解析格式）。 */
export const isTianwenUploadableFile = (filePath: string): boolean => (
  (KNOWLEDGE_AUDIT_UPLOADABLE_EXTENSIONS as readonly string[]).includes(extensionOf(filePath))
);

/**
 * 天问上传门禁：格式白名单 + 50 MB 大小上限。
 *
 * 不管「自动冲突检查」开没开，知识审计流水线送检/上传前都必须过这道闸：
 * - 关闭冲突检查时走 `runMinimalAuditPhases`，不会调用 `parseLocalDocument`，
 *   所以大小校验必须在这里独立存在，否则超大文件会一路放行到云端；
 * - `html`/`htm` 等 NextWork 本地可解析、天问不接受的格式在这里被丢弃。
 *
 * 文件不存在时返回 `{ ok: true }`：缺失文件由下游 `pruneMissingJobs` /
 * `checkUploadGate`（→ FileMissing）处理，门禁不抢这个职责（否则每次 stat 失败
 * 都会把任务误判成格式错误）。
 */
export const checkTianwenUploadGate = (
  filePath: string,
  limits?: Partial<ParseLimits>,
): { ok: true } | { ok: false; code: KnowledgeAuditErrorCode; message: string } => {
  const extension = extensionOf(filePath);
  if (!isTianwenUploadableFile(filePath)) {
    const supported = (KNOWLEDGE_AUDIT_UPLOADABLE_EXTENSIONS as readonly string[]).join('/');
    return {
      ok: false,
      code: KnowledgeAuditErrorCode.UnsupportedFormat,
      message: t('knowledgeAuditUploadUnsupportedFormat', { extension, supported }),
    };
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    // 文件缺失交给下游 FileMissing 处理，门禁不在这里判失败。
    return { ok: true };
  }

  const maxFileBytes = limits?.maxFileBytes ?? KNOWLEDGE_AUDIT_PARSE_LIMITS.maxFileBytes;
  if (stat.size > maxFileBytes) {
    return {
      ok: false,
      code: KnowledgeAuditErrorCode.FileTooLarge,
      message: t('knowledgeAuditFileTooLarge', { limit: maxFileBytes, size: stat.size }),
    };
  }

  return { ok: true };
};

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

export async function parseLocalDocument(input: ParseLocalDocumentInput): Promise<ParseLocalDocumentResult> {
  const limits: ParseLimits = { ...KNOWLEDGE_AUDIT_PARSE_LIMITS, ...input.limits };
  const filePath = input.filePath;
  const extension = extensionOf(filePath);

  if ((KNOWLEDGE_AUDIT_BLOCKED_EXTENSIONS as readonly string[]).includes(extension)) {
    return fail(
      KnowledgeAuditErrorCode.UnsupportedFormat,
      t('knowledgeAuditLegacyOfficeFormat', { extension }),
    );
  }

  const format = EXTENSION_TO_FORMAT[extension];
  if (!format || !isSupportedKnowledgeAuditFile(filePath)) {
    const supported = (KNOWLEDGE_AUDIT_SUPPORTED_EXTENSIONS as readonly string[]).join('/');
    return fail(
      KnowledgeAuditErrorCode.UnsupportedFormat,
      t('knowledgeAuditUnsupportedFormat', { extension, supported }),
    );
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return fail(KnowledgeAuditErrorCode.FileMissing, t('knowledgeAuditFileMissing', { path: filePath }));
  }

  if (!stat.isFile()) {
    return fail(KnowledgeAuditErrorCode.FileMissing, t('knowledgeAuditPathNotFile', { path: filePath }));
  }

  if (stat.size > limits.maxFileBytes) {
    return fail(
      KnowledgeAuditErrorCode.FileTooLarge,
      t('knowledgeAuditFileTooLarge', { limit: limits.maxFileBytes, size: stat.size }),
    );
  }

  try {
    if (format === 'text') {
      const content = stripExportProvenance(fs.readFileSync(filePath, 'utf-8'));
      const title = firstLineTitle(content);
      return buildDocument({
        input,
        limits,
        text: content,
        sections: splitMarkdownIntoSections(content),
        tables: [],
        parseCoverage: 1,
        warnings: [],
        title,
      });
    }

    if (format === 'markdown') {
      const content = stripExportProvenance(fs.readFileSync(filePath, 'utf-8'));
      return buildDocument({
        input,
        limits,
        text: content,
        sections: splitMarkdownIntoSections(content),
        tables: [],
        parseCoverage: 1,
        warnings: [],
        title: firstLineTitle(content),
      });
    }

    if (format === 'csv') {
      const content = stripExportProvenance(fs.readFileSync(filePath, 'utf-8'));
      const { table, text, truncated } = parseCsvContent(
        path.basename(filePath, path.extname(filePath)),
        content,
        limits.maxSpreadsheetCells,
      );
      return buildDocument({
        input,
        limits,
        text,
        sections: splitMarkdownIntoSections(text),
        tables: [table],
        // 暂不用 parseCoverage 闸：一律记 1（截断只进 warnings，不阻断下游自动入库）。
        parseCoverage: 1,
        warnings: truncated ? [`parsed text truncated at ${limits.maxSpreadsheetCells} cells`] : [],
      });
    }

    if (format === 'xlsx') {
      const buffer = fs.readFileSync(filePath);
      const { text, sections, tables, truncated } = await parseXlsxBuffer(buffer, limits.maxSpreadsheetCells);
      return buildDocument({
        input,
        limits,
        text,
        sections,
        tables,
        // 暂不用 parseCoverage 闸：一律记 1（截断只进 warnings）。
        parseCoverage: 1,
        warnings: truncated ? [`parsed text truncated at ${limits.maxSpreadsheetCells} cells`] : [],
      });
    }

    if (format === 'docx') {
      const buffer = fs.readFileSync(filePath);
      const { text, sections, tables } = await parseDocxBuffer(
        buffer,
        limits.maxOfficeXmlEntries,
      );
      return buildDocument({
        input,
        limits,
        text,
        sections,
        tables,
        parseCoverage: 1,
        warnings: [],
      });
    }

    if (format === 'pptx') {
      const buffer = fs.readFileSync(filePath);
      const { text, sections, tables, pageCount } = await parsePptxBuffer(
        buffer,
        limits.maxOfficeXmlEntries,
      );
      return buildDocument({
        input,
        limits,
        text,
        sections,
        tables,
        pageCount,
        parseCoverage: 1,
        warnings: [],
      });
    }

    if (format === 'html') {
      const content = stripExportProvenance(fs.readFileSync(filePath, 'utf-8'));
      const { text, sections, title } = parseHtmlContent(content);
      return buildDocument({
        input,
        limits,
        text,
        sections,
        tables: [],
        parseCoverage: 1,
        warnings: [],
        title,
      });
    }

    if (format === 'pdf') {
      const buffer = fs.readFileSync(filePath);
      const { text, sections, pageCount, scanned } = await parsePdfBuffer(buffer, limits.maxPdfPages);
      const warnings: string[] = [];
      if (scanned) {
        warnings.push('PDF 无文本层（疑似扫描件），检测覆盖不完整');
      }
      return buildDocument({
        input,
        limits,
        text,
        sections,
        tables: [],
        pageCount,
        // 暂不用 parseCoverage 闸：扫描件也一律记 1（截断只进 warnings）。
        parseCoverage: 1,
        warnings,
      });
    }

    return fail(KnowledgeAuditErrorCode.ParseFailed, t('knowledgeAuditParserNotImplemented', { extension }));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return fail(KnowledgeAuditErrorCode.ParseFailed, t('knowledgeAuditParseFailed', { message }));
  }
}

/** 取首个 Markdown 标题或首行非空文本作为文档标题。 */
function firstLineTitle(content: string): string | undefined {
  for (const section of splitMarkdownIntoSections(content)) {
    if (section.title) return section.title;
    const firstLine = content.slice(section.startOffset, section.endOffset).split('\n')[0]?.trim();
    if (firstLine) {
      return firstLine.slice(0, 120);
    }
  }
  return undefined;
}
