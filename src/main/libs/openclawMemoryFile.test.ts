import { expect, test, vi } from 'vitest';

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getAppPath: () => process.cwd(),
    getPath: () => '/tmp',
    getLocale: () => 'zh-CN',
  },
}));

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  addMemoryEntry,
  deleteMemoryEntry,
  ensureDefaultIdentity,
  formatMemoryEntryText,
  migrateSqliteToMemoryMd,
  parseMemoryMd,
  readMemoryFileRaw,
  resolveMemoryFilePath,
  searchMemoryEntries,
  serializeMemoryMd,
  splitEntryAnnotations,
  updateMemoryEntry,
  writeMemoryFileRaw,
} from './openclawMemoryFile';

// ---- helpers ----------------------------------------------------------------

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-memoryfile-test-'));
}

function cleanupDir(dir: string) {
  fs.rmSync(dir, { recursive: true, force: true });
}

function memFilePath(dir: string) {
  return path.join(dir, 'MEMORY.md');
}

// ==================== parseMemoryMd ====================

test('parseMemoryMd: extracts top-level bullet lines', () => {
  const md = `# User Memories\n\n- I am a software engineer\n- I prefer dark mode\n`;
  const entries = parseMemoryMd(md);
  expect(entries.length).toBe(2);
  expect(entries[0].text).toBe('I am a software engineer');
  expect(entries[1].text).toBe('I prefer dark mode');
});

test('parseMemoryMd: each entry has a stable SHA-1 id', () => {
  const md = `- Hello world\n`;
  const entries = parseMemoryMd(md);
  expect(entries.length).toBe(1);
  expect(entries[0].id).toMatch(/^[0-9a-f]{40}$/);
});

test('parseMemoryMd: deduplications identical entries (same fingerprint)', () => {
  const md = `- same entry\n- same entry\n- same entry\n`;
  const entries = parseMemoryMd(md);
  expect(entries.length).toBe(1);
});

test('parseMemoryMd: fingerprint is case-insensitive and punctuation-agnostic', () => {
  const md = `- Hello, World!\n- hello world\n`;
  const entries = parseMemoryMd(md);
  expect(entries.length).toBe(1);
});

test('parseMemoryMd: headings are not entries; prose paragraphs are', () => {
  const md = `# User Memories\n\nSome prose paragraph.\n\n## Section\n\n- a bullet entry\n`;
  const entries = parseMemoryMd(md);
  expect(entries.length).toBe(2);
  expect(entries[0].text).toBe('Some prose paragraph.');
  expect(entries[0].section).toBeUndefined();
  expect(entries[1].text).toBe('a bullet entry');
  expect(entries[1].section).toBe('Section');
});

test('parseMemoryMd: skips bullets inside fenced code blocks', () => {
  const md = `- real entry\n\`\`\`\n- fake bullet inside code\n\`\`\`\n- another real entry\n`;
  const entries = parseMemoryMd(md);
  expect(entries.length).toBe(2);
  expect(entries.every((e: { text: string }) => !e.text.includes('fake'))).toBeTruthy();
});

test('parseMemoryMd: empty string returns empty array', () => {
  expect(parseMemoryMd('')).toEqual([]);
});

test('parseMemoryMd: preserves entry text verbatim; fingerprint ignores extra whitespace', () => {
  const md = `- text  with   extra   spaces\n- text with extra spaces\n`;
  const entries = parseMemoryMd(md);
  expect(entries.length).toBe(1);
  expect(entries[0].text).toBe('text  with   extra   spaces');
});

test('parseMemoryMd: legacy flat files keep the same content-addressed ids', () => {
  // The pre-block parser produced sha1(normalized single-line text).
  // sha1('hello world') pins that the id scheme is unchanged for flat files.
  const entries = parseMemoryMd('- Hello world\n');
  expect(entries[0].id).toBe('2aae6c35c94fcfb415dbe95f408b9ce91ee846ed');
});

// ==================== serializeMemoryMd ====================

test('serializeMemoryMd: produces header + bullet lines', () => {
  const entries = [
    { id: 'abc', text: 'I am an engineer' },
    { id: 'def', text: 'I prefer TypeScript' },
  ];
  const md = serializeMemoryMd(entries);
  expect(md).toMatch(/^# User Memories\n/);
  expect(md).toMatch(/- I am an engineer\n/);
  expect(md).toMatch(/- I prefer TypeScript\n/);
});

test('serializeMemoryMd: empty entries produces header only', () => {
  const md = serializeMemoryMd([]);
  expect(md.trim()).toBe('# User Memories');
});

test('serializeMemoryMd: output is parseable round-trip', () => {
  const original = [
    { id: 'a1', text: 'I live in Shanghai' },
    { id: 'b2', text: 'I prefer dark mode' },
  ];
  const md = serializeMemoryMd(original);
  const parsed = parseMemoryMd(md);
  expect(parsed.length).toBe(2);
  expect(parsed.some((e: { text: string }) => e.text === 'I live in Shanghai')).toBeTruthy();
  expect(parsed.some((e: { text: string }) => e.text === 'I prefer dark mode')).toBeTruthy();
});

// ==================== resolveMemoryFilePath ====================

test('resolveMemoryFilePath: uses provided directory', () => {
  const p = resolveMemoryFilePath('/my/workspace');
  expect(p).toBe(path.join('/my/workspace', 'MEMORY.md'));
});

test('resolveMemoryFilePath: falls back to ~/.openclaw/workspace when empty', () => {
  const p = resolveMemoryFilePath('');
  expect(p).toMatch(/\.openclaw[/\\]workspace[/\\]MEMORY\.md$/);
});

test('resolveMemoryFilePath: falls back when undefined', () => {
  const p = resolveMemoryFilePath(undefined);
  expect(p).toMatch(/MEMORY\.md$/);
});

// ==================== addMemoryEntry ====================

test('addMemoryEntry: adds a new entry to an empty file', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    const entry = addMemoryEntry(filePath, 'I am a backend developer');
    expect(entry.text).toBe('I am a backend developer');
    expect(entry.id).toMatch(/^[0-9a-f]{40}$/);

    const contents = fs.readFileSync(filePath, 'utf-8');
    expect(contents).toMatch(/- I am a backend developer/);
  } finally {
    cleanupDir(dir);
  }
});

// ==================== 二·补 B · A 阶段：元数据分离 ====================

/** 引擎 dreaming 写入的真实元数据模板（short-term-promotion-apply.ts:84/90）。 */
const RECALL_META =
  '[score=0.800 signals=3 recalls=4 avg=0.750 source=MEMORY.md:5-5]';
const CARRIER_META = '<!-- trigger: 项目进展 --> <!-- importance: 7 -->';

test('splitEntryAnnotations: 只剥行尾召回元数据与 carrier，正文逐字保留', () => {
  const { visible, annotations } = splitEntryAnnotations(
    `项目 A：负责人张三。 ${RECALL_META} ${CARRIER_META}`,
  );
  expect(visible).toBe('项目 A：负责人张三。');
  expect(annotations?.recall).toBe(RECALL_META);
  expect(annotations?.carriers).toBe(`${CARRIER_META.split(' --> ')[0]} --> ${CARRIER_META.split(' --> ')[1]}`);
  // raw 保留含前导空白的后缀，可见正文 + raw 必须与输入逐字节相同。
  expect(`${visible}${annotations?.raw}`).toBe(
    `项目 A：负责人张三。 ${RECALL_META} ${CARRIER_META}`,
  );
});

