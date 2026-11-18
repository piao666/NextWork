import { describe, expect, test } from 'vitest';

import { DEFAULT_MARKDOWN_CHUNK_SPLIT, splitMarkdownIntoChunks } from './markdownChunking';

const section = (n: number): string => [
  `## 测试章节 ${n}`,
  '',
  `这是第 ${n} 个测试章节的段落，包含中文与 English text。`,
  '',
  '- 项目编号：00001',
  '- 文档用途：大文件解析与渲染测试',
  '',
  '| 字段 | 数值 | 说明 |',
  '| --- | ---: | --- |',
  '| 章节 | 1 | 当前章节的序号 |',
  '| 类型 | 示例 | 可重复测试数据 |',
  '',
  '```text',
  'section=1',
  'purpose=markdown-large-file-test',
  'encoding=utf-8',
  '```',
  '',
].join('\n');

describe('splitMarkdownIntoChunks', () => {
  test('empty input yields no chunks', () => {
    expect(splitMarkdownIntoChunks('')).toEqual([]);
    expect(splitMarkdownIntoChunks('   \n\n  ')).toEqual([]);
  });

  test('small document stays in one chunk', () => {
    const chunks = splitMarkdownIntoChunks('# Title\n\nbody paragraph');
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toContain('# Title');
  });

  test('fenced code blocks are never split apart', () => {
    // 构造一个跨空行、跨 maxLines 的巨型 fence：切分绝不能把开闭拆开。
    const fenceLines: string[] = [];
    for (let i = 0; i < DEFAULT_MARKDOWN_CHUNK_SPLIT.maxLines + 40; i += 1) {
      fenceLines.push(`line-${i}`);
      if (i % 10 === 5) fenceLines.push(''); // fence 内部空行
    }
    const content = `before\n\n\`\`\`\n${fenceLines.join('\n')}\n\`\`\`\n\nafter`;
    const chunks = splitMarkdownIntoChunks(content);
    for (const chunk of chunks) {
      const fences = (chunk.match(/```/g) ?? []).length;
      expect(fences % 2).toBe(0);
    }
    const joined = chunks.join('\n');
    expect(joined).toContain('```');
    expect(joined).toContain('after');
  });

  test('display math blocks spanning blank lines stay in one chunk', () => {
    const math = [
      '$$',
      'E = mc^2',
      '',
      '\\frac{a}{b} = c',
      '',
      '$$',
    ].join('\n');
    const content = `# 前言\n\n${math}\n\n# 后记`;
    const chunks = splitMarkdownIntoChunks(content);
    const mathChunk = chunks.find(c => c.includes('E = mc^2'));
    expect(mathChunk).toBeDefined();
    expect(mathChunk).toContain('$$');
    expect(mathChunk).toContain('\\frac{a}{b} = c');
  });

  test('GFM tables are never cut in half', () => {
    const rows: string[] = ['| 字段 | 数值 |', '| --- | --- |'];
    for (let i = 0; i < 200; i += 1) rows.push(`| 行 ${i} | 值 ${i} |`);
    const content = `标题\n\n${rows.join('\n')}\n\n结尾`;
    const chunks = splitMarkdownIntoChunks(content);
    for (const chunk of chunks) {
      // 任何一块里，表头分隔行一旦出现，必须与表头成对。
      if (chunk.includes('| --- |')) {
        expect(chunk.indexOf('| 字段 |')).toBeLessThan(chunk.indexOf('| --- |'));
      }
    }
    expect(chunks.join('\n')).toContain('| 行 199 |');
  });

  test('chunk sizes respect the line budget for line-split-safe content', () => {
    // 重复短段（内容行 1 行 + 块间空行）：聚合到 maxLines 内容行即切块。
    // chunk 保留块间空行（保拼接无损），预算只数非空行。
    const paragraphs: string[] = [];
    for (let i = 0; i < 300; i += 1) paragraphs.push(`段 ${i} 一行。`, '');
    const chunks = splitMarkdownIntoChunks(paragraphs.join('\n'));
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      const contentLines = chunk.split('\n').filter(line => line.trim() !== '').length;
      expect(contentLines).toBeLessThanOrEqual(
        DEFAULT_MARKDOWN_CHUNK_SPLIT.maxLines + 1,
      );
    }
  });

  test('the 3.1MB production sample splits into bounded chunks without losing content', () => {
    // 会话 5c460627 形态：5791 个重复章节 ≈ 11 万行 / 3.1MB。样本缩到 5000 章
    // （约 1.2MB）验证同一形态。
    const content = Array.from({ length: 5000 }, (_, i) => section(i + 1)).join('\n');
    expect(content.length).toBeGreaterThan(1024 * 1024);
    const chunks = splitMarkdownIntoChunks(content);
    expect(chunks.length).toBeGreaterThan(16);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(
        DEFAULT_MARKDOWN_CHUNK_SPLIT.maxBytes * 2,
      );
    }
    const roundTrip = chunks.join('\n');
    expect(roundTrip).toContain('测试章节 1');
    expect(roundTrip).toContain('测试章节 1200');
    // 拼接无损：只允许块尾空白差异（块间空行归一）。
    expect(roundTrip.replace(/\n+/g, '\n').trimEnd()).toBe(
      content.replace(/\n+/g, '\n').trimEnd(),
    );
  });
});
