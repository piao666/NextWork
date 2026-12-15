/**
 * 证据解析适配器（P1 步骤 1.2，审查修复轮）。
 *
 * 与知识解析（knowledgeAudit/officeFormatParsers）的边界：本模块产出**可回溯锚点**
 * 的块清单，供要求台账引用；不复用其无锚点/漏属性段落的返回值（P0 探针实证）。
 * 纪律：
 *  - DOCX 用真 XML 解析（fast-xml-parser，removeNSPrefix）：正确处理嵌套表格与任意
 *    命名空间前缀；未识别结构显式登记覆盖缺口，不静默返回 parsed（审查问题 6）；
 *  - PDF 保留逐页文本与页号映射；**逐页**识别空文本页（空白或扫描，待复核），
 *    部分扫描不得判为完整解析（审查问题 1）；截断/失败必须进覆盖报告；
 *  - 解析结果绑定文件内容哈希；定位不足处显式失败，不推造锚点。
 */
import { createHash } from 'crypto';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { unzipSync } from 'fflate';
import JSZip from 'jszip';
import path from 'path';

import {
  BlockAnchorKind,
  EvidenceFormat,
  ParseMethod,
  SourceBlockType,
  SourceDocumentRole,
  SourceReadStatus,
} from '../../../shared/office/requirements/constants';
import type {
  SourceBlock,
  SourceCoverage,
  SourceDocument,
} from '../../../shared/office/requirements/types';
import { parseEvidenceIsolated } from './isolatedParse';
import { isByteRejection } from './parseFailure';
import { enforceParseTextBudget, PARSE_LIMITS } from './parseLimits';
import { extractPdfFormFields } from './pdfForm';

export interface EvidenceParseResult {
  document: SourceDocument;
  blocks: SourceBlock[];
  coverage: SourceCoverage;
  /** 节级页面设置（含段落 pPr 内前节 sectPr；null=该节缺 pgMar） */
  layout?: { sectionCount: number; marginsTwips: Array<{ top: number | null; bottom: number | null; left: number | null; right: number | null } | null> };
}

export const MAX_SYNC_DOCX_BYTES = 32 * 1024 * 1024;
export const DEFAULT_DOCX_ENTRY_LIMIT = 2000;
export const DEFAULT_PDF_MAX_PAGES = 200;

export function sha256Of(buffer: Buffer): string {
  return `sha256:${createHash('sha256').update(buffer).digest('hex')}`;
}

// ---------------------------------------------------------------------------
// DOCX（真 XML 解析）
// ---------------------------------------------------------------------------

interface OrderedNode {
  [tagName: string]: OrderedNode[] | string | Record<string, string> | undefined;
  ':@'?: Record<string, string>;
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  preserveOrder: true,
  ignoreDeclaration: true,
  ignorePiTags: true,
  textNodeName: '#text',
  trimValues: false,
  // 审查问题 2（第三轮）：禁止文本/属性自动类型转换——
  // "001.50" 不得变 1.5，前导零/末尾零/长编号必须逐字保真（证据引文口径）。
  parseTagValue: false,
  parseAttributeValue: false,
});

function nodeTag(node: OrderedNode): string {
  const keys = Object.keys(node).filter(k => k !== ':@');
  return keys[0] ?? '';
}

function nodeChildren(node: OrderedNode): OrderedNode[] {
  const tag = nodeTag(node);
  const value = node[tag];
  return Array.isArray(value) ? value : [];
}

function nodeAttr(node: OrderedNode, name: string): string | undefined {
  return node[':@']?.[`@_${name}`];
}

/** 在解析树上统一选择现行内容。保留空行节点，以免后续单元格坐标前移。 */
function selectCurrentView(nodes: OrderedNode[]): void {
  for (const node of nodes) {
    const tag = nodeTag(node);
    if (tag === '#text') continue;
    const children = nodeChildren(node);
    // 行删除（trPr/del）与单元格删除（tcPr/cellDel）同属删除修订，一律不进现行视图。
    const rowDeleted = tag === 'tr' && !!findChild(nodeChildren(findChild(children, 'trPr') ?? {}), 'del');
    const cellDeleted = tag === 'tc' && !!findChild(nodeChildren(findChild(children, 'tcPr') ?? {}), 'cellDel');
    if (tag === 'del' || tag === 'moveFrom' || tag === 'delText' || tag === 'instrText'
      || rowDeleted || cellDeleted) {
      node[tag] = [];
      continue;
    }
    if (tag === 'AlternateContent') {
      const selected = findChild(children, 'Choice') ?? findChild(children, 'Fallback');
      node[tag] = selected ? nodeChildren(selected) : [];
    }
    selectCurrentView(nodeChildren(node));
  }
}