test('splitEntryAnnotations: 无元数据的正文原样返回，不生成 annotations', () => {
  const plain = '项目 A：负责人张三。';
  const result = splitEntryAnnotations(plain);
  expect(result.visible).toBe(plain);
  expect(result.annotations).toBeUndefined();
});

test('splitEntryAnnotations: 中间的 carrier 不剥——只有行尾才是机器注解', () => {
  // 正文里恰好出现的注释不能被当成元数据吞掉；引擎的 strip 是全局剥，
  // 主进程刻意只剥行尾，避免改写用户正文。
  const text = '这条记忆提到了 <!-- trigger: 示例 --> 这个写法';
  const { visible, annotations } = splitEntryAnnotations(text);
  expect(visible).toBe(text);
  expect(annotations).toBeUndefined();
});

test('splitEntryAnnotations: 多行块只从最后一行剥', () => {
  const { visible, annotations } = splitEntryAnnotations(
    `发布流程：\n  - 先升版本号\n  - 再跑安装包验证 ${RECALL_META}`,
  );
  expect(visible).toBe('发布流程：\n  - 先升版本号\n  - 再跑安装包验证');
  expect(annotations?.recall).toBe(RECALL_META);
});

test('splitEntryAnnotations: 整行都是元数据时不剥（剥完是空串）', () => {
  const text = `${RECALL_META} ${CARRIER_META}`;
  const result = splitEntryAnnotations(text);
  // 保留原文：至少能在 UI 里看到并手动删除，而不是让 serializeEntryLines
  // 抛「Memory text is required」。
  expect(result.visible).toBe(text);
  expect(result.annotations).toBeUndefined();
});

test('splitEntryAnnotations: Source 溯源引用也归入注解', () => {
  const { visible, annotations } = splitEntryAnnotations(
    'promoted fact Source: memory/2026-06-23.md#L74-L74 <!-- trigger: 发布 --> <!-- importance: 8 -->',
  );
  expect(visible).toBe('promoted fact');
  expect(annotations?.source).toBe('Source: memory/2026-06-23.md#L74-L74');
  expect(annotations?.carriers).toContain('trigger');
  expect(`${visible}${annotations?.raw}`).toBe(
    'promoted fact Source: memory/2026-06-23.md#L74-L74 <!-- trigger: 发布 --> <!-- importance: 8 -->',
  );
});

test('parseMemoryMd: 元数据不进 entry.text，但进 annotations', () => {
  const md = `## 项目\n\n- 项目 A：负责人张三。 ${RECALL_META} ${CARRIER_META}\n`;
  const [entry] = parseMemoryMd(md);
  expect(entry.text).toBe('项目 A：负责人张三。');
  expect(entry.section).toBe('项目');
  expect(entry.annotations?.recall).toBe(RECALL_META);
  expect(entry.annotations?.raw).toContain(RECALL_META);
});

test('parseMemoryMd: 同一事实只有 recalls 变化 → id 相同', () => {
  // §2.8.1：id 曾随 recall 计数漂移，导致 updateMemoryEntry 定位不到。
  const make = (recalls: number) =>
    `- 项目 A：负责人张三。 [score=0.800 signals=3 recalls=${recalls} avg=0.750 source=MEMORY.md:5-5] ${CARRIER_META}\n`;
  const [four] = parseMemoryMd(make(4));
  const [nine] = parseMemoryMd(make(9));
  expect(four.id).toBe(nine.id);
  expect(four.text).toBe(nine.text);
  // 但元数据本身没有丢。
  expect(four.annotations?.recall).toContain('recalls=4');
  expect(nine.annotations?.recall).toContain('recalls=9');
});

test('parse → serialize 往返：含元数据的文件逐字节还原', () => {
  const md = [
    '# Long-Term Memory',
    '',
    '## 项目',
    '',
    `- 项目 A：负责人张三。 ${RECALL_META} ${CARRIER_META}`,
    '',
    `- 部署脚本放在 scripts 目录下。 [score=0.950 signals=2 recalls=7 avg=0.900 source=MEMORY.md:9-9] <!-- trigger: 部署 --> <!-- importance: 9 -->`,
    '',
  ].join('\n');

  const entries = parseMemoryMd(md);
  expect(entries.length).toBe(2);

  // 单看条目：可见正文 + raw 注解 = 磁盘上那一行（去掉列表标记后）。
  expect(formatMemoryEntryText(entries[0])).toBe(`项目 A：负责人张三。 ${RECALL_META} ${CARRIER_META}`);

  // 整文件序列化（serializeMemoryMd 会重写 header 与空行，故只比对条目行）。
  const reserialized = serializeMemoryMd(entries);
  const reparsed = parseMemoryMd(reserialized);
  expect(reparsed.map((e) => `- ${formatMemoryEntryText(e)}`)).toEqual([
    `- 项目 A：负责人张三。 ${RECALL_META} ${CARRIER_META}`,
    '- 部署脚本放在 scripts 目录下。 [score=0.950 signals=2 recalls=7 avg=0.900 source=MEMORY.md:9-9] <!-- trigger: 部署 --> <!-- importance: 9 -->',
  ]);
  // 二次解析的 id 与首次相同（id 只由可见正文决定）。
  expect(reparsed.map((e) => e.id)).toEqual(entries.map((e) => e.id));
});

test('§2.8.2 验收：6 条不同事实带相同元数据模板 → 6 条全落盘', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    const facts = [
      '用户偏好使用深色模式进行代码调试。',
      '用户偏好使用浅色模式进行代码调试。',
      '这是个阻塞上线的问题需要处理。',
      '这不是个阻塞上线的问题需要处理。',
      '第 0 条记忆：部署脚本放在 scripts 目录下。',
      '第 7 条记忆：部署脚本放在 scripts 目录下。',
    ];
    const outcomes = facts.map((fact) => {
      const result = addMemoryEntry(filePath, `${fact} ${RECALL_META} ${CARRIER_META}`);
      return { fact, duplicate: result.duplicate === true, score: result.matchScore };
    });

    expect(outcomes.filter((o) => o.duplicate)).toEqual([]);
    expect(parseMemoryMd(fs.readFileSync(filePath, 'utf-8')).length).toBe(6);
  } finally {
    cleanupDir(dir);
  }
});

test('updateMemoryEntry: 编辑可见正文后元数据原样保留', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    const original = `- 项目 A：负责人张三。 ${RECALL_META} ${CARRIER_META}\n`;
    fs.writeFileSync(filePath, original, 'utf-8');
    const [entry] = parseMemoryMd(original);

    // 模拟编辑框：只传可见正文（不含元数据）。
    const updated = updateMemoryEntry(filePath, entry.id, '项目 A：负责人张三，负责后端接口联调。');
    expect(updated?.text).toBe('项目 A：负责人张三，负责后端接口联调。');

    const written = fs.readFileSync(filePath, 'utf-8');
    // 正文变了，元数据必须还在——否则 Source 断链、trigger 召回失效、
    // importance 排序归零（§2.8.3）。
    expect(written).toContain(`项目 A：负责人张三，负责后端接口联调。 ${RECALL_META} ${CARRIER_META}`);
  } finally {
    cleanupDir(dir);
  }
});

