/**
 * Diff 卡片的语法高亮。
 *
 * cowork/DiffView 的表格 diff 只按行上色（底色 + +/-），代码正文原本是一整块
 * 黑色。这里用 lezer 的 parser 解析文本、highlightTree 取出 token 区间，
 * 再把 token 映射成 tailwind class 交给表格自己渲染 —— 不引入 CodeMirror
 * 实例，保留原有的表格布局与交互。
 *
 * 色板抄自 CodeBlock 的 githubDiffLight/DarkHighlightStyle，
 * 让工具调用卡片里的 diff 和 markdown ```diff 代码块的观感保持一致。
 */

import { Language, LanguageDescription } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { highlightTree, Tag, tags as t } from '@lezer/highlight';
import { useEffect, useState } from 'react';

/** 超过这个行数就不做高亮，避免大文件 diff 卡顿（渲染回落为纯文本）。 */
const MAX_HIGHLIGHT_LINES = 2000;

type TokenSpec = { tags: readonly Tag[]; className: string };

/**
 * 顺序即优先级：靠前的更具体。
 * lezer 给一个节点的 tag 是一整条继承链（如 variableName 同时带 name），
 * 所以具体 tag 必须排在 t.name 之前，否则会被兜底规则吃掉。
 */
const TOKEN_SPECS: readonly TokenSpec[] = [
  { tags: [t.function(t.variableName), t.labelName], className: 'text-[#8250df] dark:text-[#d2a8ff]' },
  { tags: [t.propertyName, t.attributeName], className: 'text-[#0550ae] dark:text-[#79c0ff]' },
  {
    tags: [t.typeName, t.className, t.namespace, t.tagName],
    className: 'text-[#116329] dark:text-[#7ee787]',
  },
  { tags: [t.keyword], className: 'text-[#cf222e] dark:text-[#ff7b72]' },
  {
    tags: [t.string, t.special(t.string), t.attributeValue, t.regexp, t.escape],
    className: 'text-[#0a3069] dark:text-[#a5d6ff]',
  },
  {
    tags: [t.number, t.atom, t.bool, t.color, t.constant(t.name), t.standard(t.name)],
    className: 'text-[#0550ae] dark:text-[#79c0ff]',
  },
  {
    tags: [
      t.variableName,
      t.special(t.variableName),
      t.changed,
      t.annotation,
      t.modifier,
      t.self,
      t.definition(t.variableName),
    ],
    className: 'text-[#953800] dark:text-[#ffa657]',
  },
  { tags: [t.operator, t.operatorKeyword], className: 'text-[#0550ae] dark:text-[#79c0ff]' },
  { tags: [t.link, t.url], className: 'text-[#0969da] dark:text-[#a5d6ff]' },
  { tags: [t.meta, t.comment, t.processingInstruction], className: 'text-[#6e7781] dark:text-[#8b949e]' },
  { tags: [t.name, t.definition(t.name), t.separator], className: 'text-[#24292f] dark:text-[#c9d1d9]' },
  { tags: [t.heading], className: 'font-bold text-[#0550ae] dark:text-[#79c0ff]' },
  { tags: [t.strong], className: 'font-bold' },
  { tags: [t.emphasis], className: 'italic' },
  { tags: [t.strikethrough], className: 'line-through' },
  { tags: [t.inserted], className: 'text-[#116329] dark:text-[#7ee787]' },
  { tags: [t.deleted], className: 'text-[#82071e] dark:text-[#ffdcd7]' },
  { tags: [t.invalid], className: 'text-[#cf222e] dark:text-[#ff7b72]' },
];

/** 首匹配策略：只返回一个 class，避免多个 class 的 color 互相打架。 */
const diffTokenHighlighter = {
  style: (tags: readonly Tag[]): string | null => {
    for (const spec of TOKEN_SPECS) {
      for (const tag of spec.tags) {
        if (tags.includes(tag)) return spec.className;
      }
    }
    return null;
  },
};

/** 一行里的一段文本；className 为 null 表示无 token（沿用该行原本的字色）。 */
export interface HighlightSpan {
  text: string;
  className: string | null;
}

/**
 * 把整段文本按行切成 token 区间。
 * 返回 null 表示这次不做高亮（无 parser / 行数超限 / 解析失败），调用方回落纯文本。
 */
export function highlightLines(
  text: string,
  parser: Language['parser'] | null,
): HighlightSpan[][] | null {
  if (!parser) return null;
  // 空串（新建文件时的 oldStr、清空文件的 newStr）是「这一侧没有行」，不是高亮失败：
  // 返回空数组，另一侧照常高亮。
  if (text.length === 0) return [];

  const rawLines = text.split('\n');
  if (rawLines.length > MAX_HIGHLIGHT_LINES) return null;

  let tree;
  try {
    tree = parser.parse(text);
  } catch {
    return null;
  }

  // 每行的起始偏移（用逐行长度累加，而不是 indexOf，避免重复内容定位错误）
  const lineStarts = new Array<number>(rawLines.length);
  let offset = 0;
  for (let i = 0; i < rawLines.length; i++) {
    lineStarts[i] = offset;
    offset += rawLines[i].length + 1; // 行尾的 '\n'
  }

  // highlightTree 只回调「有 class 的区间」，中间空档要自己补成 null
  const segments: Array<{ from: number; to: number; className: string | null }> = [];
  let cursor = 0;
  highlightTree(tree, diffTokenHighlighter, (from, to, className) => {
    if (from > cursor) segments.push({ from: cursor, to: from, className: null });
    segments.push({ from, to, className });
    cursor = to;
  });
  if (cursor < text.length) segments.push({ from: cursor, to: text.length, className: null });

  const result: HighlightSpan[][] = [];
  let segIndex = 0;
  for (let i = 0; i < rawLines.length; i++) {
    const lineStart = lineStarts[i];
    const lineEnd = lineStart + rawLines[i].length;
    // 跳过整段落在本行之前的 token（跨行 token 会留着，由下面裁剪到本行范围）
    while (segIndex < segments.length && segments[segIndex].to <= lineStart) segIndex++;

    const spans: HighlightSpan[] = [];
    for (let k = segIndex; k < segments.length && segments[k].from < lineEnd; k++) {
      const from = Math.max(segments[k].from, lineStart);
      const to = Math.min(segments[k].to, lineEnd);
      if (to > from) spans.push({ text: text.slice(from, to), className: segments[k].className });
    }
    result.push(spans);
  }

  return result;
}

/**
 * 依据文件路径解析出对应语言的 parser；识别不出（或尚未加载完）时返回 null。
 * 语言包走动态 import，与 CodeBlock 共用同一份加载结果。
 */
export function useDiffParser(filePath?: string): Language['parser'] | null {
  const [parser, setParser] = useState<Language['parser'] | null>(null);

  useEffect(() => {
    if (!filePath) {
      setParser(null);
      return undefined;
    }

    const desc = LanguageDescription.matchFilename(languages, filePath);
    if (!desc) {
      setParser(null);
      return undefined;
    }
    if (desc.support) {
      setParser(desc.support.language.parser);
      return undefined;
    }

    let cancelled = false;
    desc
      .load()
      .then((support) => {
        if (!cancelled) setParser(support.language.parser);
      })
      .catch(() => {
        if (!cancelled) setParser(null);
      });
    return () => {
      cancelled = true;
    };
  }, [filePath]);

  return parser;
}