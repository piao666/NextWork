/**
 * DiffView Component
 * Renders a visual diff comparison for Edit/MultiEdit tool calls.
 * Supports unified and split (side-by-side) view modes.
 */

import React, { useMemo,useState } from 'react';

import { highlightLines, HighlightSpan, useDiffParser } from './diffTokenHighlight';

type DiffLineType = 'added' | 'removed' | 'context';

interface DiffLine {
  type: DiffLineType;
  text: string;
  oldLineNo: number | null;
  newLineNo: number | null;
}

/**
 * Compute a simple line-by-line diff between two strings.
 * Uses a basic LCS-based approach for correctness on short inputs,
 * and a greedy match for large inputs (to avoid O(n*m) memory).
 */
function computeDiffLines(oldStr: string, newStr: string): DiffLine[] {
  const oldLines = oldStr.split('\n');
  const newLines = newStr.split('\n');

  // 空串按"零行"处理：''.split('\n') 得到 ['']，否则创建文件会凭空多出一条删除行
  // （统计变成 -1，而设计稿里创建文件是 -0）。
  if (oldStr === '' && newStr === '') return [];
  if (oldStr === '') {
    return newLines.map((text, index) => ({
      type: 'added' as const,
      text,
      oldLineNo: null,
      newLineNo: index + 1,
    }));
  }
  if (newStr === '') {
    return oldLines.map((text, index) => ({
      type: 'removed' as const,
      text,
      oldLineNo: index + 1,
      newLineNo: null,
    }));
  }

  // For very large inputs, fall back to a simple greedy match
  if (oldLines.length * newLines.length > 500_000) {
    return greedyDiff(oldLines, newLines);
  }

  // LCS table
  const m = oldLines.length;
  const n = newLines.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (oldLines[i - 1] === newLines[j - 1]) {
        dp[i][j] = dp[i - 1][j - 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i - 1][j], dp[i][j - 1]);
      }
    }
  }

  // Backtrack to build diff
  const result: DiffLine[] = [];
  let i = m;
  let j = n;

  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && oldLines[i - 1] === newLines[j - 1]) {
      result.push({ type: 'context', text: oldLines[i - 1], oldLineNo: i, newLineNo: j });
      i--;
      j--;
    } else if (j > 0 && (i === 0 || dp[i][j - 1] >= dp[i - 1][j])) {
      result.push({ type: 'added', text: newLines[j - 1], oldLineNo: null, newLineNo: j });
      j--;
    } else {
      result.push({ type: 'removed', text: oldLines[i - 1], oldLineNo: i, newLineNo: null });
      i--;
    }
  }

  return result.reverse();
}

function greedyDiff(oldLines: string[], newLines: string[]): DiffLine[] {
  const result: DiffLine[] = [];
  let oi = 0;
  let ni = 0;

  while (oi < oldLines.length && ni < newLines.length) {
    if (oldLines[oi] === newLines[ni]) {
      result.push({ type: 'context', text: oldLines[oi], oldLineNo: oi + 1, newLineNo: ni + 1 });
      oi++;
      ni++;
    } else {
      // Look ahead for a match
      let foundOld = -1;
      let foundNew = -1;
      const lookAhead = Math.min(10, Math.max(oldLines.length - oi, newLines.length - ni));

      for (let d = 1; d <= lookAhead; d++) {
        if (oi + d < oldLines.length && oldLines[oi + d] === newLines[ni]) {
          foundOld = d;
          break;
        }
        if (ni + d < newLines.length && oldLines[oi] === newLines[ni + d]) {
          foundNew = d;
          break;
        }
      }

      if (foundOld >= 0 && (foundNew < 0 || foundOld <= foundNew)) {
        for (let k = 0; k < foundOld; k++) {
          result.push({ type: 'removed', text: oldLines[oi + k], oldLineNo: oi + k + 1, newLineNo: null });
        }
        oi += foundOld;
      } else if (foundNew >= 0) {
        for (let k = 0; k < foundNew; k++) {
          result.push({ type: 'added', text: newLines[ni + k], oldLineNo: null, newLineNo: ni + k + 1 });
        }
        ni += foundNew;
      } else {
        result.push({ type: 'removed', text: oldLines[oi], oldLineNo: oi + 1, newLineNo: null });
        result.push({ type: 'added', text: newLines[ni], oldLineNo: null, newLineNo: ni + 1 });
        oi++;
        ni++;
      }
    }
  }

  while (oi < oldLines.length) {
    result.push({ type: 'removed', text: oldLines[oi], oldLineNo: oi + 1, newLineNo: null });
    oi++;
  }
  while (ni < newLines.length) {
    result.push({ type: 'added', text: newLines[ni], oldLineNo: null, newLineNo: ni + 1 });
    ni++;
  }

  return result;
}