test('updateMemoryEntry: 未改动正文时 id 与注解都保持稳定', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    const original = `- 项目 A：负责人张三。 ${RECALL_META} ${CARRIER_META}\n`;
    fs.writeFileSync(filePath, original, 'utf-8');
    const [entry] = parseMemoryMd(original);

    const result = updateMemoryEntry(filePath, entry.id, '项目 A：负责人张三。');
    // 命中「文本未变」的短路：返回的 id 必须与入参一致，否则渲染层的
    // coworkMemoryEditingId 会立刻失效（§2.8.1 的后果链）。
    expect(result?.id).toBe(entry.id);
    expect(result?.annotations?.raw).toBe(entry.annotations?.raw);
    expect(fs.readFileSync(filePath, 'utf-8')).toBe(original);
  } finally {
    cleanupDir(dir);
  }
});

test('deleteMemoryEntry: 删除含元数据的条目后其余条目元数据不受影响', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    const keep = `- 保留的条目。 ${RECALL_META} ${CARRIER_META}`;
    const remove = `- 要删掉的条目。 [score=0.900 signals=1 recalls=2 avg=0.800 source=MEMORY.md:9-9] <!-- trigger: 其他 --> <!-- importance: 5 -->`;
    fs.writeFileSync(filePath, `${keep}\n\n${remove}\n`, 'utf-8');

    const [keepEntry, removeEntry] = parseMemoryMd(fs.readFileSync(filePath, 'utf-8'));
    expect(deleteMemoryEntry(filePath, removeEntry.id)).toBe(true);

    const written = fs.readFileSync(filePath, 'utf-8');
    expect(written).toContain(keep);
    expect(written).not.toContain('要删掉的条目');
    expect(parseMemoryMd(written).map((e) => e.id)).toEqual([keepEntry.id]);
  } finally {
    cleanupDir(dir);
  }
});

test('addMemoryEntry: skips duplicate (same fingerprint)', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    addMemoryEntry(filePath, 'I prefer Python');
    addMemoryEntry(filePath, 'I prefer Python');  // duplicate

    const entries = parseMemoryMd(fs.readFileSync(filePath, 'utf-8'));
    expect(entries.length).toBe(1);
  } finally {
    cleanupDir(dir);
  }
});

test('addMemoryEntry: deduplication is case-insensitive', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    addMemoryEntry(filePath, 'I love coffee');
    addMemoryEntry(filePath, 'i love coffee');  // same fingerprint

    const entries = parseMemoryMd(fs.readFileSync(filePath, 'utf-8'));
    expect(entries.length).toBe(1);
  } finally {
    cleanupDir(dir);
  }
});

test('addMemoryEntry: creates parent directories if missing', () => {
  const dir = makeTmpDir();
  try {
    const deepPath = path.join(dir, 'subdir', 'nested', 'MEMORY.md');
    addMemoryEntry(deepPath, 'test entry');
    expect(fs.existsSync(deepPath)).toBeTruthy();
  } finally {
    cleanupDir(dir);
  }
});

test('addMemoryEntry: throws for empty text', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    expect(() => addMemoryEntry(filePath, '')).toThrow(/required/i);
  } finally {
    cleanupDir(dir);
  }
});

// ==================== 语义去重 gate ====================

test('addMemoryEntry: 精确重复 → 返回已有条目并标记 duplicate', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    const first = addMemoryEntry(filePath, 'I prefer dark mode');

    const second = addMemoryEntry(filePath, 'I prefer dark mode');

    expect(second.duplicate).toBe(true);
    expect(second.matchScore).toBe(1);
    expect(second.matchedId).toBe(first.id);
    expect(parseMemoryMd(fs.readFileSync(filePath, 'utf-8')).length).toBe(1);
  } finally {
    cleanupDir(dir);
  }
});

test('addMemoryEntry: 大小写/标点不同 → 精确指纹命中，不新增', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    addMemoryEntry(filePath, 'I prefer Dark Mode.');

    const second = addMemoryEntry(filePath, 'i prefer dark mode');

    expect(second.duplicate).toBe(true);
    expect(parseMemoryMd(fs.readFileSync(filePath, 'utf-8')).length).toBe(1);
  } finally {
    cleanupDir(dir);
  }
});

test('addMemoryEntry: 英文人称前缀改写 → 语义命中（实测 0.9492）', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    // 归一化后 30 字符（≥ SEMANTIC_DEDUP_MIN_LENGTH），语义判重生效。
    addMemoryEntry(filePath, 'I prefer dark mode for the code editor');

    const second = addMemoryEntry(filePath, 'the user prefers dark mode for the code editor');

    expect(second.duplicate).toBe(true);
    expect(second.matchScore).toBeGreaterThanOrEqual(0.94);
    expect(parseMemoryMd(fs.readFileSync(filePath, 'utf-8')).length).toBe(1);
  } finally {
    cleanupDir(dir);
  }
});

test('addMemoryEntry: 只差数字 → 不同事实，两条都留', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    addMemoryEntry(filePath, '第 0 条记忆：这是一条足够长的独立事实，编号 0');

    // 抹掉数字后两串完全相同 → 唯一的差异是数字本身。
    // 原始 bigram 分数会到 0.875（越过 0.82），但数字就是内容。
    addMemoryEntry(filePath, '第 7 条记忆：这是一条足够长的独立事实，编号 7');

    expect(parseMemoryMd(fs.readFileSync(filePath, 'utf-8')).length).toBe(2);
  } finally {
    cleanupDir(dir);
  }
});

test('addMemoryEntry: 长句只换一个词（浅色/深色）→ 不同事实，两条都留', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    addMemoryEntry(filePath, '我喜欢深色模式，因为我经常在夜间工作调试代码');

    // 原始 bigram 分数 0.8947——共享的模板文字把分数撑得很高。
    addMemoryEntry(filePath, '我喜欢浅色模式，因为我经常在夜间工作调试代码');

    expect(parseMemoryMd(fs.readFileSync(filePath, 'utf-8')).length).toBe(2);
  } finally {
    cleanupDir(dir);
  }
});

test('addMemoryEntry: 否定句 vs 肯定句 → 不同事实，两条都留', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    addMemoryEntry(filePath, '这是个阻塞上线的严重问题');

    addMemoryEntry(filePath, '这不是个阻塞上线的严重问题');

    expect(parseMemoryMd(fs.readFileSync(filePath, 'utf-8')).length).toBe(2);
  } finally {
    cleanupDir(dir);
  }
});

test('addMemoryEntry: 中文反义（喜欢 vs 讨厌）→ 低于阈值，两条都留', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    addMemoryEntry(filePath, '我喜欢深色模式并且经常在夜间工作');

    addMemoryEntry(filePath, '我讨厌深色模式并且经常在夜间工作');

    expect(parseMemoryMd(fs.readFileSync(filePath, 'utf-8')).length).toBe(2);
  } finally {
    cleanupDir(dir);
  }
});

