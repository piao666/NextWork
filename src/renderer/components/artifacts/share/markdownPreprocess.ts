/**
 * Shared markdown preprocessing used by both the share-page snapshot
 * (documentShareSnapshot) and the in-app markdown viewer (MarkdownContent).
 */

// @ts-ignore
import remarkGfm from 'remark-gfm';

/**
 * `remark-gfm` accepts a *single* `~` as a strikethrough delimiter unless told
 * otherwise — `singleTilde` defaults to true in
 * micromark-extension-gfm-strikethrough. Chinese prose uses a lone `~` for
 * ranges and approximations (`40~50℃`、`3~5 天`), so the first two tildes of a
 * paragraph pair up and everything between them is rendered struck through:
 * a "泡10~24小时" clause in a 妙招 paragraph came out with a line through it.
 * Pin the standard `~~text~~` form instead, which is also what GitHub renders.
 * Both remark entry points (viewer + share snapshot) must use this constant.
 *
 * The tuple type is explicit on purpose: an array literal stored in a variable
 * loses the contextual `Pluggable` type react-markdown gives to inline props,
 * so `tsc` in the root build rejects a bare `[...]` here.
 */
export const REMARK_GFM_NO_SINGLE_TILDE: [typeof remarkGfm, { singleTilde: boolean }] = [
  remarkGfm,
  { singleTilde: false },
];

export interface SnapshotStyleOverrides {
  background: string;
  color: string;
}

/**
 * CommonMark raw-HTML blocks run until a blank line. When a closing tag line
 * (`</div>`) is directly followed by content with no blank line, that content
 * is swallowed into the same HTML block (and ends up inside the element after
 * rehype-raw re-assembly). Insert a blank line after standalone closing tags so
 * following markdown/notes stay outside the element. Fenced code is skipped.
 */
export function ensureBlankLineAfterHtmlClose(markdown: string): string {
  const lines = markdown.split('\n');
  const result: string[] = [];
  let inFence = false;
  for (let i = 0; i < lines.length; i += 1) {
    result.push(lines[i]);
    if (/^\s*```/.test(lines[i])) {
      inFence = !inFence;
      continue;
    }
    if (!inFence && /^\s*<\/([a-zA-Z][a-zA-Z0-9-]*)\s*>$/.test(lines[i])) {
      if (i + 1 < lines.length && lines[i + 1].trim()) {
        result.push('');
      }
    }
  }
  return result.join('\n');
}

/**
 * LLM-generated markdown often carries a <style> block whose `body { ... }`
 * rule declares the intended page design (background color, font color). A raw
 * <style> inside the rendered body would be misplaced/parsed unpredictably
 * (and, in the in-app viewer, would leak CSS rules app-wide), so strip it.
 * Share snapshots additionally re-apply `background(-color)`/`color` as
 * page-level overrides.
 */
export function extractSnapshotStyles(markdown: string): {
  markdown: string;
  overrides: SnapshotStyleOverrides;
} {
  const overrides: SnapshotStyleOverrides = { background: '', color: '' };
  const styleBlockPattern = /<style[^>]*>([\s\S]*?)<\/style>/gi;
  const cleaned = markdown.replace(styleBlockPattern, (_match, cssText: string) => {
    const bodyRule = cssText.match(/body\s*\{([^}]*)\}/i);
    if (bodyRule) {
      for (const declaration of bodyRule[1].split(';')) {
        const colon = declaration.indexOf(':');
        if (colon === -1) continue;
        const property = declaration.slice(0, colon).trim().toLowerCase();
        const value = declaration.slice(colon + 1).trim();
        if (
          (property === 'background' || property === 'background-color') &&
          !/url\(/i.test(value)
        ) {
          if (!overrides.background) overrides.background = value;
        } else if (property === 'color') {
          if (!overrides.color) overrides.color = value;
        }
      }
    }
    return '';
  });
  return { markdown: cleaned, overrides };
}

/**
 * LLM-generated markdown often emits tab-separated grids instead of pipe
 * tables:
 *
 *   项目\t数值
 *   天气\t☀️ 晴
 *
 * CommonMark has no syntax for them, so they would render as one flowing
 * paragraph. Convert contiguous tab-separated line blocks (inside fenced code
 * or indented code blocks are left untouched) into GFM pipe tables before
 * markdown parsing.
 */
export function convertTabularLinesToTables(markdown: string): string {
  const lines = markdown.split('\n');
  const result: string[] = [];
  const isTabularRow = (line: string): boolean => {
    const trimmed = line.replace(/\s+$/, '');
    if (!trimmed || /^[ \t]/.test(trimmed)) return false;
    return trimmed.indexOf('\t') !== -1;
  };
  let inFence = false;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      result.push(line);
      i += 1;
      continue;
    }
    if (!inFence && isTabularRow(line)) {
      const block: string[] = [];
      let j = i;
      while (j < lines.length && !/^\s*```/.test(lines[j]) && isTabularRow(lines[j])) {
        block.push(lines[j].replace(/\s+$/, ''));
        j += 1;
      }
      const rows = block.map(row =>
        row
          .split('\t')
          .map(cell => cell.replace(/\|/g, '\\|')),
      );
      const cols = rows[0]?.length ?? 0;
      if (block.length >= 2 && cols >= 2 && rows.every(row => row.length === cols)) {
        result.push(`| ${rows[0].join(' | ')} |`);
        result.push(`| ${rows[0].map(() => '---').join(' | ')} |`);
        for (let k = 1; k < rows.length; k += 1) {
          result.push(`| ${rows[k].join(' | ')} |`);
        }
        i = j;
        // A line immediately after the table (no blank line) would be absorbed
        // by GFM as an extra table row, so terminate the table with a blank.
        if (j < lines.length && lines[j].trim()) {
          result.push('');
        }
        continue;
      }
    }
    result.push(line);
    i += 1;
  }
  return result.join('\n');
}

/** Apply all markdown pre-processing before rendering. */
export function preprocessMarkdown(markdown: string): string {
  const { markdown: withoutStyles } = extractSnapshotStyles(ensureBlankLineAfterHtmlClose(markdown));
  return convertTabularLinesToTables(withoutStyles);
}