function collectText(nodes: OrderedNode[]): string {
  return nodes.map(node => nodeTag(node) === '#text'
    ? String(node['#text'] ?? '') : collectText(nodeChildren(node))).join('');
}

function findChild(nodes: OrderedNode[], tag: string): OrderedNode | undefined {
  return nodes.find(n => nodeTag(n) === tag);
}

/** 直接格式事实（仅直接属性；继承不解析）。
 * 审查修复三轮：扫描**全部后代**非空文本 run（含 hyperlink/ins 等包裹结构）；
 * 存在非空文本但字号无法确定的 run → szUnresolved（不得凭其他 run 判整段通过）；
 * 多个不同直接字号 → szMixed。 */
function paraFormatting(pChildren: OrderedNode[]): { szHalfPt?: number; szMixed?: boolean; szUnresolved?: boolean; szHalfPtValues?: number[]; firstLineTwips?: number } {
  const out: { szHalfPt?: number; szMixed?: boolean; szUnresolved?: boolean; szHalfPtValues?: number[]; firstLineTwips?: number } = {};
  const ppr = findChild(pChildren, 'pPr');
  if (ppr) {
    const ind = findChild(nodeChildren(ppr), 'ind');
    const firstLine = ind ? nodeAttr(ind, 'firstLine') : undefined;
    if (firstLine !== undefined && /^\d+$/.test(firstLine)) out.firstLineTwips = Number(firstLine);
  }
  const szValues: number[] = [];
  let unresolved = false;
  const walkRuns = (nodes: OrderedNode[]): void => {
    for (const node of nodes) {
      const tag = nodeTag(node);
      if (tag === 'r') {
        const runChildren = nodeChildren(node);
        const tText = collectText(runChildren);
        if (tText.trim()) {
          const rpr = findChild(runChildren, 'rPr');
          const sz = rpr ? findChild(nodeChildren(rpr), 'sz') : undefined;
          const val = sz ? nodeAttr(sz, 'val') : undefined;
          if (val !== undefined && /^\d+$/.test(val)) szValues.push(Number(val));
          else unresolved = true;
        }
      } else if (tag !== '#text' && tag !== 'pPr') {
        walkRuns(nodeChildren(node));
      }
    }
  };
  walkRuns(pChildren);
  if (unresolved) out.szUnresolved = true;
  if (szValues.length > 0) {
    const unique = [...new Set(szValues)];
    out.szHalfPtValues = unique;
    if (unique.length === 1 && !unresolved) out.szHalfPt = unique[0];
    else if (unique.length > 1) out.szMixed = true;
  }
  return out;
}

/** 段落 pPr 内的 sectPr（Word 多节文档的前节属性位置）；返回 pgMar twips 或 null。 */
function paragraphSectMargins(pChildren: OrderedNode[]): { top: number; bottom: number; left: number; right: number } | null | undefined {
  const ppr = findChild(pChildren, 'pPr');
  if (!ppr) return undefined;
  const sect = findChild(nodeChildren(ppr), 'sectPr');
  if (!sect) return undefined;
  return sectMargins(sect);
}

function sectMargins(sect: OrderedNode): { top: number | null; bottom: number | null; left: number | null; right: number | null } | null {
  const pgMar = findChild(nodeChildren(sect), 'pgMar');
  if (!pgMar) return null;
  // 审查修复三轮：按侧保留"未知"（null），不得以 0 代替缺失/非法属性
  const num = (name: string): number | null => {
    const v = nodeAttr(pgMar, name);
    return v !== undefined && /^-?\d+$/.test(v) ? Number(v) : null;
  };
  return { top: num('top'), bottom: num('bottom'), left: num('left'), right: num('right') };
}

function headingLevelOf(pChildren: OrderedNode[]): number | null {
  const ppr = findChild(pChildren, 'pPr');
  if (!ppr) return null;
  const pprChildren = nodeChildren(ppr);
  const pStyle = findChild(pprChildren, 'pStyle');
  if (pStyle) {
    const val = nodeAttr(pStyle, 'val') ?? '';
    const heading = /^(?:Heading|heading)(\d)$/.exec(val);
    if (heading) return Number(heading[1]);
    const cn = /^标题\s*(\d)$/.exec(val);
    if (cn) return Number(cn[1]);
  }
  const outline = findChild(pprChildren, 'outlineLvl');
  if (outline) {
    const val = Number(nodeAttr(outline, 'val'));
    if (Number.isInteger(val)) return val + 1;
  }
  return null;
}