test('addMemoryEntry: 中文同义改写 → 实测 0 分，两条都留（算法能力边界）', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    addMemoryEntry(filePath, '我偏爱深色模式并且经常在夜间工作');

    // 字符 bigram 与词频都没有交集：这套算法判不出同义改写。
    // 这里按实测钉死行为——真要支持必须换算法（同义词表 / embedding），
    // 而不是调阈值。
    addMemoryEntry(filePath, '我更喜欢使用暗色主题并且经常在夜间工作');

    expect(parseMemoryMd(fs.readFileSync(filePath, 'utf-8')).length).toBe(2);
  } finally {
    cleanupDir(dir);
  }
});

test('addMemoryEntry: 完全无关的两条 → 正常追加', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    addMemoryEntry(filePath, 'I prefer dark mode');

    const second = addMemoryEntry(filePath, 'schedule the meeting for Friday');

    expect(second.duplicate).toBeUndefined();
    expect(parseMemoryMd(fs.readFileSync(filePath, 'utf-8')).length).toBe(2);
  } finally {
    cleanupDir(dir);
  }
});

test('addMemoryEntry: 短文本只走精确去重，不做语义判重', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    addMemoryEntry(filePath, 'I prefer dark mode');

    // 归一化后仅 14 字符，低于 SEMANTIC_DEDUP_MIN_LENGTH。
    // 若不设下限，`the user prefers dark mode` 的 bigram Dice 是 0.8889
    //（越过 0.94 阈值？不，低于——但同样短的对会越过）。短文本里
    //「只差一个字」通常就是不同的事实，所以整段跳过语义判重。
    const second = addMemoryEntry(filePath, 'the user prefers dark mode');

    expect(second.duplicate).toBeUndefined();
    expect(parseMemoryMd(fs.readFileSync(filePath, 'utf-8')).length).toBe(2);
  } finally {
    cleanupDir(dir);
  }
});

test('addMemoryEntry: 重复命中时不改写文件（内容与 mtime 都不变）', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    addMemoryEntry(filePath, 'I prefer dark mode');
    const before = fs.readFileSync(filePath, 'utf-8');
    const beforeMtime = fs.statSync(filePath).mtimeMs;

    addMemoryEntry(filePath, 'I prefer dark mode');

    expect(fs.readFileSync(filePath, 'utf-8')).toBe(before);
    expect(fs.statSync(filePath).mtimeMs).toBe(beforeMtime);
  } finally {
    cleanupDir(dir);
  }
});

test('addMemoryEntry: 写入后不残留 .lock 侧车文件', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    addMemoryEntry(filePath, 'I prefer dark mode');
    expect(fs.existsSync(`${filePath}.lock`)).toBe(false);
  } finally {
    cleanupDir(dir);
  }
});

test('updateMemoryEntry: 改成与另一条等价的文本 → 拒绝更新并返回已有条目', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    addMemoryEntry(filePath, 'I prefer dark mode for the code editor');
    const second = addMemoryEntry(filePath, 'I work in Beijing on the payment service');

    const result = updateMemoryEntry(
      filePath,
      second.id,
      'the user prefers dark mode for the code editor',
    );

    expect(result?.duplicate).toBe(true);
    // 文件里仍是原来两条，second 的旧文本没有被改写。
    const entries = parseMemoryMd(fs.readFileSync(filePath, 'utf-8'));
    expect(entries.length).toBe(2);
    expect(entries.some((e) => e.text === 'I work in Beijing on the payment service')).toBe(true);
    expect(entries.some((e) => e.text === 'the user prefers dark mode for the code editor')).toBe(false);
  } finally {
    cleanupDir(dir);
  }
});

// ==================== updateMemoryEntry ====================

test('updateMemoryEntry: updates text of an existing entry', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    const original = addMemoryEntry(filePath, 'I work in Beijing');
    const updated = updateMemoryEntry(filePath, original.id, 'I work in Shanghai');

    expect(updated).not.toBe(null);
    expect(updated.text).toBe('I work in Shanghai');

    const contents = fs.readFileSync(filePath, 'utf-8');
    expect(contents).toMatch(/I work in Shanghai/);
    expect(contents).not.toMatch(/I work in Beijing/);
  } finally {
    cleanupDir(dir);
  }
});

test('updateMemoryEntry: new id is fingerprint of new text (content-based)', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    const e1 = addMemoryEntry(filePath, 'old text');
    const e2 = updateMemoryEntry(filePath, e1.id, 'new text');

    expect(e2.id).not.toBe(e1.id);
  } finally {
    cleanupDir(dir);
  }
});

test('updateMemoryEntry: returns null for non-existent id', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    addMemoryEntry(filePath, 'some entry');
    const result = updateMemoryEntry(filePath, 'nonexistent-id-0000', 'new text');
    expect(result).toBe(null);
  } finally {
    cleanupDir(dir);
  }
});

// ==================== deleteMemoryEntry ====================

test('deleteMemoryEntry: removes an existing entry', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    const e = addMemoryEntry(filePath, 'to be deleted');
    const removed = deleteMemoryEntry(filePath, e.id);
    expect(removed).toBe(true);

    const entries = parseMemoryMd(fs.readFileSync(filePath, 'utf-8'));
    expect(entries.length).toBe(0);
  } finally {
    cleanupDir(dir);
  }
});

test('deleteMemoryEntry: returns false for non-existent id', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    addMemoryEntry(filePath, 'keep this');
    const result = deleteMemoryEntry(filePath, 'does-not-exist');
    expect(result).toBe(false);

    // Remaining entry untouched
    const entries = parseMemoryMd(fs.readFileSync(filePath, 'utf-8'));
    expect(entries.length).toBe(1);
  } finally {
    cleanupDir(dir);
  }
});

test('deleteMemoryEntry: preserves other entries when deleting one', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    addMemoryEntry(filePath, 'keep entry A');
    const target = addMemoryEntry(filePath, 'delete me');
    addMemoryEntry(filePath, 'keep entry B');

    deleteMemoryEntry(filePath, target.id);

    const entries = parseMemoryMd(fs.readFileSync(filePath, 'utf-8'));
    expect(entries.length).toBe(2);
    expect(entries.some((e: { text: string }) => e.text === 'keep entry A')).toBeTruthy();
    expect(entries.some((e: { text: string }) => e.text === 'keep entry B')).toBeTruthy();
  } finally {
    cleanupDir(dir);
  }
});

// ==================== searchMemoryEntries ====================

test('searchMemoryEntries: returns all entries for empty query', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    addMemoryEntry(filePath, 'I love TypeScript');
    addMemoryEntry(filePath, 'I live in Tokyo');
    addMemoryEntry(filePath, 'I prefer vim keybindings');

    const results = searchMemoryEntries(filePath, '');
    expect(results.length).toBe(3);
  } finally {
    cleanupDir(dir);
  }
});

test('searchMemoryEntries: filters by case-insensitive substring', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    addMemoryEntry(filePath, 'I love TypeScript');
    addMemoryEntry(filePath, 'I live in Tokyo');
    addMemoryEntry(filePath, 'I prefer vim keybindings');

    const results = searchMemoryEntries(filePath, 'tokyo');
    expect(results.length).toBe(1);
    expect(results[0].text).toBe('I live in Tokyo');
  } finally {
    cleanupDir(dir);
  }
});

test('searchMemoryEntries: returns empty array when no match', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    addMemoryEntry(filePath, 'I prefer Python');

    const results = searchMemoryEntries(filePath, 'javascript');
    expect(results).toEqual([]);
  } finally {
    cleanupDir(dir);
  }
});

