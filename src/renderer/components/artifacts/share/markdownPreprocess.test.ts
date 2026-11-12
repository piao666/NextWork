import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { expect, test } from 'vitest';

import { ensureBlankLineBeforeThematicBreak, preprocessMarkdown } from './markdownPreprocess';

const parseTopLevelTypes = (markdown: string): string[] => {
  const tree = unified().use(remarkParse).use(remarkGfm, { singleTilde: false }).parse(markdown);
  return tree.children.map(node =>
    node.type === 'heading' ? `heading${node.depth}` : node.type,
  );
};

test('a bare --- under prose becomes a horizontal rule instead of a setext heading', () => {
  // 定时任务「科技早报」2026-10-20 的现场形状：三段 **事件**/**影响**/**可跟进行动**
  // 紧跟一行 ---，CommonMark 把整段当 setext 下划线吞进同一个 h2。
  const original = [
    '### 1. 每日互动上线「仝人办公」Beta版',
    '**事件**：某事件描述。',
    '**影响**：某影响描述。',
    '**可跟进行动**：某行动描述。',
    '---',
    '### 2. 下一条',
  ].join('\n');

  expect(parseTopLevelTypes(original)).toEqual(['heading3', 'heading2', 'heading3']);
  expect(parseTopLevelTypes(ensureBlankLineBeforeThematicBreak(original))).toEqual([
    'heading3',
    'paragraph',
    'thematicBreak',
    'heading3',
  ]);
});

test('preprocessMarkdown no longer folds a digest body into a single h2', () => {
  const digest = [
    '# 📰 科技早报 · 2026-10-20',
    '---',
    '### 1. 第一条',
    '**事件**：A。',
    '**影响**：B。',
    '**可跟进行动**：C。',
    '---',
    '### 2. 第二条',
    '**事件**：D。',
  ].join('\n');

  const types = parseTopLevelTypes(preprocessMarkdown(digest));
  expect(types).toEqual([
    'heading1',
    'thematicBreak',
    'heading3',
    'paragraph',
    'thematicBreak',
    'heading3',
    'paragraph',
  ]);
});

test('does not insert a blank line when one is already there', () => {
  const markdown = '正文\n\n---\n后续';
  expect(ensureBlankLineBeforeThematicBreak(markdown)).toBe(markdown);
});

test('leaves a leading --- alone (front matter / document-opening rule)', () => {
  const markdown = '---\ntitle: x\n---\n正文';
  expect(ensureBlankLineBeforeThematicBreak(markdown)).toBe(markdown);
});

test('leaves fenced code untouched', () => {
  const markdown = ['```', 'dcba', '---', 'abcd', '```'].join('\n');
  expect(ensureBlankLineBeforeThematicBreak(markdown)).toBe(markdown);
});

test('leaves an indented code block untouched', () => {
  const markdown = ['正文', '', '    ---', '    更多'].join('\n');
  expect(ensureBlankLineBeforeThematicBreak(markdown)).toBe(markdown);
});

test('leaves === alone: a model writing title\\n=== means a heading', () => {
  const markdown = '标题\n===\n正文';
  expect(ensureBlankLineBeforeThematicBreak(markdown)).toBe(markdown);
});

test('handles a table row followed by --- without breaking the table', () => {
  const markdown = ['| a | b |', '| --- | --- |', '| 1 | 2 |', '---', '尾注'].join('\n');
  const types = parseTopLevelTypes(ensureBlankLineBeforeThematicBreak(markdown));
  expect(types).toEqual(['table', 'thematicBreak', 'paragraph']);
});
