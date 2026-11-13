import { describe, expect, it } from 'vitest';

import {
  CAPABILITY_KEYWORDS,
  CAPABILITY_MATCH_THRESHOLD,
  type EffectiveToolEntry,
  type EffectiveToolInventory,
  resolveCapabilityTool,
  scoreCapabilityMatch,
  tokenizeToolText,
} from './capabilityToolMatcher';

const entry = (overrides: Partial<EffectiveToolEntry> & { id: string }): EffectiveToolEntry => ({
  label: overrides.id,
  description: '',
  source: 'core',
  ...overrides,
});

const inventory = (tools: EffectiveToolEntry[]): EffectiveToolInventory => ({
  groups: [{ id: 'core', tools }],
});

// ─────────────────────────────────────────────────────────────────────────
// 分词
// ─────────────────────────────────────────────────────────────────────────

describe('tokenizeToolText', () => {
  it('下划线切分（snake_case 工具名）', () => {
    // 下划线是分隔符，不保留整词——`write_file` 没有 `write_file` 这个 token。
    expect(tokenizeToolText('write_file')).toEqual(['write', 'file']);
  });

  it('camelCase 切分并保留整词', () => {
    // camelCase 没有分隔符，整词有意义（真实工具名可能就是 webSearch）。
    expect(tokenizeToolText('webSearch')).toEqual(['web', 'search', 'websearch']);
  });

  it('PascalCase 切分并保留整词', () => {
    expect(tokenizeToolText('ReadFile')).toEqual(['read', 'file', 'readfile']);
  });

  it('空白与标点切分（不重复输出）', () => {
    expect(tokenizeToolText('Read a file.')).toEqual(['read', 'a', 'file']);
  });

  it('全小写单词保持原样', () => {
    expect(tokenizeToolText('exec')).toEqual(['exec']);
  });

  it('空串 / 非字母 → 空数组', () => {
    expect(tokenizeToolText('')).toEqual([]);
    expect(tokenizeToolText('---')).toEqual([]);
    expect(tokenizeToolText('   ')).toEqual([]);
  });

  it('数字保留（工具名可能带版本/编号）', () => {
    expect(tokenizeToolText('v2_search')).toEqual(['v2', 'search']);
  });

  it('中文描述不被丢弃（Unicode 字母保留）', () => {
    expect(tokenizeToolText('读取文件')).toEqual(['读取文件']);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// 打分
// ─────────────────────────────────────────────────────────────────────────

describe('scoreCapabilityMatch · 字段权重', () => {
  it('id 整名命中最强 → 6 分', () => {
    // `read` 整个名字就是「读」，这是最强信号（idExact 档）。
    expect(scoreCapabilityMatch(entry({ id: 'read' }), ['read'])).toBe(6);
  });

  it('id 包含命中（非整名）→ 3 分', () => {
    // `agents_list` 只是后缀碰巧是 `list`，语义强度远低于整名命中。
    expect(scoreCapabilityMatch(entry({ id: 'agents_list' }), ['list'])).toBe(3);
  });

  it('label 命中得 2 分（id 不命中时）', () => {
    expect(scoreCapabilityMatch(entry({ id: 'fs_open', label: 'Read' }), ['read'])).toBe(2);
  });

  it('description 命中得 1 分', () => {
    expect(
      scoreCapabilityMatch(entry({ id: 'x', label: 'y', description: 'Read file contents' }), [
        'read',
      ]),
    ).toBe(1);
  });

  it('tags 与 description 同权重（1 分）', () => {
    expect(scoreCapabilityMatch(entry({ id: 'x', label: 'y', tags: ['read'] }), ['read'])).toBe(1);
  });

  it('同词只取最高字段权重，不累加', () => {
    // id / label / description 都含 read，只算 id 整名的 6 分。
    expect(
      scoreCapabilityMatch(
        entry({ id: 'read', label: 'read', description: 'read a file' }),
        ['read'],
      ),
    ).toBe(6);
  });

  it('多个关键词累加', () => {
    expect(scoreCapabilityMatch(entry({ id: 'read_file' }), ['read', 'file'])).toBe(6);
  });

  it('整名 + 包含混合：整名 6 分 + 包含 3 分', () => {
    // `read_file` 里 `read` 是词元（3 分），`file` 也是词元（3 分），
    // 但整名是 `read_file`（不等于任一关键词），所以没有 idExact。
    expect(scoreCapabilityMatch(entry({ id: 'read_file' }), ['read', 'file'])).toBe(6);
  });

  it('完全无关 → 0 分', () => {
    expect(scoreCapabilityMatch(entry({ id: 'browser_click' }), ['read', 'file'])).toBe(0);
  });

  it('空关键词组 → 0 分', () => {
    expect(scoreCapabilityMatch(entry({ id: 'read' }), [])).toBe(0);
  });

  it('描述为空不炸', () => {
    expect(
      scoreCapabilityMatch({ id: 'read', label: 'Read', description: '', source: 'core' }, ['read']),
    ).toBe(6);
  });

  it('大小写不敏感（整名命中）', () => {
    expect(scoreCapabilityMatch(entry({ id: 'READ' }), ['read'])).toBe(6);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// 主入口
// ─────────────────────────────────────────────────────────────────────────

describe('resolveCapabilityTool · 基本解析', () => {
  it('按能力挑出最匹配的工具', () => {
    const result = resolveCapabilityTool(
      inventory([entry({ id: 'read' }), entry({ id: 'write' })]),
      'write_file',
    );
    expect(result.toolName).toBe('write');
    expect(result.score).toBe(6); // 整名命中 write
    expect(result.rejectedBelowThreshold).toBe(false);
  });

  it('同分时保持清单原序（稳定）', () => {
    const result = resolveCapabilityTool(
      inventory([entry({ id: 'file_read' }), entry({ id: 'file_write' })]),
      'read_file',
    );
    // file_read 得 read(3) + file(3) = 6；file_write 得 file(3) = 3。
    expect(result.toolName).toBe('file_read');
  });

  it('能力为 none → null（不解析）', () => {
    const result = resolveCapabilityTool(inventory([entry({ id: 'read' })]), 'none');
    expect(result).toEqual({ toolName: null, score: 0, rejectedBelowThreshold: false });
  });

  it('能力为 null/undefined → null', () => {
    const inv = inventory([entry({ id: 'read' })]);
    expect(resolveCapabilityTool(inv, null).toolName).toBeNull();
    expect(resolveCapabilityTool(inv, undefined).toolName).toBeNull();
  });

  it('清单为空 → null', () => {
    expect(resolveCapabilityTool(inventory([]), 'read_file').toolName).toBeNull();
    expect(resolveCapabilityTool(null, 'read_file').toolName).toBeNull();
    expect(resolveCapabilityTool(undefined, 'read_file').toolName).toBeNull();
  });

  it('清单形态异常（groups 非数组）→ null，不抛', () => {
    expect(
      resolveCapabilityTool({ groups: 'oops' } as unknown as EffectiveToolInventory, 'read_file')
        .toolName,
    ).toBeNull();
  });

  it('单个 group 的 tools 非数组 → 跳过该组，不抛', () => {
    const inv = {
      groups: [{ id: 'core', tools: 'bad' }, { id: 'plugin', tools: [entry({ id: 'read' })] }],
    } as unknown as EffectiveToolInventory;
    expect(resolveCapabilityTool(inv, 'read_file').toolName).toBe('read');
  });
});

describe('resolveCapabilityTool · 过滤规则', () => {
  it('剔除 source=channel 的工具', () => {
    const result = resolveCapabilityTool(
      inventory([
        entry({ id: 'channel_read', source: 'channel' }),
        entry({ id: 'read', source: 'core' }),
      ]),
      'read_file',
    );
    expect(result.toolName).toBe('read');
  });

  it('channel 工具是唯一候选时返回 null', () => {
    const result = resolveCapabilityTool(
      inventory([entry({ id: 'channel_read', source: 'channel' })]),
      'read_file',
    );
    expect(result.toolName).toBeNull();
  });

  it('剔除 deniedBySession 的工具', () => {
    const result = resolveCapabilityTool(
      inventory([
        entry({ id: 'read', deniedBySession: true }),
        entry({ id: 'file_read' }),
      ]),
      'read_file',
    );
    expect(result.toolName).toBe('file_read');
  });

  it('deniedBySession 只有 true 才算拒绝（false/undefined 保留）', () => {
    const result = resolveCapabilityTool(
      inventory([entry({ id: 'read', deniedBySession: undefined })]),
      'read_file',
    );
    expect(result.toolName).toBe('read');
  });

  it('剔除失败的那个工具本身（excludedToolName）', () => {
    // 失败的是 write，不能推荐它自己。
    const result = resolveCapabilityTool(
      inventory([entry({ id: 'write' }), entry({ id: 'write_file' })]),
      'write_file',
      { excludedToolName: 'write' },
    );
    expect(result.toolName).toBe('write_file');
  });

  it('excludedToolName 大小写不敏感', () => {
    const result = resolveCapabilityTool(
      inventory([entry({ id: 'write' }), entry({ id: 'write_file' })]),
      'write_file',
      { excludedToolName: 'WRITE' },
    );
    expect(result.toolName).toBe('write_file');
  });

  it('全部候选都被排除 → null', () => {
    const result = resolveCapabilityTool(inventory([entry({ id: 'write' })]), 'write_file', {
      excludedToolName: 'write',
    });
    expect(result.toolName).toBeNull();
  });

  it('id 空白的条目被跳过', () => {
    const result = resolveCapabilityTool(
      inventory([entry({ id: '   ' }), entry({ id: 'read' })]),
      'read_file',
    );
    expect(result.toolName).toBe('read');
  });

  it('null 条目被跳过（清单可能有空洞）', () => {
    const inv = {
      groups: [{ id: 'core', tools: [null, entry({ id: 'read' })] }],
    } as unknown as EffectiveToolInventory;
    expect(resolveCapabilityTool(inv, 'read_file').toolName).toBe('read');
  });
});

describe('resolveCapabilityTool · 阈值（R9：匹配不到优于错配）', () => {
  it('只有描述命中（1 分）→ 低于阈值，返回 null', () => {
    const result = resolveCapabilityTool(
      inventory([entry({ id: 'unrelated', label: 'Unrelated', description: 'read stuff' })]),
      'read_file',
    );
    expect(result.toolName).toBeNull();
    expect(result.rejectedBelowThreshold).toBe(true);
    expect(result.score).toBe(1);
  });

  it('label 命中（2 分）仍低于阈值', () => {
    const result = resolveCapabilityTool(
      inventory([entry({ id: 'unrelated', label: 'Read', description: '' })]),
      'read_file',
    );
    expect(result.toolName).toBeNull();
    expect(result.rejectedBelowThreshold).toBe(true);
    expect(result.score).toBe(2);
  });

  it('id 包含命中（3 分）低于阈值 → 拒绝', () => {
    // 2026-11-13 灰度回归：通用后缀只拿 3 分，必须落选。
    // `sessions_search` 含 `search` → 3 分；`search_web` 阈值 4 → 拒绝。
    const result = resolveCapabilityTool(
      inventory([entry({ id: 'sessions_search' })]),
      'search_web',
    );
    expect(result.toolName).toBeNull();
    expect(result.rejectedBelowThreshold).toBe(true);
    expect(result.score).toBe(3);
  });

  it('id 整名命中（6 分）→ 接受', () => {
    const result = resolveCapabilityTool(inventory([entry({ id: 'read' })]), 'read_file');
    expect(result.toolName).toBe('read');
    expect(result.score).toBe(6);
    expect(result.rejectedBelowThreshold).toBe(false);
  });

  it('两个不同词都在 id 里（3+3=6 分）→ 接受', () => {
    const result = resolveCapabilityTool(
      inventory([entry({ id: 'web_fetch' })]),
      'search_web',
    );
    // web(3) + fetch(3) = 6
    expect(result.toolName).toBe('web_fetch');
    expect(result.score).toBe(6);
  });

  it('单个 id 包含 + 单个 description 命中（3+1=4 分）→ 恰好达到阈值', () => {
    // `sessions_search` 含 search(3)，description 含 web(1) → 4 分，恰好通过。
    const result = resolveCapabilityTool(
      inventory([entry({ id: 'sessions_search', description: 'search the web' })]),
      'search_web',
    );
    // search(3) + web(1) = 4
    expect(result.score).toBe(4);
    expect(result.rejectedBelowThreshold).toBe(false);
    expect(result.toolName).toBe('sessions_search');
  });

  it('回归：read_file 不再把 *_list 工具选为替代（2026-11-13 灰度缺陷）', () => {
    // 缺陷现场：`list` 在词表里时，`agents_list` 以 id 命中 3 分通过阈值，
    // 且因 `read` 被 excludedToolName 排除而胜出。修复后 `list` 已从词表删除，
    // `agents_list` 只剩 description 里的偶然词，远低于阈值。
    const result = resolveCapabilityTool(
      inventory([
        entry({ id: 'agents_list', description: 'List configured agents' }),
        entry({ id: 'sessions_list', description: 'List sessions' }),
        entry({ id: 'ls', description: 'List directory contents' }),
      ]),
      'read_file',
    );
    expect(result.toolName).toBe('ls');
  });

  it('阈值是常量 4（改动需同步更新本用例）', () => {
    expect(CAPABILITY_MATCH_THRESHOLD).toBe(4);
  });

  it('无候选时 rejectedBelowThreshold 为 false（与「低于阈值」区分）', () => {
    const result = resolveCapabilityTool(inventory([]), 'read_file');
    expect(result.rejectedBelowThreshold).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// 真实工具面（用引擎的实际工具名验证）
// ─────────────────────────────────────────────────────────────────────────

describe('resolveCapabilityTool · 真实工具面', () => {
  const realInventory = inventory([
    entry({ id: 'read', label: 'Read', description: 'Read file contents' }),
    entry({ id: 'write', label: 'Write', description: 'Write content to a file' }),
    entry({ id: 'edit', label: 'Edit', description: 'Edit a file by replacing text' }),
    entry({ id: 'exec', label: 'Exec', description: 'Execute a shell command' }),
    entry({ id: 'process', label: 'Process', description: 'Manage background processes' }),
    entry({ id: 'web_search', label: 'Web Search', description: 'Search the web' }),
    entry({ id: 'web_fetch', label: 'Web Fetch', description: 'Fetch a URL' }),
    entry({ id: 'tool_search', label: 'Tool Search', description: 'Search the tool catalog' }),
    entry({ id: 'tool_describe', label: 'Tool Describe', description: 'Load a tool schema' }),
  ]);

  it.each([
    ['read_file', 'read'],
    ['write_file', 'write'],
    ['run_command', 'exec'],
    ['search_tools', 'tool_search'],
  ] as const)('%s → %s', (capability, expected) => {
    expect(resolveCapabilityTool(realInventory, capability).toolName).toBe(expected);
  });

  it('search_web 命中 web 系列（search 与 fetch 都是合法结果）', () => {
    // `search_web` 的语义是「检索或抓取网络信息」，web_search 与 web_fetch
    // 都符合；具体选谁由关键词得分决定（web_fetch 的描述含 URL 多 1 分）。
    // 断言「落在 web 系列」而不是钉死某个名字，避免词表微调就红。
    expect(resolveCapabilityTool(realInventory, 'search_web').toolName).toMatch(
      /^web_(search|fetch)$/,
    );
  });

  it('每个能力的关键词组都非空', () => {
    for (const keywords of Object.values(CAPABILITY_KEYWORDS)) {
      expect(keywords.length).toBeGreaterThanOrEqual(2);
    }
  });

  it('关键词组不含具体工具名（防止退化成静态白名单）', () => {
    const allKeywords = Object.values(CAPABILITY_KEYWORDS).flat();
    // 这些是真实工具名；出现在关键词表里说明词表被写成了白名单。
    for (const toolName of ['tool_search', 'tool_describe', 'web_search', 'web_fetch']) {
      expect(allKeywords).not.toContain(toolName);
    }
  });
});