// ==================== migrateSqliteToMemoryMd ====================

test('migrateSqliteToMemoryMd: is idempotent - returns 0 if already done', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    const source = {
      isMigrationDone: () => true,
      markMigrationDone: () => {},
      getActiveMemoryTexts: () => ['text A', 'text B'],
    };

    const count = migrateSqliteToMemoryMd(filePath, source);
    expect(count).toBe(0);
    expect(fs.existsSync(filePath)).toBe(false);
  } finally {
    cleanupDir(dir);
  }
});

test('migrateSqliteToMemoryMd: migrates texts to MEMORY.md and marks done', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    let done = false;
    const source = {
      isMigrationDone: () => false,
      markMigrationDone: () => { done = true; },
      getActiveMemoryTexts: () => ['I live in Beijing', 'I prefer dark mode'],
    };

    const count = migrateSqliteToMemoryMd(filePath, source);
    expect(count).toBe(2);
    expect(done).toBe(true);

    const entries = parseMemoryMd(fs.readFileSync(filePath, 'utf-8'));
    expect(entries.length).toBe(2);
    expect(entries.some((e: { text: string }) => e.text === 'I live in Beijing')).toBeTruthy();
  } finally {
    cleanupDir(dir);
  }
});

test('migrateSqliteToMemoryMd: skips duplicates that already exist in MEMORY.md', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    // Pre-populate with one entry
    addMemoryEntry(filePath, 'I live in Beijing');

    let done = false;
    const source = {
      isMigrationDone: () => false,
      markMigrationDone: () => { done = true; },
      getActiveMemoryTexts: () => ['I live in Beijing', 'I prefer Python'],
    };

    const count = migrateSqliteToMemoryMd(filePath, source);
    expect(count).toBe(1);
    expect(done).toBe(true);

    const entries = parseMemoryMd(fs.readFileSync(filePath, 'utf-8'));
    expect(entries.length).toBe(2);
  } finally {
    cleanupDir(dir);
  }
});

test('migrateSqliteToMemoryMd: empty source marks done without writing file', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    let done = false;
    const source = {
      isMigrationDone: () => false,
      markMigrationDone: () => { done = true; },
      getActiveMemoryTexts: () => [],
    };

    const count = migrateSqliteToMemoryMd(filePath, source);
    expect(count).toBe(0);
    expect(done).toBe(true);
  } finally {
    cleanupDir(dir);
  }
});

test('migrateSqliteToMemoryMd: skips texts that already exist as lines inside a block', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    fs.writeFileSync(filePath, '# User Memories\n\n- parent fact:\n  - child detail A\n', 'utf-8');

    const source = {
      isMigrationDone: () => false,
      markMigrationDone: () => {},
      getActiveMemoryTexts: () => ['child detail A', 'brand new fact'],
    };

    const count = migrateSqliteToMemoryMd(filePath, source);
    expect(count).toBe(1);

    const content = fs.readFileSync(filePath, 'utf-8');
    expect(content).toMatch(/brand new fact/);
    expect(content.match(/child detail A/g)?.length).toBe(1);
  } finally {
    cleanupDir(dir);
  }
});

// ==================== block-level parsing ====================

const NESTED_MD = [
  '# User Memories',
  '',
  'Intro prose kept as an entry.',
  '',
  '## Projects',
  '',
  '- release flow:',
  '  - bump the version first',
  '  - run dist to verify the installer',
  '',
  '- commit style uses conventional commits',
  '',
  '```',
  '- not an entry, inside a fence',
  '```',
  '',
].join('\n');

test('parseMemoryMd: nested bullets form a single block entry', () => {
  const entries = parseMemoryMd(NESTED_MD);
  expect(entries.length).toBe(3);
  expect(entries[1].text).toBe(
    'release flow:\n  - bump the version first\n  - run dist to verify the installer',
  );
  expect(entries[1].section).toBe('Projects');
  expect(entries[2].section).toBe('Projects');
  expect(entries.every((e) => !e.text.includes('fence'))).toBeTruthy();
});

test('parseMemoryMd: lazy continuation lines stay in the block', () => {
  const md = '- first line\nsecond line without indent\n\n- separate entry\n';
  const entries = parseMemoryMd(md);
  expect(entries.length).toBe(2);
  expect(entries[0].text).toBe('first line\nsecond line without indent');
});

test('parseMemoryMd: top-level HTML comments are metadata, not entries', () => {
  const md = [
    '## Promoted From Short-Term Memory (2026-06-28)',
    '',
    '<!-- openclaw-memory-promotion:memory:memory/2026-06-23.md:74:74 -->',
    '- promoted fact; confidence: 0.79',
    '',
    '<!-- multi-line comment',
    'still inside the comment -->',
    '- another fact',
    '',
  ].join('\n');
  const entries = parseMemoryMd(md);
  expect(entries.length).toBe(2);
  expect(entries[0].text).toBe('promoted fact; confidence: 0.79');
  expect(entries[0].section).toBe('Promoted From Short-Term Memory (2026-06-28)');
  expect(entries[1].text).toBe('another fact');
});

test('updateMemoryEntry: HTML comment markers survive edits verbatim', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    const md = '<!-- marker -->\n- promoted fact\n';
    fs.writeFileSync(filePath, md, 'utf-8');

    const entries = parseMemoryMd(md);
    updateMemoryEntry(filePath, entries[0].id, 'edited fact');

    const content = fs.readFileSync(filePath, 'utf-8');
    expect(content).toBe('<!-- marker -->\n- edited fact\n');
  } finally {
    cleanupDir(dir);
  }
});

test('parseMemoryMd: level-1 heading resets the section', () => {
  const md = '- a\n\n## Sec\n\n- b\n\n# Top\n\n- c\n';
  const entries = parseMemoryMd(md);
  expect(entries[0].section).toBeUndefined();
  expect(entries[1].section).toBe('Sec');
  expect(entries[2].section).toBeUndefined();
});

// ==================== surgical writes ====================

test('updateMemoryEntry: replaces the block in place and keeps other lines verbatim', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    fs.writeFileSync(filePath, NESTED_MD, 'utf-8');

    const entries = parseMemoryMd(NESTED_MD);
    const updated = updateMemoryEntry(filePath, entries[2].id, 'commit style: cc only');
    expect(updated?.section).toBe('Projects');

    const content = fs.readFileSync(filePath, 'utf-8');
    const expected = NESTED_MD.replace(
      '- commit style uses conventional commits',
      '- commit style: cc only',
    );
    expect(content).toBe(expected);
  } finally {
    cleanupDir(dir);
  }
});

test('updateMemoryEntry: no-op when text is unchanged (no write, no backup)', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    const entry = addMemoryEntry(filePath, 'stable fact');
    const before = fs.readFileSync(filePath, 'utf-8');

    const result = updateMemoryEntry(filePath, entry.id, 'stable fact');
    expect(result?.id).toBe(entry.id);
    expect(fs.readFileSync(filePath, 'utf-8')).toBe(before);
    expect(fs.existsSync(`${filePath}.bak`)).toBe(false);
  } finally {
    cleanupDir(dir);
  }
});