type ViewMode = 'unified' | 'split';

interface DiffViewProps {
  oldStr: string;
  newStr: string;
  filePath?: string;
}

/**
 * 增删行配色（设计稿指定）：新增 #06BC64，删除 #FFEFF0。
 * 区分增删由底色 + +/- 前缀 + 行号承担，代码正文一律保持正常字色
 * （对齐 GitHub 提交 diff：整段新增的文件不该被染成一片绿）。
 * 浅色模式用设计原色（绿按低透明度铺底，保证代码文字可读），
 * 深色模式回落到同色相的低透明度版本，避免浅底刺眼。
 */
const LINE_COLORS: Record<DiffLineType, { bg: string; text: string; marker: string; gutter: string }> = {
  added: {
    bg: 'bg-[#06BC64]/10 dark:bg-[#06BC64]/20',
    text: 'text-foreground',
    marker: 'text-green-600 dark:text-green-400',
    gutter: 'text-green-600/60 dark:text-green-400/50',
  },
  removed: {
    bg: 'bg-[#FFEFF0] dark:bg-[#FFEFF0]/10',
    text: 'text-foreground',
    marker: 'text-red-600 dark:text-red-400',
    gutter: 'text-red-600/60 dark:text-red-400/50',
  },
  context: {
    bg: '',
    text: 'dark:text-claude-darkTextSecondary text-claude-textSecondary',
    marker: 'dark:text-claude-darkTextSecondary text-claude-textSecondary',
    gutter: 'dark:text-claude-darkTextSecondary/40 text-claude-textSecondary/40',
  },
};

const DiffLinePrefix: Record<DiffLineType, string> = {
  added: '+',
  removed: '-',
  context: ' ',
};

/**
 * 渲染一行正文：有语法高亮就按 token 上色，拿不到就原样输出（保持原来的黑字）。
 * 空行沿用不换行空格占位，避免行高塌陷。
 */
const renderLineContent = (line: DiffLine, spans: HighlightSpan[] | null): React.ReactNode => {
  if (!line.text) return ' ';
  if (!spans) return line.text;
  return spans.map((span, index) =>
    span.className ? (
      <span key={index} className={span.className}>
        {span.text}
      </span>
    ) : (
      <React.Fragment key={index}>{span.text}</React.Fragment>
    ),
  );
};