/** 内容载体分类（审查五轮 1）：区分"内容未被读入"与"读入但渲染依赖"，
 * 与无文本标记（bookmarkStart/proofErr 等，忽略不登记）分开。
 * 载体出现在顶层/表格/段落任何深度都登记缺口 → partial。 */
const CARRIERS_UNREAD = new Set(['altChunk', 'subDoc', 'object']);
const CARRIERS_RENDER_DEPENDENT = new Set(['sdt', 'txbxContent', 'customXml', 'fldSimple', 'smartTag', 'pict', 'AlternateContent']);

/** 递归扫描全树登记内容载体（含表格单元格/段落 run 内部）。 */
function scanContentCarriers(nodes: OrderedNode[], unreadFound: Set<string>, degradedFound: Set<string>): void {
  for (const node of nodes) {
    const tag = nodeTag(node);
    if (CARRIERS_UNREAD.has(tag)) unreadFound.add(tag);
    else if (CARRIERS_RENDER_DEPENDENT.has(tag)) degradedFound.add(tag);
    if (tag !== '#text') scanContentCarriers(nodeChildren(node), unreadFound, degradedFound);
  }
}

/** 复核 P0-4：收集正文实际引用的脚注/尾注 ID（按部件）。 */
function extractNoteRefIds(nodes: OrderedNode[], kind: 'footnoteReference' | 'endnoteReference'): Set<string> {
  const ids = new Set<string>();
  const walk = (list: OrderedNode[]): void => {
    for (const node of list) {
      const tag = nodeTag(node);
      if (tag === kind) {
        const id = nodeAttr(node, 'id');
        if (id !== undefined) ids.add(id);
      } else if (tag !== '#text') {
        walk(nodeChildren(node));
      }
    }
  };
  walk(nodes);
  return ids;
}

/** 复核 P0-4：全树扫描登记删除修订（del/delText）、移出修订（moveFrom）、插入修订（ins）、域代码（fldChar/instrText）、图像（drawing/pict/v:imagedata）与脚注引用（footnoteReference/endnoteReference）。 */
interface RevisionScanResult {
  hasDeletions: boolean;
  hasMoveFrom: boolean;
  hasInsertions: boolean;
  hasFieldCodes: boolean;
  hasImages: boolean;
  hasFootnoteRefs: boolean;
  hasEndnoteRefs: boolean;
}

function scanRevisionsAndCarriers(nodes: OrderedNode[]): RevisionScanResult {
  const out: RevisionScanResult = {
    hasDeletions: false, hasMoveFrom: false, hasInsertions: false, hasFieldCodes: false, hasImages: false,
    hasFootnoteRefs: false, hasEndnoteRefs: false,
  };
  const walk = (list: OrderedNode[]): void => {
    for (const node of list) {
      const tag = nodeTag(node);
      if (tag === 'del' || tag === 'delText') out.hasDeletions = true;
      else if (tag === 'moveFrom') out.hasMoveFrom = true;
      else if (tag === 'ins') out.hasInsertions = true;
      else if (tag === 'instrText' || tag === 'fldChar' || tag === 'fldSimple') out.hasFieldCodes = true;
      else if (tag === 'drawing' || tag === 'pict' || tag === 'v:imagedata') out.hasImages = true;
      else if (tag === 'footnoteReference') out.hasFootnoteRefs = true;
      else if (tag === 'endnoteReference') out.hasEndnoteRefs = true;
      if (tag !== '#text') walk(nodeChildren(node));
    }
  };
  walk(nodes);
  return out;
}

/** 未识别但可能含文本的结构：显式登记，不静默丢内容。 */
const UNKNOWN_STRUCTURE_TAGS = new Set(['sdt', 'txbxContent', 'customXml', 'fldSimple', 'smartTag']);

interface DocxWalkState {
  blocks: SourceBlock[];
  sectionPath: string[];
  unreadCarriers: Set<string>;
  degradedCarriers: Set<string>;
  tableCounter: number;
  marginsTwips: Array<{ top: number; bottom: number; left: number; right: number }>;
}