test('deleteMemoryEntry: removes the whole block and collapses the separator', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    fs.writeFileSync(filePath, NESTED_MD, 'utf-8');

    const entries = parseMemoryMd(NESTED_MD);
    expect(deleteMemoryEntry(filePath, entries[1].id)).toBe(true);

    const content = fs.readFileSync(filePath, 'utf-8');
    expect(content).not.toMatch(/bump the version/);
    expect(content).not.toMatch(/\n\n\n/);
    expect(content).toMatch(/- not an entry, inside a fence/);
    expect(content).toMatch(/Intro prose kept as an entry\./);
  } finally {
    cleanupDir(dir);
  }
});

test('addMemoryEntry: appends after existing content and inherits the trailing section', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    fs.writeFileSync(filePath, NESTED_MD, 'utf-8');

    const entry = addMemoryEntry(filePath, 'a fresh fact');
    expect(entry.section).toBe('Projects');

    const content = fs.readFileSync(filePath, 'utf-8');
    expect(content.startsWith(NESTED_MD.replace(/\s+$/, ''))).toBe(true);
    expect(content).toMatch(/\n\n- a fresh fact\n$/);
  } finally {
    cleanupDir(dir);
  }
});

test('addMemoryEntry: multi-line input becomes one bullet block', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    const entry = addMemoryEntry(filePath, 'release flow:\n- bump version\n\n- run dist\n');
    expect(entry.text).toBe('release flow:\n  - bump version\n  - run dist');

    const reread = parseMemoryMd(fs.readFileSync(filePath, 'utf-8'));
    expect(reread.length).toBe(1);
    expect(reread[0].id).toBe(entry.id);
    expect(reread[0].text).toBe(entry.text);
  } finally {
    cleanupDir(dir);
  }
});

test('mutations rotate MEMORY.md.bak: .bak = previous version, .bak.1 = the one before', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    addMemoryEntry(filePath, 'entry A');
    // 首次写入前内容为空：不备份。
    expect(fs.existsSync(`${filePath}.bak`)).toBe(false);

    const afterA = fs.readFileSync(filePath, 'utf-8');
    addMemoryEntry(filePath, 'entry B');
    // 第二次写入：.bak = 写入前内容（第一次写入后的内容）。
    expect(fs.readFileSync(`${filePath}.bak`, 'utf-8')).toBe(afterA);
    expect(fs.existsSync(`${filePath}.bak.1`)).toBe(false);

    const afterB = fs.readFileSync(filePath, 'utf-8');
    addMemoryEntry(filePath, 'entry C');
    // 第三次写入：.bak = 第三次写入前内容（第二次写入后的内容），
    // .bak.1 = 上一代 .bak 的内容（第一次写入后的内容）。
    expect(fs.readFileSync(`${filePath}.bak`, 'utf-8')).toBe(afterB);
    expect(fs.readFileSync(`${filePath}.bak.1`, 'utf-8')).toBe(afterA);
    // 只保留 2 个世代，不存在更老的 .bak.2。
    expect(fs.existsSync(`${filePath}.bak.2`)).toBe(false);

    const afterC = fs.readFileSync(filePath, 'utf-8');
    addMemoryEntry(filePath, 'entry D');
    // 第四次写入：最早的一代（afterA）被丢弃。
    expect(fs.readFileSync(`${filePath}.bak`, 'utf-8')).toBe(afterC);
    expect(fs.readFileSync(`${filePath}.bak.1`, 'utf-8')).toBe(afterB);
    expect(fs.existsSync(`${filePath}.bak.2`)).toBe(false);
  } finally {
    cleanupDir(dir);
  }
});

// ==================== raw file access ====================

test('writeMemoryFileRaw/readMemoryFileRaw: round-trips and stays parseable', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    writeMemoryFileRaw(filePath, '# User Memories\n\n- raw entry');
    expect(readMemoryFileRaw(filePath)).toBe('# User Memories\n\n- raw entry\n');

    const entries = parseMemoryMd(readMemoryFileRaw(filePath));
    expect(entries.length).toBe(1);
    expect(entries[0].text).toBe('raw entry');
  } finally {
    cleanupDir(dir);
  }
});

test('searchMemoryEntries: matches section names too', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    writeMemoryFileRaw(filePath, '## Projects\n\n- ship the release\n\n## Habits\n\n- morning runs\n');

    const results = searchMemoryEntries(filePath, 'projects');
    expect(results.length).toBe(1);
    expect(results[0].text).toBe('ship the release');
  } finally {
    cleanupDir(dir);
  }
});

// ==================== ensureDefaultIdentity ====================

function identityFilePath(dir: string) {
  return path.join(dir, 'IDENTITY.md');
}

const ENGINE_SCAFFOLD_IDENTITY = [
  '# IDENTITY.md - Who Am I?',
  '',
  '_Fill this in during your first conversation. Make it yours._',
  '',
  '- **Name:**',
  '  _(pick something you like)_',
  '- **Vibe:**',
  '  _(how do you come across? sharp? warm? chaotic? calm?)_',
  '',
  '---',
  '',
  "This isn't just metadata. It's the start of figuring out who you are.",
].join('\n');

const ENGINE_BOOTSTRAP = [
  '# BOOTSTRAP.md - Hello, World',
  '',
  '_You just woke up. Time to figure out who you are._',
  '',
  '> "Hey. I just came online. Who am I? Who are you?"',
].join('\n');

test('ensureDefaultIdentity: leaves real user content untouched', () => {
  const dir = makeTmpDir();
  try {
    const filePath = identityFilePath(dir);
    fs.writeFileSync(filePath, '我的名字是小A，负责数据分析。', 'utf8');

    ensureDefaultIdentity(dir);

    expect(fs.readFileSync(filePath, 'utf8')).toBe('我的名字是小A，负责数据分析。');
  } finally {
    cleanupDir(dir);
  }
});

test('ensureDefaultIdentity: overwrites the engine English scaffold with the Chinese default', () => {
  const dir = makeTmpDir();
  try {
    const filePath = identityFilePath(dir);
    const bootstrapPath = path.join(dir, 'BOOTSTRAP.md');
    fs.writeFileSync(filePath, ENGINE_SCAFFOLD_IDENTITY, 'utf8');
    fs.writeFileSync(bootstrapPath, ENGINE_BOOTSTRAP, 'utf8');

    ensureDefaultIdentity(dir);

    const written = fs.readFileSync(filePath, 'utf8');
    expect(written).toContain('## Role');
    expect(written).toContain('全场景通用智能协作助手');
    expect(written).not.toContain('_Fill this in during your first conversation_');
    // The lingering bootstrap script is removed so the English first-run
    // ritual can never fire again.
    expect(fs.existsSync(bootstrapPath)).toBe(false);
  } finally {
    cleanupDir(dir);
  }
});

test('ensureDefaultIdentity: writes the Chinese default into a missing file and cleans bootstrap', () => {
  const dir = makeTmpDir();
  try {
    const filePath = identityFilePath(dir);
    const bootstrapPath = path.join(dir, 'BOOTSTRAP.md');
    fs.writeFileSync(bootstrapPath, ENGINE_BOOTSTRAP, 'utf8');

    ensureDefaultIdentity(dir);

    const written = fs.readFileSync(filePath, 'utf8');
    expect(written).toContain('## Role');
    expect(written).toContain('全场景通用智能协作助手');
    expect(fs.existsSync(bootstrapPath)).toBe(false);
  } finally {
    cleanupDir(dir);
  }
});