const DiffView: React.FC<DiffViewProps> = ({ oldStr, newStr, filePath }) => {
  const [viewMode, setViewMode] = useState<ViewMode>('unified');

  const diffLines = useMemo(() => computeDiffLines(oldStr, newStr), [oldStr, newStr]);

  // 语法高亮：按文件扩展名找 parser，再把 old/new 两份文本各切一遍 token。
  // 任何一环拿不到（无 filePath / 语言未识别 / 行数超限）就整体回落纯文本。
  const parser = useDiffParser(filePath);
  const highlighted = useMemo(() => {
    if (!parser) return null;
    const oldLines = highlightLines(oldStr, parser);
    const newLines = highlightLines(newStr, parser);
    if (!oldLines || !newLines) return null;
    return { old: oldLines, new: newLines };
  }, [oldStr, newStr, parser]);

  // 取某一行对应的 token 段。返回前把 token 拼回去和行文本核一遍，
  // 对不上就放弃高亮 —— 宁可显示黑字，也不能错位显示别的内容。
  const spansFor = (line: DiffLine): HighlightSpan[] | null => {
    if (!highlighted) return null;
    const side = line.type === 'added' ? highlighted.new : highlighted.old;
    const lineNo = line.type === 'added' ? line.newLineNo : line.oldLineNo;
    if (lineNo == null) return null;
    const spans = side[lineNo - 1];
    if (!spans || spans.length === 0) return null;
    return spans.reduce((acc, span) => acc + span.text, '') === line.text ? spans : null;
  };

  const stats = useMemo(() => {
    let added = 0;
    let removed = 0;
    for (const line of diffLines) {
      if (line.type === 'added') added++;
      if (line.type === 'removed') removed++;
    }
    return { added, removed };
  }, [diffLines]);

  // Build split view pairs
  const splitPairs = useMemo(() => {
    if (viewMode !== 'split') return [];

    const pairs: Array<{ left: DiffLine | null; right: DiffLine | null }> = [];
    let i = 0;
    while (i < diffLines.length) {
      const line = diffLines[i];
      if (line.type === 'context') {
        pairs.push({ left: line, right: line });
        i++;
      } else if (line.type === 'removed') {
        // Collect consecutive removed + added pairs
        const removedBatch: DiffLine[] = [];
        while (i < diffLines.length && diffLines[i].type === 'removed') {
          removedBatch.push(diffLines[i]);
          i++;
        }
        const addedBatch: DiffLine[] = [];
        while (i < diffLines.length && diffLines[i].type === 'added') {
          addedBatch.push(diffLines[i]);
          i++;
        }
        const maxLen = Math.max(removedBatch.length, addedBatch.length);
        for (let k = 0; k < maxLen; k++) {
          pairs.push({
            left: k < removedBatch.length ? removedBatch[k] : null,
            right: k < addedBatch.length ? addedBatch[k] : null,
          });
        }
      } else {
        // added without preceding removed
        pairs.push({ left: null, right: line });
        i++;
      }
    }
    return pairs;
  }, [diffLines, viewMode]);

  if (diffLines.length === 0) return null;

  return (
    <div className="rounded-lg overflow-hidden border dark:border-claude-darkBorder border-claude-border">
      {/* Header */}
      <div className="flex items-center justify-between px-3 py-1.5 dark:bg-claude-darkSurface bg-claude-surfaceInset border-b dark:border-claude-darkBorder border-claude-border">
        <div className="flex items-center gap-2 min-w-0">
          {filePath && (
            <span className="text-[11px] font-mono dark:text-claude-darkTextSecondary text-claude-textSecondary truncate">
              {filePath}
            </span>
          )}
          <span className="flex items-center gap-1.5 text-[10px] flex-shrink-0">
            {stats.added > 0 && (
              <span className="text-green-600 dark:text-green-400 font-medium">+{stats.added}</span>
            )}
            {stats.removed > 0 && (
              <span className="text-red-500 dark:text-red-400 font-medium">-{stats.removed}</span>
            )}
          </span>
        </div>
        {/* View mode toggle */}
        <div className="flex items-center gap-0.5 bg-black/5 dark:bg-white/5 rounded-md p-0.5 flex-shrink-0">
          <button
            type="button"
            onClick={() => setViewMode('unified')}
            className={`px-2 py-0.5 text-[10px] font-medium rounded transition-colors ${
              viewMode === 'unified'
                ? 'bg-surface dark:bg-claude-darkSurfaceHover shadow-sm dark:text-claude-darkText text-claude-text'
                : 'dark:text-claude-darkTextSecondary text-claude-textSecondary hover:dark:text-claude-darkText hover:text-claude-text'
            }`}
          >
            Unified
          </button>
          <button
            type="button"
            onClick={() => setViewMode('split')}
            className={`px-2 py-0.5 text-[10px] font-medium rounded transition-colors ${
              viewMode === 'split'
                ? 'bg-surface dark:bg-claude-darkSurfaceHover shadow-sm dark:text-claude-darkText text-claude-text'
                : 'dark:text-claude-darkTextSecondary text-claude-textSecondary hover:dark:text-claude-darkText hover:text-claude-text'
            }`}
          >
            Split
          </button>
        </div>
      </div>

      {/* Diff content */}
      <div className="cowork-scrollbar max-h-[280px] overflow-auto">
        {viewMode === 'unified' ? (
          <table className="w-full text-code font-mono border-collapse">
            <tbody>
              {diffLines.map((line, idx) => {
                const colors = LINE_COLORS[line.type];
                return (
                  <tr key={idx} className={colors.bg}>
                    <td className={`select-none text-right px-2 py-0 w-8 ${colors.gutter}`}>
                      {line.oldLineNo ?? ''}
                    </td>
                    <td className={`select-none text-right px-2 py-0 w-8 ${colors.gutter}`}>
                      {line.newLineNo ?? ''}
                    </td>
                    <td className={`select-none px-1 py-0 w-4 text-center ${colors.marker}`}>
                      {DiffLinePrefix[line.type]}
                    </td>
                    <td className={`px-2 py-0 whitespace-pre-wrap break-all ${colors.text}`}>
                      {renderLineContent(line, spansFor(line))}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <table className="w-full text-code font-mono border-collapse table-fixed">
            <tbody>
              {splitPairs.map((pair, idx) => {
                const leftColors = pair.left ? LINE_COLORS[pair.left.type === 'context' ? 'context' : 'removed'] : LINE_COLORS.context;
                const rightColors = pair.right ? LINE_COLORS[pair.right.type === 'context' ? 'context' : 'added'] : LINE_COLORS.context;
                return (
                  <tr key={idx}>
                    {/* Left (old) */}
                    <td className={`select-none text-right px-2 py-0 w-8 ${leftColors.gutter} ${pair.left ? leftColors.bg : ''}`}>
                      {pair.left?.oldLineNo ?? ''}
                    </td>
                    <td className={`px-2 py-0 w-1/2 whitespace-pre-wrap break-all border-r dark:border-claude-darkBorder/50 border-claude-border/50 ${pair.left ? `${leftColors.bg} ${leftColors.text}` : 'dark:bg-claude-darkSurfaceInset/50 bg-claude-surfaceInset/50'}`}>
                      {pair.left ? renderLineContent(pair.left, spansFor(pair.left)) : ' '}
                    </td>
                    {/* Right (new) */}
                    <td className={`select-none text-right px-2 py-0 w-8 ${rightColors.gutter} ${pair.right ? rightColors.bg : ''}`}>
                      {pair.right?.newLineNo ?? ''}
                    </td>
                    <td className={`px-2 py-0 w-1/2 whitespace-pre-wrap break-all ${pair.right ? `${rightColors.bg} ${rightColors.text}` : 'dark:bg-claude-darkSurfaceInset/50 bg-claude-surfaceInset/50'}`}>
                      {pair.right ? renderLineContent(pair.right, spansFor(pair.right)) : ' '}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};

// --- Helpers to detect and extract diff data from tool inputs ---

export interface DiffData {
  filePath?: string;
  oldStr: string;
  newStr: string;
}

export interface DiffStats {
  added: number;
  removed: number;
}

/** Added/removed line counts for a single old/new pair (same diff as the view). */
export function computeDiffStats(oldStr: string, newStr: string): DiffStats {
  let added = 0;
  let removed = 0;
  for (const line of computeDiffLines(oldStr, newStr)) {
    if (line.type === 'added') added += 1;
    else if (line.type === 'removed') removed += 1;
  }
  return { added, removed };
}

/**
 * Try to extract diff data from an Edit/MultiEdit tool input.
 * Returns null if the tool input does not contain recognizable diff data.
 */
export function extractDiffFromToolInput(
  toolName: string | undefined,
  toolInput: Record<string, unknown> | undefined,
): DiffData[] | null {
  if (!toolName || !toolInput) return null;
  const normalized = toolName.toLowerCase().replace(/[\s_]+/g, '');

  const EDIT_OLD_KEYS = ['old_str', 'old_string', 'old_text', 'oldStr', 'oldText', 'search'];
  const EDIT_NEW_KEYS = ['new_str', 'new_string', 'new_text', 'newStr', 'newText', 'replace'];
  const FILE_PATH_KEYS = ['file_path', 'path', 'filePath', 'target_file', 'targetFile'];
  const WRITE_CONTENT_KEYS = ['content', 'file_text', 'fileText', 'new_str', 'new_string', 'text'];

  if (normalized === 'write' || normalized === 'writefile') {
    // 创建/写入文件：整段内容按新增行展示（设计稿里创建文件的整块绿底 + 行号）。
    const filePath = extractString(toolInput, FILE_PATH_KEYS);
    const content = extractString(toolInput, WRITE_CONTENT_KEYS);
    if (content !== null) {
      return [{ filePath: filePath ?? undefined, oldStr: '', newStr: content }];
    }
    return null;
  }

  if (normalized === 'edit' || normalized === 'editfile' || normalized === 'multiedit') {
    const filePath = extractString(toolInput, FILE_PATH_KEYS);

    // Try top-level old/new fields first (single-edit format)
    const oldStr = extractString(toolInput, EDIT_OLD_KEYS);
    const newStr = extractString(toolInput, EDIT_NEW_KEYS);
    if (oldStr !== null && newStr !== null) {
      return [{ filePath: filePath ?? undefined, oldStr, newStr }];
    }

    // Try edits array format: { edits: [{ oldText, newText }, ...] }
    const edits = toolInput.edits ?? toolInput.changes ?? toolInput.operations;
    if (Array.isArray(edits)) {
      const diffs: DiffData[] = [];
      for (const edit of edits) {
        if (edit && typeof edit === 'object') {
          const rec = edit as Record<string, unknown>;
          const eOld = extractString(rec, EDIT_OLD_KEYS);
          const eNew = extractString(rec, EDIT_NEW_KEYS);
          if (eOld !== null && eNew !== null) {
            diffs.push({ filePath: filePath ?? undefined, oldStr: eOld, newStr: eNew });
          }
        }
      }
      return diffs.length > 0 ? diffs : null;
    }

    return null;
  }

  return null;
}

function extractString(obj: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === 'string') {
      return value;
    }
  }
  return null;
}

export default DiffView;
