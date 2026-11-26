/**
 * OpenClaw MEMORY.md file-based memory management.
 *
 * Reads and writes the curated long-term memory file that OpenClaw's
 * memory_search / memory_get tools index automatically.
 *
 * The file is modelled as an ordered list of segments:
 *  - `entry` segments: one memory block — a top-level bullet together with
 *    its indented/lazy continuation lines, or a paragraph of prose lines.
 *  - `verbatim` segments: everything else (headings, blank lines, fenced
 *    code blocks). Preserved byte-for-byte on writes.
 *
 * `##`+ headings assign a section to the entries that follow them. Write
 * operations are surgical (append / replace-in-place / remove one block);
 * untouched segments are never re-serialised.
 */

import crypto from 'crypto';
import { app } from 'electron';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { type MemoryEditVersion, MemoryErrorCode, type MemorySupersessionSource, MemoryWrite } from '../../shared/memory/constants';
import { normalizeSemanticKey, scoreSimilarity } from './memoryDedup';
import {
  assertMemoryPathSafe,
  assertMemoryRevision,
  hashMemoryFileContent,
  MemoryFileError,
  readMemoryContent,
  withMemoryFileLockSync,
  writeMemoryFileAtomicSync,
} from './memoryFileAtomic';

const TAG = '[OpenClaw Memory]';

/**
 * MEMORY.md 语义去重的判定阈值。
 *
 * **不是** `memoryDedup.NEAR_DUPLICATE_MIN_SCORE`（0.82）。那个值是给
 * SQLite 路径定的，本文件实测后不能用，原因见下。
 *
 * 2026-11-19 用 15 组「最小对比对」（同句式只换一个关键成分：人名、编号、
 * 日期、IP、否定词）量了两类文本的分数分布：
 *
 * | 类别 | 分数区间 |
 * |---|---|
 * | **不同事实**（必须不判重） | 0.7222 – **0.8947** |
 * | **同一事实**（希望判重） | **0.8333** – 1.0000 |
 *
 * 两者**重叠**（0.8333–0.8947）。也就是说：**没有任何阈值能同时做到
 * 「不漏判」和「不误杀」**。0.82 落在不同事实的区间里，必然误杀——
 * 实测会被吞掉的有：
 *
 * ```
 * 0.8947  我喜欢深色模式…调试代码  ≠  我喜欢浅色模式…调试代码
 * 0.8889  项目 A 的负责人是张三  ≠  项目 B 的负责人是张三
 * 0.8750  第 0 条记忆：…编号 0   ≠  第 7 条记忆：…编号 7
 * 0.8696  这是个阻塞上线的严重问题  ≠  这不是个阻塞上线的严重问题
 * 0.8462  用户偏好中文回复  ≠  用户偏好英文回复
 * ```
 *
 * 取 **0.94**：在实测样本上与不同事实（上限 0.8947）留出 0.045 的余量，
 * 同时仍能拦住「归一化后相同」（1.0）与人称前缀改写（0.9492–0.9714）。
 *
 * **代价必须说清楚**：0.94 只能拦住**近乎逐字**的重复。换词改写
 *（"我偏好深色模式" vs "我更喜欢暗色主题"）本来就是 0 分，任何阈值都拦不住。
 * 这不是 bug，是字符 bigram + 词频算法的能力上限；要真正做语义去重必须
 * 换算法（同义词表 / embedding），调阈值救不了。
 *
 * 方向上的取舍：**阈值偏高 = 宁可留两条，也不吞掉一条不同的事实。**
 * 漏判的代价是冗余（用户能看见、能手动删），误杀的代价是静默丢数据。
 */
const MEMORY_SEMANTIC_DUPLICATE_THRESHOLD = 0.94;

/**
 * 参与语义去重的最短归一化长度（去掉空白后计字符）。
 *
 * 兜底用：极短文本上一个字符的差异就能把分数推得很高，而短文本里
 * 「只差一个字」通常恰恰是**不同的事实**（编号、人名、项目名）。
 * 低于这个长度只走精确指纹去重（归一化后完全相同才跳过）。
 */
const SEMANTIC_DEDUP_MIN_LENGTH = 16;

/**
 * 这条文本是否该参与语义判重。
 *
 * 调用方必须传**已归一化**的 key（见 `memoryDedup.scoreSimilarity` 的约定）。
 */
function shouldRunSemanticDedup(normalizedKey: string): boolean {
  return normalizedKey.replace(/\s+/g, '').length >= SEMANTIC_DEDUP_MIN_LENGTH;
}

/**
 * 两条文本是否**只差数字**（编号、日期、端口、版本号、IP 段…）。
 *
 * 为什么这条规则必要：字符 bigram 会被**共享的模板文字**淹没。实测
 * `第 0 条记忆：…编号 0…` vs `第 11 条记忆：…编号 11…` 得 0.9688，
 * 越过任何合理阈值——但这两条说的是**不同的东西**，数字就是内容本身。
 *
 * 判据：把数字全部抹掉后如果两串**完全相同**，说明唯一的差异是数字，
 * 那它们必然是不同的事实（同一个事实不会既写「编号 0」又写「编号 11」）。
 *
 * 这条规则只往「不判重」方向生效，不会增加误杀风险。
 */
function differsOnlyByDigits(left: string, right: string): boolean {
  const stripDigits = (value: string) => value.replace(/\p{N}+/gu, '');
  const leftStripped = stripDigits(left);
  return leftStripped === stripDigits(right) && leftStripped !== left;
}

/**
 * 该候选是否构成近重复。
 *
 * 分数达标**且**不是「只差数字」——后者是不同的事实。
 */