test('ensureDefaultIdentity: empty identity file is treated as uninitialized', () => {
  const dir = makeTmpDir();
  try {
    const filePath = identityFilePath(dir);
    fs.writeFileSync(filePath, '', 'utf8');

    ensureDefaultIdentity(dir);

    const written = fs.readFileSync(filePath, 'utf8');
    expect(written).toContain('## Role');
    expect(written).toContain('全场景通用智能协作助手');
  } finally {
    cleanupDir(dir);
  }
});

test('ensureDefaultIdentity: migrates the legacy generated identity without touching user content', () => {
  const dir = makeTmpDir();
  try {
    const filePath = identityFilePath(dir);
    fs.writeFileSync(
      filePath,
      '你的名字是 NextWork，一个由卓世科技开发的全场景个人助理 Agent。你 7×24 小时在线，能够自主处理日常生产力任务，包括数据分析、PPT 制作、视频生成、文档撰写、信息搜索、邮件工作流、定时任务等。你和用户共享同一个工作空间，协同完成用户的目标。',
      'utf8',
    );

    ensureDefaultIdentity(dir);

    const written = fs.readFileSync(filePath, 'utf8');
    expect(written).toContain('## Primary Goal');
    expect(written).not.toContain('卓世科技');
    expect(written).not.toContain('7×24');
  } finally {
    cleanupDir(dir);
  }
});

function readBundledWorkspaceTemplate(filename: 'SOUL.md' | 'USER.md'): string {
  const content = fs.readFileSync(
    path.join(process.cwd(), 'vendor', 'openclaw-runtime', 'current', 'docs', 'reference', 'templates', filename),
    'utf8',
  );
  const endIndex = content.indexOf('\n---', 3);
  return (endIndex < 0 ? content : content.slice(endIndex + 4)).trim();
}

test('ensureDefaultIdentity: minimizes only pristine OpenClaw SOUL and USER templates', () => {
  const dir = makeTmpDir();
  try {
    const soulPath = path.join(dir, 'SOUL.md');
    const userPath = path.join(dir, 'USER.md');
    fs.writeFileSync(soulPath, readBundledWorkspaceTemplate('SOUL.md'), 'utf8');
    fs.writeFileSync(userPath, readBundledWorkspaceTemplate('USER.md'), 'utf8');

    ensureDefaultIdentity(dir);

    expect(fs.readFileSync(soulPath, 'utf8')).toBe('本文件描述角色与风格；留空表示使用产品默认风格。\n');
    expect(fs.readFileSync(userPath, 'utf8')).toBe('本文件记录稳定的用户偏好与背景；由助手在对话中逐步补充。\n');
  } finally {
    cleanupDir(dir);
  }
});

test('ensureDefaultIdentity: recognizes pristine OpenClaw templates with CRLF line endings', () => {
  const dir = makeTmpDir();
  try {
    const soulPath = path.join(dir, 'SOUL.md');
    fs.writeFileSync(soulPath, readBundledWorkspaceTemplate('SOUL.md').replace(/\n/g, '\r\n'), 'utf8');

    ensureDefaultIdentity(dir);

    expect(fs.readFileSync(soulPath, 'utf8')).toBe('本文件描述角色与风格；留空表示使用产品默认风格。\n');
  } finally {
    cleanupDir(dir);
  }
});

test('ensureDefaultIdentity: preserves customized SOUL and USER files byte-for-byte', () => {
  const dir = makeTmpDir();
  try {
    const soulPath = path.join(dir, 'SOUL.md');
    const userPath = path.join(dir, 'USER.md');
    const soul = `${readBundledWorkspaceTemplate('SOUL.md')}\n\n用户追加：语气简洁。\n`;
    const user = `${readBundledWorkspaceTemplate('USER.md')}\n\n用户追加：偏好中文。\n`;
    fs.writeFileSync(soulPath, soul, 'utf8');
    fs.writeFileSync(userPath, user, 'utf8');

    ensureDefaultIdentity(dir);

    expect(fs.readFileSync(soulPath, 'utf8')).toBe(soul);
    expect(fs.readFileSync(userPath, 'utf8')).toBe(user);
  } finally {
    cleanupDir(dir);
  }
});

// ==================== 二·补 B · A 阶段：元数据分离 ====================

/** 引擎 dreaming 写入的真实元数据模板（short-term-promotion-apply.ts:84/90）。 */
const RECALL_META =
  '[score=0.800 signals=3 recalls=4 avg=0.750 source=MEMORY.md:5-5]';
const CARRIER_META = '<!-- trigger: 项目进展 --> <!-- importance: 7 -->';

test('splitEntryAnnotations: 只剥行尾召回元数据与 carrier，正文逐字保留', () => {
  const { visible, annotations } = splitEntryAnnotations(
    `项目 A：负责人张三。 ${RECALL_META} ${CARRIER_META}`,
  );
  expect(visible).toBe('项目 A：负责人张三。');
  expect(annotations?.recall).toBe(RECALL_META);
  expect(annotations?.carriers).toBe(`${CARRIER_META.split(' --> ')[0]} --> ${CARRIER_META.split(' --> ')[1]}`);
  // raw 保留含前导空白的后缀，可见正文 + raw 必须与输入逐字节相同。
  expect(`${visible}${annotations?.raw}`).toBe(
    `项目 A：负责人张三。 ${RECALL_META} ${CARRIER_META}`,
  );
});

test('splitEntryAnnotations: 无元数据的正文原样返回，不生成 annotations', () => {
  const plain = '项目 A：负责人张三。';
  const result = splitEntryAnnotations(plain);
  expect(result.visible).toBe(plain);
  expect(result.annotations).toBeUndefined();
});

test('splitEntryAnnotations: 中间的 carrier 不剥——只有行尾才是机器注解', () => {
  // 正文里恰好出现的注释不能被当成元数据吞掉；引擎的 strip 是全局剥，
  // 主进程刻意只剥行尾，避免改写用户正文。
  const text = '这条记忆提到了 <!-- trigger: 示例 --> 这个写法';
  const { visible, annotations } = splitEntryAnnotations(text);
  expect(visible).toBe(text);
  expect(annotations).toBeUndefined();
});

test('splitEntryAnnotations: 多行块只从最后一行剥', () => {
  const { visible, annotations } = splitEntryAnnotations(
    `发布流程：\n  - 先升版本号\n  - 再跑安装包验证 ${RECALL_META}`,
  );
  expect(visible).toBe('发布流程：\n  - 先升版本号\n  - 再跑安装包验证');
  expect(annotations?.recall).toBe(RECALL_META);
});

test('splitEntryAnnotations: 整行都是元数据时不剥（剥完是空串）', () => {
  const text = `${RECALL_META} ${CARRIER_META}`;
  const result = splitEntryAnnotations(text);
  // 保留原文：至少能在 UI 里看到并手动删除，而不是让 serializeEntryLines
  // 抛「Memory text is required」。
  expect(result.visible).toBe(text);
  expect(result.annotations).toBeUndefined();
});