function walkTable(
  tblChildren: OrderedNode[],
  bodyIndex: number,
  tableIndexPath: number[],
  state: DocxWalkState,
): void {
  const tableBlockId = `t-${tableIndexPath.join('.')}`;
  state.blocks.push({
    sourceId: '',
    blockId: tableBlockId,
    order: state.blocks.length,
    type: SourceBlockType.Table,
    text: collectText(tblChildren),
    sectionPath: [...state.sectionPath],
    anchor: { kind: BlockAnchorKind.Docx, bodyIndex, tableIndex: tableIndexPath[0], nestedPath: tableIndexPath.slice(1) },
    parseMethod: ParseMethod.Native,
  });
  let rowIndex = 0;
  for (const row of tblChildren.filter(n => nodeTag(n) === 'tr')) {
    let cellIndex = 0;
    for (const cell of nodeChildren(row).filter(n => nodeTag(n) === 'tc')) {
      const cellChildren = nodeChildren(cell);
      const nestedTables = cellChildren.filter(n => nodeTag(n) === 'tbl');
      const text = collectText(cellChildren.filter(n => nodeTag(n) !== 'tbl'));
      if (text.trim()) {
        state.blocks.push({
          sourceId: '',
          blockId: `${tableBlockId}-r${rowIndex}-c${cellIndex}`,
          order: state.blocks.length,
          type: SourceBlockType.Cell,
          text,
          sectionPath: [...state.sectionPath],
          anchor: {
            kind: BlockAnchorKind.Docx, bodyIndex,
            tableIndex: tableIndexPath[0], rowIndex, cellIndex,
            nestedPath: tableIndexPath.slice(1),
          },
          parseMethod: ParseMethod.Native,
        });
      }
      // 嵌套表格：递归处理，锚点带完整路径（审查问题 6 反例）
      for (const nested of nestedTables) {
        state.tableCounter += 1;
        walkTable(nodeChildren(nested), bodyIndex, [...tableIndexPath, state.tableCounter], state);
      }
      cellIndex += 1;
    }
    rowIndex += 1;
  }
}

export async function parseDocxEvidenceInline(
  buffer: Buffer,
  fileName: string,
  filePath: string,
  entryLimit: number = DEFAULT_DOCX_ENTRY_LIMIT,
): Promise<EvidenceParseResult> {
  const contentHash = sha256Of(buffer);
  const baseDoc: SourceDocument = {
    id: '',
    fileName,
    path: filePath,
    contentHash,
    role: SourceDocumentRole.Unknown,
    format: EvidenceFormat.Docx,
    readStatus: SourceReadStatus.Pending,
  };
  const failed = (reason: string, coverage?: Partial<SourceCoverage>): EvidenceParseResult => ({
    document: { ...baseDoc, readStatus: SourceReadStatus.Failed, readFailureReason: reason },
    blocks: [],
    coverage: { sourceId: '', blocksTotal: 0, ...coverage },
  });

  if (buffer.byteLength > PARSE_LIMITS.maxInputBytes) {
    return failed(`文件超过解析大小上限（${Math.round(PARSE_LIMITS.maxInputBytes / 1024 / 1024)}MB）`);
  }

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch (error) {
    return failed(`不是有效的 OOXML 包: ${error instanceof Error ? error.message : String(error)}`);
  }
  const entries = Object.keys(zip.files);
  if (entries.length > entryLimit) {
    return failed(`OOXML 条目数 ${entries.length} 超过限制 ${entryLimit}`, {
      truncation: { limit: entryLimit, actual: entries.length, unit: 'zip-entries' },
    });
  }
  const parts = new Map<string, string>();
  for (const entry of entries.filter(name => DOCX_PART.test(name))) {
    parts.set(entry, await zip.file(entry)!.async('string'));
  }
  return parseDocxParts(parts, baseDoc);
}

const DOCX_PART = /^word\/(document|(?:header|footer)\d*|footnotes|endnotes)\.xml$/;

/** 旧快照同步加载时只展开证据部件，大文件需重新发起异步提取。 */
export function rebuildDocxEvidence(buffer: Buffer, source: SourceDocument): EvidenceParseResult {
  if (sha256Of(buffer) !== source.contentHash) throw new Error('来源内容已变化');
  let count = 0;
  let bytes = 0;
  const selected = unzipSync(buffer, { filter: entry => {
    if (++count > DEFAULT_DOCX_ENTRY_LIMIT) throw new Error('来源条目过多');
    if (!DOCX_PART.test(entry.name)) return false;
    bytes += entry.originalSize;
    if (bytes > MAX_SYNC_DOCX_BYTES) throw new Error('证据部件过大');
    return true;
  } });
  const parts = new Map(Object.entries(selected).map(([name, data]) => [name, Buffer.from(data).toString('utf8')]));
  return parseDocxParts(parts, source);
}

/** DOCX 证据解析入口：生产环境按需 spawn 隔离子进程，测试/缺产物时内联回退。 */
export async function parseDocxEvidence(
  buffer: Buffer,
  fileName: string,
  filePath: string,
  entryLimit: number = DEFAULT_DOCX_ENTRY_LIMIT,
): Promise<EvidenceParseResult> {
  return parseEvidenceIsolated(
    { kind: 'docx', buffer, fileName, filePath, entryLimit },
    () => parseDocxEvidenceInline(buffer, fileName, filePath, entryLimit),
  );
}