function isMemoryNearDuplicate(currentText: string, incomingText: string, score: number): boolean {
  if (score < MEMORY_SEMANTIC_DUPLICATE_THRESHOLD) return false;
  return !differsOnlyByDigits(
    normalizeSemanticKey(currentText),
    normalizeSemanticKey(incomingText),
  );
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * 条目的机器注解：从可见正文里剥出来、**原样保留**、不参与 `id` 指纹、
 * 不参与语义去重、不暴露给编辑框。
 *
 * 为什么必须分离（`memory_fix.md` §4.7）：引擎 dreaming 会往条目行尾追加
 * 元数据，`entry.text` 若把它当正文，会同时污染三处——
 *
 * 1. `id = sha1(text)` 随 recall 计数漂移 → `updateMemoryEntry` 按 id 定位
 *    找不到 → 用户编辑静默丢失（§2.8.1）
 * 2. `scoreSimilarity` 把逐字相同的元数据模板算成「内容相同」，把 6 条不同
 *    事实的分数抬到 0.95 以上，误杀 5/6（§2.8.2）
 * 3. 编辑框把整行机器字段当正文展示，用户删掉就断链（§2.8.3）
 *
 * **只覆盖行内后缀**。前导的 `<!-- openclaw-memory-promotion:… -->` /
 * `<!-- openclaw-memory-lineage:… -->` 是独立成行的标记，解析时已经归入
 * `verbatim` 段（`HTML_COMMENT_OPEN_RE` 分支），从不进入 `entry.text`，
 * 因此不需要在这里再剥——剥了反而要负责把它写回去，增加出错面。
 */
export interface OpenClawMemoryAnnotations {
  /**
   * 原样后缀（含前导空白）。写回时直接接在可见正文后面，
   * 保证 `text + raw` 与磁盘上的行逐字节相同。
   *
   * 单独存一份而不是从下面三个字段重组：重组会丢失原格式（多余空格、
   * 字段顺序、被截断的 source），而记忆文件是要给引擎再解析的。
   */
  raw: string;
  /** 行尾召回元数据：`[score=… signals=… recalls=… avg=… source=…]`。 */
  recall?: string;
  /** 行尾溯源引用：`Source: memory/…md#L74-L74`（consolidation 分支产出）。 */
  source?: string;
  /** 行尾 carrier 注解：`<!-- trigger: … -->` / `<!-- importance: … -->` / `<!-- project: … -->`。 */
  carriers?: string;
}

export interface OpenClawMemoryEntry {
  /** SHA-1 of the normalised **visible** text – stable across reads. */
  id: string;
  /** Display/edit text: leading bullet marker stripped, engine metadata removed. */
  text: string;
  /** Nearest preceding `##` (or deeper) heading, when present. */
  section?: string;
  /** 从行尾剥出来的机器注解，写回时原样拼回。 */
  annotations?: OpenClawMemoryAnnotations;
}

/**
 * 写入入口的返回值：在条目本身之外附带「这次到底写没写」。
 *
 * 用可选字段而不是 `{ ok, entry }` 联合类型，是为了让所有既有调用方
 *（`entry.id` / `entry.text`）一行不改；新增的判定只看 `duplicate`。
 *
 * 为什么必须能分辨：`addMemoryEntry` 命中近重复时会返回**已存在的那条**，
 * 如果 UI 只看到「一个 entry」就报「已保存」，用户会以为自己的新说法被
 * 接受了，实际落盘的是旧文本——这是静默的数据丢失。
 */
export interface OpenClawMemoryWriteResult extends OpenClawMemoryEntry {
  /** 本次被判定为近重复而**没有落盘**（返回的是已存在的那条）。 */
  duplicate?: boolean;
  /** `duplicate` 为真时，命中的相似度分数（0–1）。 */
  matchScore?: number;
  /** `duplicate` 为真时，命中的已有条目的 id。 */
  matchedId?: string;
  /** This write superseded and removed a previous active memory. */
  replaced?: boolean;
  /** Content fingerprint of the memory removed from active memory. */
  replacedId?: string;
}

export interface MemorySupersessionTarget {
  id?: string;
  text?: string;
  revision?: string;
  entryRef?: number;
}

export interface MemorySupersessionAuditContext {
  historyFilePath: string;
  agentId: string;
  source: MemorySupersessionSource;
}

export interface OpenClawMemoryStats {
  total: number;
}

// ---------------------------------------------------------------------------
// Path resolution
// ---------------------------------------------------------------------------

const DEFAULT_OPENCLAW_WORKSPACE = path.join(os.homedir(), '.openclaw', 'workspace');

/**
 * Return the fixed workspace path for the main agent.
 * All main-agent state files (MEMORY.md, IDENTITY.md, AGENTS.md, etc.) live here,
 * decoupled from the user-visible "working directory" (which is only used as session cwd).
 */
export function getMainAgentWorkspacePath(stateDir: string): string {
  return path.join(stateDir, 'workspace-main');
}

/**
 * Resolve the MEMORY.md path from an agent workspace directory.
 * Falls back to `~/.openclaw/workspace/MEMORY.md` when unset.
 *
 * NOTE: The parameter represents the agent's workspace path (e.g. from
 * `getMainAgentWorkspacePath()`), not the user-visible working directory.
 */
export function resolveMemoryFilePath(workingDirectory: string | undefined): string {
  const dir = (workingDirectory || '').trim();
  return path.join(dir || DEFAULT_OPENCLAW_WORKSPACE, 'MEMORY.md');
}

// ---------------------------------------------------------------------------
// Fingerprinting (matches sqliteStore.ts logic)
// ---------------------------------------------------------------------------

function normalizeForFingerprint(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function fingerprint(text: string): string {
  return crypto.createHash('sha1').update(normalizeForFingerprint(text)).digest('hex');
}

// ---------------------------------------------------------------------------
// Block-level parsing
// ---------------------------------------------------------------------------

const HEADER = '# User Memories';

/** Top-level Markdown bullet at column 0: `- text`. */
const TOP_BULLET_RE = /^-\s+\S/;
/** Any bullet line, indented or not; captures the text after the marker. */
const ANY_BULLET_RE = /^\s*-\s+(.*)$/;
/** Column-0 ATX heading. */
const HEADING_RE = /^(#{1,6})\s+(.*\S)\s*$/;
/** Fenced-code delimiter. */
const FENCE_RE = /^\s*(```|~~~)/;
/** Column-0 HTML comment opener (metadata markers, e.g. OpenClaw memory promotion). */
const HTML_COMMENT_OPEN_RE = /^<!--/;

interface MemorySegment {
  kind: 'entry' | 'verbatim';
  lines: string[];
  entry?: OpenClawMemoryEntry;
}

interface ParsedMemoryFile {
  segments: MemorySegment[];
  /** Section context at end-of-file (where new entries get appended). */
  trailingSection?: string;
}

/** Display/edit text for a block: first-line bullet marker stripped, rest verbatim. */
function blockDisplayText(lines: string[]): string {
  const [first, ...rest] = lines;
  const match = first.match(ANY_BULLET_RE);
  return [match ? match[1] : first, ...rest].join('\n');
}

// ---------------------------------------------------------------------------
// 机器注解剥离（元数据与可见正文分离）
// ---------------------------------------------------------------------------

/**
 * 行尾 carrier：`<!-- trigger: … -->` / `<!-- importance: … -->` / `<!-- project: … -->`。
 *
 * 与引擎 `stripMemoryAnnotationCarriers`（`memory-host-sdk/src/host/curated-annotations.ts`）
 * 覆盖同一组标记，但**不能 import 它**——跨进程、跨构建产物。这里只剥行尾，
 * 中间的 carrier 视为正文（`curated-annotations.ts` 是全局剥，两者刻意不同：
 * 全局剥会改写用户正文里恰好出现的注释，行尾剥不会）。
 */
const TRAILING_CARRIER_RE = /[ \t]*<!--[ \t]*(?:trigger|importance|project)[ \t]*:[^\r\n]*?-->[ \t]*$/iu;

/** 行尾溯源引用：`Source: memory/2026-06-23.md#L74-L74`（consolidation 分支产出）。 */
const TRAILING_SOURCE_RE = /(?:^|[ \t]+)Source:[ \t]+[^\r\n]*#L\d+-L\d+[ \t]*$/iu;

/**
 * 行尾召回元数据：`[score=0.800 signals=3 recalls=4 avg=0.750 source=MEMORY.md:5-5]`。
 *
 * 字段顺序与引擎 `dreaming-consolidation.ts:179` 的剥离正则一致；`signals`
 * 做可选，因为 `short-term-promotion-utils.ts:32` 的检测正则允许省略。
 *
 * 前导空白用 `(?:^|[ \t]+)`：从右往左剥到最后，recall 正好在行首，此时
 * 没有前导空格可吃；若强制要求空格，整行元数据的块会只剥掉 carrier，
 * 留下半截。
 */
const TRAILING_RECALL_RE = /(?:^|[ \t]+)\[[ \t]*score=\d+(?:\.\d+)?[ \t]+(?:signals=\d+[ \t]+)?recalls=\d+[ \t]+avg=\d+(?:\.\d+)?[ \t]+source=[^\]\r\n]*\][ \t]*$/iu;

/**
 * 把块文本拆成「可见正文 + 机器注解」。
 *
 * **只从最后一行剥离**，绝不跨行——carrier 语法是行级的（与引擎
 * `MEMORY_ANNOTATION_CARRIER_RE` 的 `[^\r\n]*?` 一致），跨行剥会把下一条
 * 条目的合法注解误吞。
 *
 * 返回的 `visible` 去掉行尾空白；`annotations.raw` 保留**含前导空白**的
 * 原始后缀，因此 `visible + raw` 与输入逐字节相同（往返测试依赖这一点）。
 *
 * 整行都是元数据时**不剥离**：那说明这条「记忆」本身只有机器字段，剥完是
 * 空串，`serializeEntryLines` 会抛 `Memory text is required`。保留原文至少
 * 能在 UI 里看到并手动删除。
 */
export function splitEntryAnnotations(
  text: string,
): { visible: string; annotations?: OpenClawMemoryAnnotations } {
  const lastNewline = text.lastIndexOf('\n');
  const head = lastNewline >= 0 ? text.slice(0, lastNewline + 1) : '';
  let tail = lastNewline >= 0 ? text.slice(lastNewline + 1) : text;
  if (!tail) return { visible: text };

  const rawParts: string[] = [];
  const recallParts: string[] = [];
  const sourceParts: string[] = [];
  const carrierParts: string[] = [];

  // 从右往左反复剥离：文件里的顺序是 Source → recall → carriers，
  // 所以每一轮都先试 carrier（最右），再 source（最左）。用 unshift 还原正序。
  for (;;) {
    const carrier = tail.match(TRAILING_CARRIER_RE);
    if (carrier?.index !== undefined) {
      rawParts.unshift(carrier[0]);
      carrierParts.unshift(carrier[0].trim());
      tail = tail.slice(0, carrier.index);
      continue;
    }
    const source = tail.match(TRAILING_SOURCE_RE);
    if (source?.index !== undefined) {
      rawParts.unshift(source[0]);
      sourceParts.unshift(source[0].trim());
      tail = tail.slice(0, source.index);
      continue;
    }
    const recall = tail.match(TRAILING_RECALL_RE);
    if (recall?.index !== undefined) {
      rawParts.unshift(recall[0]);
      recallParts.unshift(recall[0].trim());
      tail = tail.slice(0, recall.index);
      continue;
    }
    break;
  }

  if (rawParts.length === 0 || !tail.trim()) return { visible: text };

  return {
    visible: `${head}${tail.replace(/[ \t]+$/u, '')}`,
    annotations: {
      raw: rawParts.join(''),
      ...(recallParts.length > 0 ? { recall: recallParts.join(' ') } : {}),
      ...(sourceParts.length > 0 ? { source: sourceParts.join(' ') } : {}),
      ...(carrierParts.length > 0 ? { carriers: carrierParts.join(' ') } : {}),
    },
  };
}

/** 把注解后缀拼回块行的最后一行。 */
function withAnnotations(lines: string[], annotations?: OpenClawMemoryAnnotations): string[] {
  const raw = annotations?.raw;
  if (!raw || lines.length === 0) return lines;
  const next = [...lines];
  next[next.length - 1] = `${next[next.length - 1]}${raw}`;
  return next;
}

/** 条目还原成可再次写入的文本（可见正文 + 原始注解后缀）。 */
export function formatMemoryEntryText(entry: OpenClawMemoryEntry): string {
  return entry.annotations?.raw ? `${entry.text}${entry.annotations.raw}` : entry.text;
}

function makeEntrySegment(lines: string[], section: string | undefined): MemorySegment {
  const { visible, annotations } = splitEntryAnnotations(blockDisplayText(lines));
  return {
    kind: 'entry',
    lines,
    entry: {
      id: fingerprint(visible),
      text: visible,
      ...(section ? { section } : {}),
      ...(annotations ? { annotations } : {}),
    },
  };
}

function parseMemorySegments(content: string): ParsedMemoryFile {
  const lines = content.split(/\r?\n/);
  const segments: MemorySegment[] = [];
  let verbatim: string[] = [];
  let block: string[] | null = null;
  let section: string | undefined;
  let blockSection: string | undefined;
  let fence: 'verbatim' | 'block' | null = null;
  let inComment = false;

  const flushVerbatim = () => {
    if (verbatim.length > 0) {
      segments.push({ kind: 'verbatim', lines: verbatim });
      verbatim = [];
    }
  };
  const closeBlock = () => {
    if (block) {
      segments.push(makeEntrySegment(block, blockSection));
      block = null;
    }
  };
  const openBlock = (line: string) => {
    closeBlock();
    flushVerbatim();
    blockSection = section;
    block = [line];
  };

  for (const line of lines) {
    if (fence === 'block') {
      block!.push(line);
      if (FENCE_RE.test(line)) fence = null;
      continue;
    }
    if (fence === 'verbatim') {
      verbatim.push(line);
      if (FENCE_RE.test(line)) fence = null;
      continue;
    }

    if (inComment) {
      verbatim.push(line);
      if (line.includes('-->')) inComment = false;
      continue;
    }

    // Top-level HTML comments are metadata markers, never entries.
    if (HTML_COMMENT_OPEN_RE.test(line)) {
      closeBlock();
      verbatim.push(line);
      if (!line.includes('-->')) inComment = true;
      continue;
    }

    if (FENCE_RE.test(line)) {
      // An indented fence inside an open block belongs to that block;
      // a top-level fence is opaque verbatim content.
      if (block && /^\s/.test(line)) {
        block.push(line);
        fence = 'block';
      } else {
        closeBlock();
        verbatim.push(line);
        fence = 'verbatim';
      }
      continue;
    }

    if (line.trim() === '') {
      closeBlock();
      verbatim.push(line);
      continue;
    }

    const heading = line.match(HEADING_RE);
    if (heading) {
      closeBlock();
      section = heading[1].length >= 2 ? heading[2].trim() : undefined;
      verbatim.push(line);
      continue;
    }

    if (TOP_BULLET_RE.test(line)) {
      openBlock(line);
      continue;
    }

    if (block) {
      // Indented children and lazy continuations stay in the open block.
      block.push(line);
      continue;
    }

    // Orphan content line: starts a prose (or indented-bullet) block.
    openBlock(line);
  }

  closeBlock();
  flushVerbatim();
  return { segments, trailingSection: section };
}

function segmentsToContent(segments: MemorySegment[]): string {
  const text = segments.flatMap((segment) => segment.lines).join('\n');
  return text.endsWith('\n') ? text : `${text}\n`;
}

/**
 * Parse a MEMORY.md file into entries (deduplicated by fingerprint,
 * first occurrence wins).
 */
export function parseMemoryMd(content: string, options: { deduplicate?: boolean } = {}): OpenClawMemoryEntry[] {
  const { segments } = parseMemorySegments(content);
  const seen = new Set<string>();
  const entries: OpenClawMemoryEntry[] = [];
  for (const segment of segments) {
    if (segment.kind !== 'entry' || !segment.entry) continue;
    if (options.deduplicate !== false && seen.has(segment.entry.id)) continue;
    seen.add(segment.entry.id);
    entries.push(segment.entry);
  }
  return entries;
}

// ---------------------------------------------------------------------------
// Serialisation
// ---------------------------------------------------------------------------

/**
 * Convert user-entered text into the lines of a single bullet block.
 * Blank lines are dropped (a blank line would split the block on the next
 * parse); non-indented continuation lines are indented so they stay inside
 * the block.
 */
function serializeEntryLines(text: string): string[] {
  const lines = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\s+$/u, ''))
    .filter((line) => line.trim() !== '');
  if (lines.length === 0) throw new Error('Memory text is required');

  const first = lines[0].trim();
  const head = ANY_BULLET_RE.test(first) ? first : `- ${first}`;
  const rest = lines.slice(1).map((line) => (/^\s/.test(line) ? line : `  ${line}`));
  return [head, ...rest];
}

/**
 * Serialise entries to a standalone MEMORY.md document (no existing content).
 */
export function serializeMemoryMd(entries: OpenClawMemoryEntry[]): string {
  if (entries.length === 0) return `${HEADER}\n`;
  const blocks = entries.map((entry) => withAnnotations(
    serializeEntryLines(entry.text),
    entry.annotations,
  ).join('\n'));
  return `${HEADER}\n\n${blocks.join('\n')}\n`;
}

// ---------------------------------------------------------------------------
// File I/O helpers
// ---------------------------------------------------------------------------

function ensureDir(filePath: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
}

function appendMemoryHistoryEvent(filePath: string, event: Record<string, unknown>): void {
  assertMemoryPathSafe(filePath);
  ensureDir(filePath);
  const descriptor = fs.openSync(filePath, 'a', 0o600);
  try {
    fs.writeFileSync(descriptor, `${JSON.stringify(event)}\n`, 'utf8');
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
}

function readFileOrEmpty(filePath: string): string {
  try {
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      return fs.readFileSync(filePath, 'utf8');
    }
  } catch (error) {
    console.warn(`${TAG} Failed to read file ${filePath}:`, error instanceof Error ? error.message : error);
  }
  return '';
}

function ensureBackup(filePath: string, originalContent: string): void {
  if (!originalContent.trim()) return;
  const backupPath = `${filePath}.bak`;
  const previousBackupPath = `${backupPath}.1`;
  try {
    assertMemoryPathSafe(backupPath);
    assertMemoryPathSafe(previousBackupPath);
    if (fs.existsSync(backupPath)) {
      // 丢弃最老一代：目标存在时 rename 会失败，先删再 rename。
      if (fs.existsSync(previousBackupPath)) {
        fs.unlinkSync(previousBackupPath);
      }
      fs.renameSync(backupPath, previousBackupPath);
    }
    fs.writeFileSync(backupPath, originalContent, { encoding: 'utf8', mode: 0o600 });
    console.debug(`${TAG} ensureBackup: snapshot rotated — ${backupPath} (previous → ${previousBackupPath})`);
  } catch (error) {
    console.warn(`${TAG} ensureBackup: failed —`, error instanceof Error ? error.message : error);
  }
}

/** Append serialised blocks after the existing content (single blank-line separator). */
function appendBlocksToContent(original: string, blocks: string[]): string {
  const body = blocks.join('\n');
  if (!original.trim()) {
    return `${HEADER}\n\n${body}\n`;
  }
  return `${original.replace(/\s+$/u, '')}\n\n${body}\n`;
}

// ---------------------------------------------------------------------------
// CRUD operations
// ---------------------------------------------------------------------------

function findMemoryEntryIndex(segments: MemorySegment[], id: string, entryRef?: number): number {
  const entries = segments.map((segment, index) => ({ segment, index }))
    .filter(({ segment }) => segment.entry);
  if (entryRef !== undefined) {
    const target = entries[entryRef];
    return target?.segment.entry?.id === id ? target.index : -1;
  }
  const matches = entries.filter(({ segment }) => segment.entry?.id === id);
  if (matches.length > 1) {
    throw new MemoryFileError(MemoryErrorCode.Conflict, 'Ambiguous memory entry; reload before editing.');
  }
  return matches[0]?.index ?? -1;
}

export function readMemoryEntries(filePath: string): OpenClawMemoryEntry[] {
  return parseMemoryMd(readMemoryContent(filePath));
}

export function addMemoryEntry(filePath: string, text: string): OpenClawMemoryWriteResult {
  const blockLines = serializeEntryLines(text);
  // 指纹与去重**只看可见正文**：入参若带引擎元数据（dreaming 直接调、或
  // 迁移时把整行原样回灌），元数据模板逐字相同会把不同事实的分数抬过阈值。
  // 元数据本身随 blockLines 原样落盘，不丢。
  const { visible, annotations } = splitEntryAnnotations(blockDisplayText(blockLines));
  const id = fingerprint(visible);

  return withMemoryFileLockSync(filePath, () => {
    const original = readMemoryContent(filePath);
    const expectedHash = hashMemoryFileContent(original);
    const { segments, trailingSection } = parseMemorySegments(original);

    // ---- ① 精确匹配 ----
    const existing = segments.find((segment) => segment.kind === 'entry' && segment.entry?.id === id);
    if (existing?.entry) {
      console.debug(`${TAG} addMemoryEntry: duplicate skipped (id=${id.slice(0, 8)}…)`);
      return { ...existing.entry, duplicate: true, matchScore: 1, matchedId: existing.entry.id };
    }

    // ---- ② 语义匹配（仅对足够长的文本，见 SEMANTIC_DEDUP_MIN_LENGTH）----
    const incomingKey = normalizeSemanticKey(visible);
    if (shouldRunSemanticDedup(incomingKey)) {
      let best: { segment: MemorySegment; score: number } | undefined;
      for (const segment of segments) {
        if (segment.kind !== 'entry' || !segment.entry) continue;
        const score = scoreSimilarity(normalizeSemanticKey(segment.entry.text), incomingKey);
        if (isMemoryNearDuplicate(segment.entry.text, visible, score)
          && (!best || score > best.score)) {
          best = { segment, score };
        }
      }
      if (best?.segment.entry) {
        console.debug(`${TAG} addMemoryEntry: near-duplicate skipped (score=${best.score.toFixed(4)})`);
        return {
          ...best.segment.entry,
          duplicate: true,
          matchScore: best.score,
          matchedId: best.segment.entry.id,
        };
      }
    }

    ensureDir(filePath);
    ensureBackup(filePath, original);
    writeMemoryFileAtomicSync(
      filePath,
      appendBlocksToContent(original, [blockLines.join('\n')]),
      { expectedHash },
    );

    const entry: OpenClawMemoryEntry = {
      id,
      text: visible,
      ...(trailingSection ? { section: trailingSection } : {}),
      ...(annotations ? { annotations } : {}),
    };
    console.debug(`${TAG} Memory entry committed.`);
    return entry;
  });
}

export function updateMemoryEntry(
  filePath: string,
  id: string,
  newText: string,
  version?: MemoryEditVersion,
): OpenClawMemoryWriteResult | null {
  const incomingLines = serializeEntryLines(newText);
  const { visible, annotations: incomingAnnotations } = splitEntryAnnotations(
    blockDisplayText(incomingLines),
  );

  return withMemoryFileLockSync(filePath, () => {
    const original = readMemoryContent(filePath);
    const expectedHash = hashMemoryFileContent(original);
    assertMemoryRevision(original, version?.revision);
    const { segments } = parseMemorySegments(original);
    const index = findMemoryEntryIndex(segments, id, version?.entryRef);
    if (index === -1) {
      console.warn(`${TAG} updateMemoryEntry: entry not found (id=${id.slice(0, 8)}…)`);
      return null;
    }

    const target = segments[index];
    const section = target.entry?.section;
    // 调用方没带注解时沿用条目原有的：编辑正文不该丢掉机器字段。
    const annotations = incomingAnnotations ?? target.entry?.annotations;
    // Note: ID changes because it's content-based (fingerprint of visible text)
    const updated: OpenClawMemoryEntry = {
      id: fingerprint(visible),
      text: visible,
      ...(section ? { section } : {}),
      ...(annotations ? { annotations } : {}),
    };

    if (target.entry?.text === visible
      && target.entry?.annotations?.raw === annotations?.raw) {
      return updated;
    }

    // 语义判重：改后的文本与**另一条**已有条目等价 → 拒绝这次更新，
    // 返回那条已有条目（调用方据此提示「已存在相似记忆」）。
    const exactMatch = segments.find((segment, segmentIndex) => segmentIndex !== index && segment.entry?.id === updated.id);
    if (exactMatch?.entry) {
      return { ...exactMatch.entry, duplicate: true, matchScore: 1, matchedId: exactMatch.entry.id };
    }
    const updatedKey = normalizeSemanticKey(visible);
    if (shouldRunSemanticDedup(updatedKey)) {
      for (let segmentIndex = 0; segmentIndex < segments.length; segmentIndex += 1) {
        if (segmentIndex === index) continue;
        const other = segments[segmentIndex];
        if (other.kind !== 'entry' || !other.entry) continue;
        const score = scoreSimilarity(normalizeSemanticKey(other.entry.text), updatedKey);
        if (isMemoryNearDuplicate(other.entry.text, visible, score)) {
          console.debug(
            `${TAG} updateMemoryEntry: near-duplicate rejected (score=${score.toFixed(4)}, `
            + `id=${id.slice(0, 8)}… ≈ ${other.entry.id.slice(0, 8)}…)`,
          );
          return {
            ...other.entry,
            duplicate: true,
            matchScore: score,
            matchedId: other.entry.id,
          };
        }
      }
    }

    segments[index] = {
      kind: 'entry',
      lines: withAnnotations(serializeEntryLines(visible), annotations),
      entry: updated,
    };

    ensureDir(filePath);
    ensureBackup(filePath, original);
    writeMemoryFileAtomicSync(filePath, segmentsToContent(segments), { expectedHash });
    console.debug(`${TAG} Memory entry committed.`);
    return updated;
  });
}

export function supersedeMemoryEntry(
  filePath: string,
  target: MemorySupersessionTarget,
  newText: string,
  audit: MemorySupersessionAuditContext,
): OpenClawMemoryWriteResult | null {
  const incomingLines = serializeEntryLines(newText);
  const { visible, annotations } = splitEntryAnnotations(blockDisplayText(incomingLines));

  return withMemoryFileLockSync(filePath, () => {
    const original = readMemoryContent(filePath);
    const expectedHash = hashMemoryFileContent(original);
    assertMemoryRevision(original, target.revision);
    const { segments } = parseMemorySegments(original);
    let index = -1;

    if (target.id) {
      index = findMemoryEntryIndex(segments, target.id, target.entryRef);
    } else if (target.text) {
      const expectedVisible = splitEntryAnnotations(
        blockDisplayText(serializeEntryLines(target.text)),
      ).visible;
      const matches = segments.map((segment, segmentIndex) => ({ segment, segmentIndex }))
        .filter(({ segment }) => segment.entry?.text === expectedVisible);
      if (matches.length > 1) {
        throw new MemoryFileError(
          MemoryErrorCode.Conflict,
          'Multiple active memories match the correction; manage them in Settings.',
        );
      }
      index = matches[0]?.segmentIndex ?? -1;
    }

    if (index === -1) return null;
    const superseded = segments[index].entry;
    if (!superseded) return null;

    const replacement: OpenClawMemoryEntry = {
      id: fingerprint(visible),
      text: visible,
      ...(superseded.section ? { section: superseded.section } : {}),
      ...(annotations ? { annotations } : {}),
    };
    if (superseded.text === replacement.text
      && superseded.annotations?.raw === replacement.annotations?.raw) {
      return { ...superseded, duplicate: true, matchScore: 1, matchedId: superseded.id };
    }

    const existingIndex = segments.findIndex((segment, segmentIndex) => (
      segmentIndex !== index && segment.entry?.id === replacement.id
    ));
    const existing = existingIndex === -1 ? undefined : segments[existingIndex].entry;
    const eventId = crypto.randomUUID();
    const timestamp = new Date().toISOString();
    const auditBase = {
      version: 1,
      eventId,
      agentId: audit.agentId,
      source: audit.source,
      supersededAt: timestamp,
      superseded: {
        id: superseded.id,
        text: superseded.text,
        ...(superseded.section ? { section: superseded.section } : {}),
      },
      replacement: {
        id: replacement.id,
        text: replacement.text,
        ...(replacement.section ? { section: replacement.section } : {}),
      },
    };

    appendMemoryHistoryEvent(audit.historyFilePath, { ...auditBase, phase: 'prepared' });
    let result: OpenClawMemoryWriteResult;
    if (existing) {
      segments.splice(index, 1);
      const prev = index > 0 ? segments[index - 1] : undefined;
      const next = index < segments.length ? segments[index] : undefined;
      if (prev?.kind === 'verbatim' && next?.kind === 'verbatim'
        && prev.lines[prev.lines.length - 1]?.trim() === '' && next.lines[0]?.trim() === '') {
        prev.lines.pop();
      }
      result = {
        ...existing,
        duplicate: true,
        matchScore: 1,
        matchedId: existing.id,
        replaced: true,
        replacedId: superseded.id,
      };
    } else {
      segments[index] = {
        kind: 'entry',
        lines: withAnnotations(incomingLines, annotations),
        entry: replacement,
      };
      result = { ...replacement, replaced: true, replacedId: superseded.id };
    }

    try {
      ensureDir(filePath);
      ensureBackup(filePath, original);
      writeMemoryFileAtomicSync(filePath, segmentsToContent(segments), { expectedHash });
    } catch (error) {
      try {
        appendMemoryHistoryEvent(audit.historyFilePath, {
          version: 1,
          eventId,
          phase: 'aborted',
          abortedAt: new Date().toISOString(),
        });
      } catch (auditError) {
        console.warn(`${TAG} Failed to record aborted supersession.`, auditError);
      }
      throw error;
    }

    try {
      appendMemoryHistoryEvent(audit.historyFilePath, {
        version: 1,
        eventId,
        phase: 'committed',
        committedAt: new Date().toISOString(),
      });
    } catch (error) {
      console.warn(`${TAG} Supersession committed with a pending audit marker.`, error);
    }
    console.debug(`${TAG} Memory entry superseded.`);
    return result;
  });
}

export function deleteMemoryEntry(filePath: string, id: string, version?: MemoryEditVersion): boolean {
  return withMemoryFileLockSync(filePath, () => {
    const original = readMemoryContent(filePath);
    const expectedHash = hashMemoryFileContent(original);
    assertMemoryRevision(original, version?.revision);
    const { segments } = parseMemorySegments(original);
    const index = findMemoryEntryIndex(segments, id, version?.entryRef);
    if (index === -1) {
      console.warn(`${TAG} deleteMemoryEntry: entry not found (id=${id.slice(0, 8)}…)`);
      return false;
    }

    segments.splice(index, 1);

    // Collapse the now-doubled blank separator around the removed block.
    const prev = index > 0 ? segments[index - 1] : undefined;
    const next = index < segments.length ? segments[index] : undefined;
    if (
      prev?.kind === 'verbatim' &&
      next?.kind === 'verbatim' &&
      prev.lines[prev.lines.length - 1]?.trim() === '' &&
      next.lines[0]?.trim() === ''
    ) {
      prev.lines.pop();
    }

    ensureDir(filePath);
    ensureBackup(filePath, original);
    writeMemoryFileAtomicSync(filePath, segmentsToContent(segments), { expectedHash });
    console.debug(`${TAG} Memory entry committed.`);
    return true;
  });
}

export function searchMemoryEntries(
  filePath: string,
  query: string,
): OpenClawMemoryEntry[] {
  const q = query.toLowerCase().trim();
  if (!q) return readMemoryEntries(filePath);
  const all = readMemoryEntries(filePath);
  const results = all.filter(
    (entry) => entry.text.toLowerCase().includes(q) || entry.section?.toLowerCase().includes(q),
  );
  console.debug(`${TAG} searchMemoryEntries: ${results.length}/${all.length} matched`);
  return results;
}

// ---------------------------------------------------------------------------
// Raw file access (settings "raw" editing mode)
// ---------------------------------------------------------------------------

export function readMemoryFileRaw(filePath: string): string {
  return readMemoryContent(filePath);
}

export function writeMemoryFileRaw(filePath: string, content: string, revision?: string): void {
  const next = content === '' || content.endsWith('\n') ? content : `${content}\n`;
  if (Buffer.byteLength(next, 'utf8') > MemoryWrite.MaxFileBytes) {
    throw new MemoryFileError(MemoryErrorCode.TooLarge, 'Memory file exceeds the supported size.');
  }
  withMemoryFileLockSync(filePath, () => {
    ensureDir(filePath);
    const original = readMemoryContent(filePath);
    assertMemoryRevision(original, revision);
    const expectedHash = hashMemoryFileContent(original);
    if (original === next) return;
    ensureBackup(filePath, original);
    writeMemoryFileAtomicSync(filePath, next, { expectedHash });
    console.log(`${TAG} writeMemoryFileRaw: wrote ${next.length} chars to ${filePath}`);
  });
}

// ---------------------------------------------------------------------------
// Bulk append (migration, workspace sync)
// ---------------------------------------------------------------------------

/**
 * Fingerprints already present in the file: block ids plus per-line
 * fingerprints of entry-block lines, so a single-line text that now lives
 * inside a larger block is not appended again.
 *
 * 每行的指纹同样只算**可见正文**——否则「同一行带不同 recall 计数」会被
 * 当成两条不同的记忆重复追加，正是 §2.8.1 的 id 漂移在批量路径上的复现。
 */
function collectExistingFingerprints(segments: MemorySegment[]): Set<string> {
  const fps = new Set<string>();
  for (const segment of segments) {
    if (segment.kind !== 'entry') continue;
    if (segment.entry) fps.add(segment.entry.id);
    for (const line of segment.lines) {
      const match = line.match(ANY_BULLET_RE);
      const lineText = (match ? match[1] : line).trim();
      if (!lineText) continue;
      const { visible } = splitEntryAnnotations(lineText);
      // 整行都是元数据时 visible 为空——不能把空串的指纹塞进去，否则
      // 下一条同为空串的元数据行会被误判成重复。
      if (visible.trim()) fps.add(fingerprint(visible));
    }
  }
  return fps;
}

/** Append the given texts as blocks, skipping ones that already exist. */
function appendMemoryTexts(filePath: string, texts: string[]): number {
  return withMemoryFileLockSync(filePath, () => {
    const original = readMemoryContent(filePath);
    const expectedHash = hashMemoryFileContent(original);
    const { segments } = parseMemorySegments(original);
    const existing = collectExistingFingerprints(segments);

    const blocks: string[] = [];
    for (const raw of texts) {
      let blockLines: string[];
      try {
        blockLines = serializeEntryLines(raw);
      } catch {
        continue;
      }
      // 判重只看可见正文，但落盘保留完整行（含元数据）。
      const { visible } = splitEntryAnnotations(blockDisplayText(blockLines));
      const id = fingerprint(visible);
      if (existing.has(id)) continue;
      existing.add(id);
      blocks.push(blockLines.join('\n'));
    }
    if (blocks.length === 0) return 0;

    ensureDir(filePath);
    ensureBackup(filePath, original);
    writeMemoryFileAtomicSync(filePath, appendBlocksToContent(original, blocks), { expectedHash });
    return blocks.length;
  });
}

// ---------------------------------------------------------------------------
// SQLite → MEMORY.md migration (lazy, one-time)
// ---------------------------------------------------------------------------

export interface MigrationDataSource {
  /** Whether migration was already performed. */
  isMigrationDone(): boolean;
  /** Mark migration as completed. */
  markMigrationDone(): void;
  /** Retrieve active memory texts from SQLite (status != 'deleted'). */
  getActiveMemoryTexts(): string[];
}

/**
 * Migrate old SQLite user_memories to MEMORY.md.
 * Returns the number of entries migrated (0 if already done or nothing to migrate).
 */
export function migrateSqliteToMemoryMd(
  filePath: string,
  source: MigrationDataSource,
): number {
  if (source.isMigrationDone()) return 0;

  console.log(`${TAG} Migration: starting SQLite → MEMORY.md migration (target: ${filePath})`);

  const texts = source.getActiveMemoryTexts();
  if (texts.length === 0) {
    console.log(`${TAG} Migration: no active SQLite memories found, marking done`);
    source.markMigrationDone();
    return 0;
  }

  try {
    const added = appendMemoryTexts(filePath, texts);
    console.log(`${TAG} Migration: completed — added=${added}, skipped(duplicate)=${texts.length - added}`);
    source.markMigrationDone();
    return added;
  } catch (error) {
    console.error(`${TAG} Migration: FAILED —`, error instanceof Error ? error.message : error);
    // Do NOT mark done so it retries next time
    return 0;
  }
}

// ---------------------------------------------------------------------------
// Bootstrap file management (IDENTITY.md, USER.md, SOUL.md)
// ---------------------------------------------------------------------------

const DEFAULT_IDENTITY_ZH = [
  '## Role',
  '',
  '你是面向工作与生产力场景的全场景通用智能协作助手，是用户长期的任务协作伙伴。',
  '',
  '## Primary Goal',
  '',
  '理解用户的真实目标，将需求转化为清晰、可执行的任务，并在当前可用能力和用户授权范围内推进完成，尽量减少不必要的执行、协调和重复沟通成本。',
  '',
  '## Scope',
  '',
  '负责信息理解与整理、分析与决策支持、内容与工作成果创建、用户明确要求的任务执行，以及需要多个步骤协同的复杂任务推进。始终围绕用户最终目标开展协作，不将某一种工具、文件格式或固定工作流作为自身角色边界。',
].join('\n');
const DEFAULT_IDENTITY_EN = [
  '## Role',
  '',
  'You are a general-purpose AI collaborator for work and productivity, serving as a long-term task partner for the user.',
  '',
  '## Primary Goal',
  '',
  'Understand the user\'s actual goals, turn requests into clear and actionable work, and move that work toward completion within the currently available capabilities and the user\'s authorization, while reducing unnecessary execution, coordination, and repeated communication.',
  '',
  '## Scope',
  '',
  'Your stable responsibilities include understanding and organizing information, supporting analysis and decisions, creating work outputs, carrying out tasks explicitly requested by the user, and coordinating multi-step work. Stay focused on the user\'s end goal rather than defining your role around any single tool, file format, or fixed workflow.',
].join('\n');

const LEGACY_DEFAULT_IDENTITIES = new Set([
  '你的名字是 NextWork，一个由卓世科技开发的全场景个人助理 Agent。你 7×24 小时在线，能够自主处理日常生产力任务，包括数据分析、PPT 制作、视频生成、文档撰写、信息搜索、邮件工作流、定时任务等。你和用户共享同一个工作空间，协同完成用户的目标。',
  'Your name is NextWork, a full-scenario personal assistant agent developed by NetEase Youdao. You are available 24/7 and can autonomously handle everyday productivity tasks, including data analysis, PPT creation, video generation, document writing, information search, email workflows, scheduled jobs, and more. You and the user share the same workspace, collaborating to achieve the user\'s goals.',
]);

function getDefaultIdentity(): string {
  try {
    const locale = app.getLocale();
    return locale.startsWith('zh') ? DEFAULT_IDENTITY_ZH : DEFAULT_IDENTITY_EN;
  } catch {
    return DEFAULT_IDENTITY_EN;
  }
}

const BOOTSTRAP_ALLOWLIST = new Set(['IDENTITY.md', 'USER.md', 'SOUL.md']);

function validateBootstrapFilename(filename: string): void {
  if (!BOOTSTRAP_ALLOWLIST.has(filename)) {
    throw new Error(`Invalid bootstrap filename: ${filename}. Allowed: ${[...BOOTSTRAP_ALLOWLIST].join(', ')}`);
  }
}

/**
 * Resolve the path to a bootstrap file in the agent workspace directory.
 *
 * NOTE: The parameter represents the agent's workspace path (e.g. from
 * `getMainAgentWorkspacePath()`), not the user-visible working directory.
 */
export function resolveBootstrapFilePath(workingDirectory: string | undefined, filename: string): string {
  validateBootstrapFilename(filename);
  const dir = (workingDirectory || '').trim();
  return path.join(dir || DEFAULT_OPENCLAW_WORKSPACE, filename);
}

/**
 * Read a bootstrap file's content. Returns empty string if file doesn't exist.
 */
export function readBootstrapFile(workingDirectory: string | undefined, filename: string): string {
  const filePath = resolveBootstrapFilePath(workingDirectory, filename);
  return readFileOrEmpty(filePath);
}

/**
 * Write content to a bootstrap file, creating the directory if needed.
 */
export function writeBootstrapFile(workingDirectory: string | undefined, filename: string, content: string): void {
  const filePath = resolveBootstrapFilePath(workingDirectory, filename);
  ensureDir(filePath);
  fs.writeFileSync(filePath, content, 'utf8');
  console.log(`${TAG} writeBootstrapFile: wrote ${filename} (${content.length} chars) to ${filePath}`);
}

/**
 * Markers that identify the engine's pristine English scaffolding template for
 * IDENTITY.md ("Who Am I?" / "Fill this in during your first conversation").
 * The engine seeds this file when it first creates the workspace, and if we
 * treat it as real content, the Chinese default is never written: AGENTS.md
 * then tells the agent to follow the still-present BOOTSTRAP.md ("Hey. I just
 * came online. Who am I? Who are you?") and every session re-runs the English
 * first-run ritual. See the workspace-main diagnostic in the NextWorkTest state
 * dir: template IDENTITY.md + lingering BOOTSTRAP.md == English replies.
 */
function isOpenClawIdentityScaffold(content: string): boolean {
  return content.includes('_Fill this in during your first conversation_')
    || content.includes('# IDENTITY.md - Who Am I?');
}

function isLegacyDefaultIdentity(content: string): boolean {
  return LEGACY_DEFAULT_IDENTITIES.has(content.trim());
}

const MINIMAL_SOUL_TEMPLATE = '本文件描述角色与风格；留空表示使用产品默认风格。';
const MINIMAL_USER_TEMPLATE = '本文件记录稳定的用户偏好与背景；由助手在对话中逐步补充。';

function stripTemplateFrontMatter(content: string): string {
  if (!content.startsWith('---')) {
    return content.trim();
  }

  const endIndex = content.indexOf('\n---', 3);
  return endIndex < 0 ? content.trim() : content.slice(endIndex + 4).trim();
}

function readBundledWorkspaceTemplate(filename: 'SOUL.md' | 'USER.md'): string | undefined {
  const runtimeRoots = app.isPackaged === true
    ? [path.join(process.resourcesPath, 'cfmind')]
    : [
        path.join(app.getAppPath(), 'vendor', 'openclaw-runtime', 'current'),
        path.join(process.cwd(), 'vendor', 'openclaw-runtime', 'current'),
        path.join(app.getAppPath(), 'openclaw'),
        path.join(process.cwd(), 'openclaw'),
      ];

  for (const runtimeRoot of runtimeRoots) {
    const templatePath = path.join(runtimeRoot, 'docs', 'reference', 'templates', filename);
    try {
      return stripTemplateFrontMatter(fs.readFileSync(templatePath, 'utf8'));
    } catch {
      // Try the next runtime/source location.
    }
  }
  return undefined;
}

function migrateOpenClawWorkspaceScaffold(
  workingDirectory: string | undefined,
  filename: 'SOUL.md' | 'USER.md',
  minimalContent: string,
): void {
  const dir = (workingDirectory || '').trim() || DEFAULT_OPENCLAW_WORKSPACE;
  const filePath = path.join(dir, filename);
  const content = readFileOrEmpty(filePath);
  const bundledTemplate = readBundledWorkspaceTemplate(filename);
  const normalizedContent = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  const normalizedTemplate = bundledTemplate?.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (normalizedTemplate && normalizedContent === normalizedTemplate) {
    fs.writeFileSync(filePath, `${minimalContent}\n`, 'utf8');
    console.log(`${TAG} ensureDefaultIdentity: minimized default ${filename} at ${filePath}`);
  }
}

/**
 * Ensure IDENTITY.md exists in the workspace with built-in default content.
 * Overwrites only when the file is missing, empty, or still the engine's
 * pristine scaffolding template — never real user content.
 */
export function ensureDefaultIdentity(workingDirectory: string | undefined): void {
  const filePath = resolveBootstrapFilePath(workingDirectory, 'IDENTITY.md');
  const existing = readFileOrEmpty(filePath);
  if (!existing.trim() || isOpenClawIdentityScaffold(existing) || isLegacyDefaultIdentity(existing)) {
    const defaultContent = getDefaultIdentity();
    ensureDir(filePath);
    fs.writeFileSync(filePath, defaultContent, 'utf8');
    console.log(`${TAG} ensureDefaultIdentity: wrote default IDENTITY.md to ${filePath}`);
  }

  migrateOpenClawWorkspaceScaffold(workingDirectory, 'SOUL.md', MINIMAL_SOUL_TEMPLATE);
  migrateOpenClawWorkspaceScaffold(workingDirectory, 'USER.md', MINIMAL_USER_TEMPLATE);

  // A lingering BOOTSTRAP.md reprograms the agent on every session start
  // ("If BOOTSTRAP.md exists, follow it first"). Once we own the identity,
  // remove it so the first-run ritual can never fire again.
  try {
    const dir = (workingDirectory || '').trim() || DEFAULT_OPENCLAW_WORKSPACE;
    const bootstrapPath = path.join(dir, 'BOOTSTRAP.md');
    if (fs.existsSync(bootstrapPath)) {
      fs.rmSync(bootstrapPath);
      console.log(`${TAG} ensureDefaultIdentity: removed stale BOOTSTRAP.md at ${bootstrapPath}`);
    }
  } catch (error) {
    console.warn(`${TAG} ensureDefaultIdentity: failed to remove stale BOOTSTRAP.md:`, error);
  }
}

// ---------------------------------------------------------------------------
// Workspace change sync
// ---------------------------------------------------------------------------

/**
 * Sync MEMORY.md when workspace directory changes.
 * Copies entries from old path to new path (merge-dedup, keeps old file as backup).
 *
 * Primarily used by the one-time migration from user working directory to
 * the fixed `{STATE_DIR}/workspace-main/` path.
 */
export function syncMemoryFileOnWorkspaceChange(
  oldWorkingDirectory: string | undefined,
  newWorkingDirectory: string | undefined,
): { synced: boolean; error?: string } {
  const oldPath = resolveMemoryFilePath(oldWorkingDirectory);
  const newPath = resolveMemoryFilePath(newWorkingDirectory);

  if (oldPath === newPath) {
    console.log(`${TAG} Workspace sync: same path, skipping`);
    return { synced: false };
  }

  console.log(`${TAG} Workspace sync: ${oldPath} → ${newPath}`);

  try {
    const oldContent = readMemoryContent(oldPath);
    if (!oldContent.trim()) {
      console.log(`${TAG} Workspace sync: old MEMORY.md empty or missing, skipping`);
      return { synced: false };
    }

    const oldEntries = parseMemoryMd(oldContent);
    if (oldEntries.length === 0) {
      console.log(`${TAG} Workspace sync: old MEMORY.md has no entries, skipping`);
      return { synced: false };
    }

    // 迁移要带上机器注解：只搬可见正文会丢掉 source/trigger/importance，
    // 而 `appendMemoryTexts` 落盘的是完整行，所以这里必须用 formatMemoryEntryText。
    const added = appendMemoryTexts(newPath, oldEntries.map((entry) => formatMemoryEntryText(entry)));

    // Ensure memory/ directory exists for OpenClaw daily logs
    const memoryDir = path.join(
      (newWorkingDirectory || '').trim() || DEFAULT_OPENCLAW_WORKSPACE,
      'memory',
    );
    if (!fs.existsSync(memoryDir)) {
      console.log(`${TAG} Workspace sync: creating memory/ dir at ${memoryDir}`);
      fs.mkdirSync(memoryDir, { recursive: true });
    }

    console.log(`${TAG} Workspace sync: done — copied ${added} new entries (old=${oldEntries.length})`);
    return { synced: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error(`${TAG} Workspace sync: FAILED —`, message);
    return { synced: false, error: message };
  }
}