test('splitEntryAnnotations: Source 溯源引用也归入注解', () => {
  const { visible, annotations } = splitEntryAnnotations(
    'promoted fact Source: memory/2026-06-23.md#L74-L74 <!-- trigger: 发布 --> <!-- importance: 8 -->',
  );
  expect(visible).toBe('promoted fact');
  expect(annotations?.source).toBe('Source: memory/2026-06-23.md#L74-L74');
  expect(annotations?.carriers).toContain('trigger');
  expect(`${visible}${annotations?.raw}`).toBe(
    'promoted fact Source: memory/2026-06-23.md#L74-L74 <!-- trigger: 发布 --> <!-- importance: 8 -->',
  );
});

test('parseMemoryMd: 元数据不进 entry.text，但进 annotations', () => {
  const md = `## 项目\n\n- 项目 A：负责人张三。 ${RECALL_META} ${CARRIER_META}\n`;
  const [entry] = parseMemoryMd(md);
  expect(entry.text).toBe('项目 A：负责人张三。');
  expect(entry.section).toBe('项目');
  expect(entry.annotations?.recall).toBe(RECALL_META);
  expect(entry.annotations?.raw).toContain(RECALL_META);
});

test('parseMemoryMd: 同一事实只有 recalls 变化 → id 相同', () => {
  // §2.8.1：id 曾随 recall 计数漂移，导致 updateMemoryEntry 定位不到。
  const make = (recalls: number) =>
    `- 项目 A：负责人张三。 [score=0.800 signals=3 recalls=${recalls} avg=0.750 source=MEMORY.md:5-5] ${CARRIER_META}\n`;
  const [four] = parseMemoryMd(make(4));
  const [nine] = parseMemoryMd(make(9));
  expect(four.id).toBe(nine.id);
  expect(four.text).toBe(nine.text);
  // 但元数据本身没有丢。
  expect(four.annotations?.recall).toContain('recalls=4');
  expect(nine.annotations?.recall).toContain('recalls=9');
});

test('parse → serialize 往返：含元数据的文件逐字节还原', () => {
  const md = [
    '# Long-Term Memory',
    '',
    '## 项目',
    '',
    `- 项目 A：负责人张三。 ${RECALL_META} ${CARRIER_META}`,
    '',
    `- 部署脚本放在 scripts 目录下。 [score=0.950 signals=2 recalls=7 avg=0.900 source=MEMORY.md:9-9] <!-- trigger: 部署 --> <!-- importance: 9 -->`,
    '',
  ].join('\n');

  const entries = parseMemoryMd(md);
  expect(entries.length).toBe(2);

  // 单看条目：可见正文 + raw 注解 = 磁盘上那一行（去掉列表标记后）。
  expect(formatMemoryEntryText(entries[0])).toBe(`项目 A：负责人张三。 ${RECALL_META} ${CARRIER_META}`);

  // 整文件序列化（serializeMemoryMd 会重写 header 与空行，故只比对条目行）。
  const reserialized = serializeMemoryMd(entries);
  const reparsed = parseMemoryMd(reserialized);
  expect(reparsed.map((e) => `- ${formatMemoryEntryText(e)}`)).toEqual([
    `- 项目 A：负责人张三。 ${RECALL_META} ${CARRIER_META}`,
    '- 部署脚本放在 scripts 目录下。 [score=0.950 signals=2 recalls=7 avg=0.900 source=MEMORY.md:9-9] <!-- trigger: 部署 --> <!-- importance: 9 -->',
  ]);
  // 二次解析的 id 与首次相同（id 只由可见正文决定）。
  expect(reparsed.map((e) => e.id)).toEqual(entries.map((e) => e.id));
});

test('§2.8.2 验收：6 条不同事实带相同元数据模板 → 6 条全落盘', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    const facts = [
      '用户偏好使用深色模式进行代码调试。',
      '用户偏好使用浅色模式进行代码调试。',
      '这是个阻塞上线的问题需要处理。',
      '这不是个阻塞上线的问题需要处理。',
      '第 0 条记忆：部署脚本放在 scripts 目录下。',
      '第 7 条记忆：部署脚本放在 scripts 目录下。',
    ];
    const outcomes = facts.map((fact) => {
      const result = addMemoryEntry(filePath, `${fact} ${RECALL_META} ${CARRIER_META}`);
      return { fact, duplicate: result.duplicate === true, score: result.matchScore };
    });

    expect(outcomes.filter((o) => o.duplicate)).toEqual([]);
    expect(parseMemoryMd(fs.readFileSync(filePath, 'utf-8')).length).toBe(6);
  } finally {
    cleanupDir(dir);
  }
});

test('updateMemoryEntry: 编辑可见正文后元数据原样保留', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    const original = `- 项目 A：负责人张三。 ${RECALL_META} ${CARRIER_META}\n`;
    fs.writeFileSync(filePath, original, 'utf-8');
    const [entry] = parseMemoryMd(original);

    // 模拟编辑框：只传可见正文（不含元数据）。
    const updated = updateMemoryEntry(filePath, entry.id, '项目 A：负责人张三，负责后端接口联调。');
    expect(updated?.text).toBe('项目 A：负责人张三，负责后端接口联调。');

    const written = fs.readFileSync(filePath, 'utf-8');
    // 正文变了，元数据必须还在——否则 Source 断链、trigger 召回失效、
    // importance 排序归零（§2.8.3）。
    expect(written).toContain(`项目 A：负责人张三，负责后端接口联调。 ${RECALL_META} ${CARRIER_META}`);
  } finally {
    cleanupDir(dir);
  }
});

test('updateMemoryEntry: 未改动正文时 id 与注解都保持稳定', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    const original = `- 项目 A：负责人张三。 ${RECALL_META} ${CARRIER_META}\n`;
    fs.writeFileSync(filePath, original, 'utf-8');
    const [entry] = parseMemoryMd(original);

    const result = updateMemoryEntry(filePath, entry.id, '项目 A：负责人张三。');
    // 命中「文本未变」的短路：返回的 id 必须与入参一致，否则渲染层的
    // coworkMemoryEditingId 会立刻失效（§2.8.1 的后果链）。
    expect(result?.id).toBe(entry.id);
    expect(result?.annotations?.raw).toBe(entry.annotations?.raw);
    expect(fs.readFileSync(filePath, 'utf-8')).toBe(original);
  } finally {
    cleanupDir(dir);
  }
});

test('deleteMemoryEntry: 删除含元数据的条目后其余条目元数据不受影响', () => {
  const dir = makeTmpDir();
  try {
    const filePath = memFilePath(dir);
    const keep = `- 保留的条目。 ${RECALL_META} ${CARRIER_META}`;
    const remove = `- 要删掉的条目。 [score=0.900 signals=1 recalls=2 avg=0.800 source=MEMORY.md:9-9] <!-- trigger: 其他 --> <!-- importance: 5 -->`;
    fs.writeFileSync(filePath, `${keep}\n\n${remove}\n`, 'utf-8');

    const [keepEntry, removeEntry] = parseMemoryMd(fs.readFileSync(filePath, 'utf-8'));
    expect(deleteMemoryEntry(filePath, removeEntry.id)).toBe(true);

    const written = fs.readFileSync(filePath, 'utf-8');
    expect(written).toContain(keep);
    expect(written).not.toContain('要删掉的条目');
    expect(parseMemoryMd(written).map((e) => e.id)).toEqual([keepEntry.id]);
  } finally {
    cleanupDir(dir);
  }
});