function parseDocxParts(parts: Map<string, string>, baseDoc: SourceDocument): EvidenceParseResult {
  const failed = (readFailureReason: string): EvidenceParseResult => ({
    document: { ...baseDoc, readStatus: SourceReadStatus.Failed, readFailureReason },
    blocks: [], coverage: { sourceId: baseDoc.id, blocksTotal: 0 },
  });
  const xml = parts.get('word/document.xml');
  if (!xml) return failed('缺少 word/document.xml');
  const validation = XMLValidator.validate(xml);
  if (validation !== true) {
    return failed(`document.xml 非良构 XML: ${JSON.stringify(validation.err)}`);
  }

  let parsed: OrderedNode[];
  try {
    parsed = xmlParser.parse(xml) as OrderedNode[];
  } catch (error) {
    return failed(`XML 解析失败: ${error instanceof Error ? error.message : String(error)}`);
  }
  const documentNode = findChild(parsed, 'document');
  const bodyNode = documentNode ? findChild(nodeChildren(documentNode), 'body') : undefined;
  if (!bodyNode) return failed('缺少 w:body');

  const state: DocxWalkState = { blocks: [], sectionPath: [], unreadCarriers: new Set(), degradedCarriers: new Set(), tableCounter: 0, marginsTwips: [] };
  // 审查五轮 1：全树递归登记内容载体（顶层/表格/段落内部均覆盖）
  scanContentCarriers(parsed, state.unreadCarriers, state.degradedCarriers);
  const revision = scanRevisionsAndCarriers(parsed);
  selectCurrentView(parsed);
  let bodyIndex = 0;
  for (const child of nodeChildren(bodyNode)) {
    const tag = nodeTag(child);
    const children = nodeChildren(child);
    if (tag === 'p') {
      const text = collectText(children);
      // 段落内分节（前节 sectPr 在 pPr 内）：计入节数与页边距序列
      const paraSect = paragraphSectMargins(children);
      if (paraSect !== undefined) state.marginsTwips.push(paraSect);
      if (text.trim()) {
        const level = headingLevelOf(children);
        if (level !== null) {
          state.sectionPath.length = Math.max(0, level - 1);
          state.sectionPath[level - 1] = text.trim();
        }
        state.blocks.push({
          sourceId: '',
          blockId: `b-${bodyIndex}`,
          order: state.blocks.length,
          type: level !== null ? SourceBlockType.Heading : SourceBlockType.Paragraph,
          text,
          sectionPath: level !== null ? state.sectionPath.slice(0, level - 1) : [...state.sectionPath],
          anchor: { kind: BlockAnchorKind.Docx, bodyIndex },
          parseMethod: ParseMethod.Native,
          formatting: paraFormatting(children),
        });
      }
      bodyIndex += 1;
    } else if (tag === 'tbl') {
      state.tableCounter += 1;
      walkTable(children, bodyIndex, [state.tableCounter], state);
      bodyIndex += 1;
    } else if (tag === 'sectPr') {
      // 末节 sectPr；缺 pgMar 记 null（回验判 uncheckable，不默认为 0 通过）
      state.marginsTwips.push(sectMargins(child));
    } else if (UNKNOWN_STRUCTURE_TAGS.has(tag)) {
      state.degradedCarriers.add(tag);
      const text = collectText(children);
      if (text.trim()) {
        state.blocks.push({
          sourceId: '',
          blockId: `u-${bodyIndex}`,
          order: state.blocks.length,
          type: SourceBlockType.Paragraph,
          text,
          sectionPath: [...state.sectionPath],
          anchor: { kind: BlockAnchorKind.Docx, bodyIndex },
          parseMethod: ParseMethod.Native,
          needsReview: true,
        });
      }
      bodyIndex += 1;
    }
    // 其余顶层标签（bookmarkStart 等零文本标记）不产块、不计缺口
  }

  // 页眉/页脚：独立 part 锚点（bodyIndex=-1）
  for (const [entry, partXml] of parts) {
    const partMatch = /^word\/(header|footer)(\d*)\.xml$/.exec(entry);
    if (!partMatch) continue;
    if (XMLValidator.validate(partXml) !== true) {
      state.unreadCarriers.add(`${partMatch[1]}${partMatch[2]}(非良构，解析失败)`);
      continue;
    }
    const partParsed = xmlParser.parse(partXml) as OrderedNode[];
    scanContentCarriers(partParsed, state.unreadCarriers, state.degradedCarriers);
    const flags = scanRevisionsAndCarriers(partParsed);
    if (flags.hasImages) state.unreadCarriers.add(entry + ' 图片未识别');
    if (flags.hasDeletions || flags.hasMoveFrom) state.degradedCarriers.add(entry + ' 含删除或移出修订');
    selectCurrentView(partParsed);
    const text = collectText(partParsed);
    if (!text.trim()) continue;
    state.blocks.push({
      sourceId: '',
      blockId: `part-${partMatch[1]}${partMatch[2]}`,
      order: state.blocks.length,
      type: SourceBlockType.Paragraph,
      text,
      sectionPath: [partMatch[1]],
      anchor: { kind: BlockAnchorKind.Docx, bodyIndex: -1, part: `${partMatch[1]}${partMatch[2]}` },
      parseMethod: ParseMethod.Native,
    });
  }

  // 脚注/尾注：按正文实际引用的 ID 读取真实内容（复核 P0-4：孤儿脚注/ID 不匹配不产出可引用块）。
  const footnoteRefIds = extractNoteRefIds(parsed, 'footnoteReference');
  const endnoteRefIds = extractNoteRefIds(parsed, 'endnoteReference');
  for (const [entry, partXml] of parts) {
    const fnMatch = /^word\/(footnotes|endnotes)\.xml$/.exec(entry);
    if (!fnMatch) continue;
    if (XMLValidator.validate(partXml) !== true) {
      state.unreadCarriers.add(`${fnMatch[1]}(非良构，解析失败)`);
      continue;
    }
    const fnParsed = xmlParser.parse(partXml) as OrderedNode[];
    scanContentCarriers(fnParsed, state.unreadCarriers, state.degradedCarriers);
    const flags = scanRevisionsAndCarriers(fnParsed);
    if (flags.hasImages) state.unreadCarriers.add(entry + ' 图片未识别');
    if (flags.hasDeletions || flags.hasMoveFrom) state.degradedCarriers.add(entry + ' 含删除或移出修订');
    selectCurrentView(fnParsed);
    const partKind = fnMatch[1];
    const expectedRefs = partKind === 'footnotes' ? footnoteRefIds : endnoteRefIds;
    // 顶层是 <w:footnotes>/<w:endnotes> 元素，footnote/endnote 节点嵌套其下，递归收集。
    const collectNotes = (nodes: OrderedNode[]): void => {
      for (const node of nodes) {
        const tag = nodeTag(node);
        if (tag === 'footnote' || tag === 'endnote') {
          const fnId = nodeAttr(node, 'id');
          // 分隔符/续分隔符无 id 或为 -1/0，跳过
          if (fnId === undefined || fnId === '-1' || fnId === '0') continue;
          // 仅当正文实际引用了该 ID 才产出块；否则是孤儿脚注，不产出可引用证据。
          if (!expectedRefs.has(fnId)) continue;
          const text = collectText(nodeChildren(node));
          if (text.trim()) {
            state.blocks.push({
              sourceId: '',
              blockId: `${partKind}-${fnId}`,
              order: state.blocks.length,
              type: SourceBlockType.Paragraph,
              text,
              sectionPath: [partKind],
              anchor: { kind: BlockAnchorKind.Docx, bodyIndex: -1, part: `${partKind}@${fnId}` },
              parseMethod: ParseMethod.Native,
            });
          }
        } else if (tag !== '#text') {
          collectNotes(nodeChildren(node));
        }
      }
    };
    collectNotes(fnParsed);
    // 正文引用但部件缺失该 ID → 报具体缺口
    for (const refId of expectedRefs) {
      const exists = (() => {
        const walk = (list: OrderedNode[]): boolean => {
          for (const node of list) {
            const t = nodeTag(node);
            if ((t === 'footnote' || t === 'endnote') && nodeAttr(node, 'id') === refId) return true;
            if (t !== '#text' && walk(nodeChildren(node))) return true;
          }
          return false;
        };
        return walk(fnParsed);
      })();
      if (!exists) {
        state.unreadCarriers.add(`${partKind}@${refId}(正文引用但部件缺失该脚注)`);
      }
    }
  }

  if (footnoteRefIds.size && !parts.has('word/footnotes.xml')) state.unreadCarriers.add('缺少脚注部件 ' + [...footnoteRefIds].join(','));
  if (endnoteRefIds.size && !parts.has('word/endnotes.xml')) state.unreadCarriers.add('缺少尾注部件 ' + [...endnoteRefIds].join(','));
  const unreadList = [...state.unreadCarriers];
  const degradedList = [...state.degradedCarriers];
  if (revision.hasDeletions) degradedList.push('del/删除修订（历史视图，当前视图已排除删除文本）');
  if (revision.hasMoveFrom) degradedList.push('moveFrom/移出修订（历史视图，当前视图已排除移出文本）');
  // ins（插入修订）在当前视图可见，不降级；仅存在未决删除修订时正文才需转人工确认。
  if (revision.hasFieldCodes) degradedList.push('fldChar/域代码（指令文本不作为证据）');
  if (revision.hasImages) unreadList.push('drawing/图像（正文图片未识别，内容缺失）');
  if (revision.hasFootnoteRefs) degradedList.push('footnoteReference/脚注引用（内容见 footnotes 部件）');
  if (revision.hasEndnoteRefs) degradedList.push('endnoteReference/尾注引用（内容见 endnotes 部件）');

  const budget = enforceParseTextBudget(state.blocks);
  const partial = unreadList.length > 0 || degradedList.length > 0 || budget.exceeded;
  const reasons: string[] = [];
  if (unreadList.length > 0) reasons.push(`未读取内容载体：${unreadList.join('、')}（内容缺失，未读到不等于不存在）`);
  if (degradedList.length > 0) reasons.push(`降级提取结构：${degradedList.join('、')}（读到了文本但无法可靠还原结构/版面）`);
  if (budget.exceeded) reasons.push('解析文本超过 16MB 上限，已截断');
  return {
    document: {
      ...baseDoc,
      readStatus: partial ? SourceReadStatus.Partial : SourceReadStatus.Parsed,
      readFailureReason: reasons.length > 0 ? reasons.join('；') : undefined,
    },
    blocks: budget.blocks,
    layout: { sectionCount: state.marginsTwips.length, marginsTwips: state.marginsTwips },
    coverage: {
      sourceId: '',
      blocksTotal: budget.blocks.length,
      unparsedRegions: partial ? [
        ...unreadList.map(t => `内容载体 ${t} 未读取`),
        ...degradedList.map(t => `结构 ${t} 按纯文本降级提取`),
        ...(budget.exceeded ? ['解析文本超过 16MB 上限，后续内容已截断'] : []),
      ] : undefined,
    },
  };
}

// ---------------------------------------------------------------------------
// PDF（逐页缺口识别）
// ---------------------------------------------------------------------------

function resolvePdfjsAssetDirs(): { cMapUrl?: string; cMapPacked?: boolean; standardFontDataUrl?: string } {
  try {
    const pdfRoot = path.dirname(require.resolve('pdfjs-dist/package.json'));
    return {
      cMapUrl: path.join(pdfRoot, 'cmaps') + path.sep,
      cMapPacked: true,
      standardFontDataUrl: path.join(pdfRoot, 'standard_fonts') + path.sep,
    };
  } catch {
    return {};
  }
}

/** PDF 逐页证据解析实现：页号映射 + 逐页空文本/失败/截断缺口（审查问题 1）。 */
export async function parsePdfEvidenceInline(
  buffer: Buffer,
  fileName: string,
  filePath: string,
  maxPages: number = DEFAULT_PDF_MAX_PAGES,
): Promise<EvidenceParseResult> {
  const contentHash = sha256Of(buffer);
  const baseDoc: SourceDocument = {
    id: '',
    fileName,
    path: filePath,
    contentHash,
    role: SourceDocumentRole.Unknown,
    format: EvidenceFormat.Pdf,
    readStatus: SourceReadStatus.Pending,
  };
  const failed = (reason: string): EvidenceParseResult => ({
    document: { ...baseDoc, readStatus: SourceReadStatus.Failed, readFailureReason: reason },
    blocks: [],
    coverage: { sourceId: '', blocksTotal: 0 },
  });
  if (buffer.byteLength > PARSE_LIMITS.maxInputBytes) {
    return failed(`文件超过解析大小上限（${Math.round(PARSE_LIMITS.maxInputBytes / 1024 / 1024)}MB）`);
  }
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  // CMaps/标准字体目录必传：中文 PDF 常用 CID 编码且不内嵌 ToUnicode，缺 CMaps 时
  // pdfjs 解不出文本，会把有文本层的 PDF 误判为扫描件（P1 自然触发验收实测事故）。
  let doc: Awaited<ReturnType<typeof pdfjs.getDocument>['promise']>;
  try {
    doc = await pdfjs.getDocument({
      data: new Uint8Array(buffer),
      useSystemFonts: true,
      ...resolvePdfjsAssetDirs(),
    }).promise;
  } catch (error) {
    if (!isByteRejection(error)) throw error;
    const errorName = typeof error === 'object' && error !== null && 'name' in error ? String((error as { name: unknown }).name) : '';
    const masked = errorName === 'PasswordException'
      ? 'PDF 受密码保护，无法读取'
      : 'PDF 文件损坏或无法解析';
    return failed(masked);
  }
  const totalPages = doc.numPages;
  const pageLimit = Math.min(totalPages, maxPages);
  let processedPages = 0;
  let timedOut = false;
  const startedAt = Date.now();
  const blocks: SourceBlock[] = [];
  const failedPages: Array<{ page: number; reason: string }> = [];
  const reviewPages: Array<{ page: number; reason: string }> = [];
  let pagesWithText = 0;
  for (let page = 1; page <= pageLimit; page += 1) {
    if (Date.now() - startedAt > PARSE_LIMITS.timeoutMs) {
      timedOut = true;
      break;
    }
    processedPages += 1;
    try {
      const pdfPage = await doc.getPage(page);
      const content = await pdfPage.getTextContent();
      const text = content.items
        .map((item: unknown) => (typeof item === 'object' && item !== null && 'str' in item ? String((item as { str: unknown }).str) : ''))
        .join(' ');
      const hasText = text.replace(/\s+/g, '').length > 0;
      if (hasText) pagesWithText += 1;
      if (!hasText) {
        // 逐页缺口：无法区分空白页与扫描页 → 待复核（部分扫描不得判为完整解析）
        reviewPages.push({ page, reason: '无文本：空白页或扫描页，待复核（本机 OCR 不可用）' });
      }
      const annotations: readonly unknown[] = await pdfPage.getAnnotations().catch((): unknown[] => []);
      const formFields = extractPdfFormFields(annotations);
      const formText = formFields.map(field => `${field.name}: ${field.value}`).join('\n');
      blocks.push({
        sourceId: '',
        blockId: `p-${page}`,
        order: blocks.length,
        type: SourceBlockType.Paragraph,
        text: formText ? (text ? `${text}\n${formText}` : formText) : text,
        anchor: { kind: BlockAnchorKind.Pdf, page },
        parseMethod: ParseMethod.Native,
        needsReview: !hasText,
      });
    } catch (error) {
      failedPages.push({ page, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  await doc.destroy();

  const truncated = totalPages > processedPages;
  const budget = enforceParseTextBudget(blocks);
  const finalBlocks = budget.blocks;
  const fullyScanned = processedPages > 0 && pagesWithText === 0;
  const partial = truncated || timedOut || budget.exceeded || failedPages.length > 0 || reviewPages.length > 0;
  const reasons: string[] = [];
  if (truncated) reasons.push(`maxPages 截断：${processedPages}/${totalPages} 页`);
  if (timedOut) reasons.push(`解析超时：已处理 ${processedPages}/${totalPages} 页`);
  if (budget.exceeded) reasons.push('解析文本超过 16MB 上限，已截断');
  if (fullyScanned) reasons.push('全文档无文本层（疑似扫描件），OCR 待复核');
  else if (reviewPages.length > 0) reasons.push(`${reviewPages.length} 页无文本（空白或扫描，待复核）：第 ${reviewPages.map(p => p.page).join('、')} 页`);
  if (failedPages.length > 0) reasons.push(`${failedPages.length} 页解析失败`);

  return {
    document: {
      ...baseDoc,
      pageCount: totalPages,
      readStatus: partial ? SourceReadStatus.Partial : SourceReadStatus.Parsed,
      readFailureReason: reasons.length > 0 ? reasons.join('；') : undefined,
    },
    blocks: finalBlocks,
    coverage: {
      sourceId: '',
      totalPages,
      processedPages,
      failedPages: failedPages.length > 0 ? failedPages : undefined,
      reviewPages: reviewPages.length > 0 ? reviewPages : undefined,
      truncation: truncated ? { limit: maxPages, actual: totalPages, unit: 'pages' } : undefined,
      blocksTotal: finalBlocks.length,
      unparsedRegions: (() => {
        const regions: string[] = [];
        if (fullyScanned) regions.push('全文档无文本层');
        if (timedOut) regions.push('解析超时，后续页面未读取');
        if (budget.exceeded) regions.push('解析文本超过 16MB 上限，后续内容已截断');
        return regions.length > 0 ? regions : undefined;
      })(),
    },
  };
}

/** PDF 证据解析入口：生产环境按需 spawn 隔离子进程，测试/缺产物时内联回退。 */
export async function parsePdfEvidence(
  buffer: Buffer,
  fileName: string,
  filePath: string,
  maxPages: number = DEFAULT_PDF_MAX_PAGES,
): Promise<EvidenceParseResult> {
  return parseEvidenceIsolated(
    { kind: 'pdf', buffer, fileName, filePath, maxPages },
    () => parsePdfEvidenceInline(buffer, fileName, filePath, maxPages),
  );
}
