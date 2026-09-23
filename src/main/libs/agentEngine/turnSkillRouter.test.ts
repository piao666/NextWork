import { describe, expect, test, vi } from 'vitest';

vi.mock('electron', () => ({
  net: { fetch: vi.fn() },
}));

import {
  routeTurnSkill,
  shortlistTurnSkills,
  type TurnSkillIndexEntry,
} from './turnSkillRouter';

const index: TurnSkillIndexEntry[] = [
  { id: 'article-writer', name: '公众号文章写作', description: '撰写和润色微信公众号文章' },
  { id: 'stock-analyzer', name: '股票分析', description: '分析股票行情和财务指标' },
  { id: 'meeting-notes', name: 'Meeting notes', description: 'Turn meeting transcripts into action items' },
  { id: 'poster-maker', name: '海报制作', description: '设计活动宣传海报' },
];

describe('routeTurnSkill', () => {
  const candidates = index.slice(0, 3);

  test('accepts one candidate id selected by the routing model', async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: '{"skillId":"article-writer"}' } }],
    }), { status: 200 }));

    await expect(routeTurnSkill({
      prompt: '写一篇公众号文章',
      candidates,
      port: 1234,
      model: 'router-model',
      fetchFn: fetchFn as typeof fetch,
    })).resolves.toBe('article-writer');

    const requestBody = JSON.parse(fetchFn.mock.calls[0]?.[1]?.body as string);
    expect(requestBody.messages[0].content).toContain('你是 Skill 路由器');
    expect(requestBody.messages[0].content).toContain('you MUST select it');
  });

  test.each([
    '{"skillId":"not-a-candidate"}',
    'not json',
    '{"skillId":null}',
  ])('rejects invalid or empty model selection: %s', async (content) => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content } }],
    }), { status: 200 }));

    await expect(routeTurnSkill({
      prompt: '写文章',
      candidates,
      port: 1234,
      model: 'router-model',
      fetchFn: fetchFn as typeof fetch,
    })).resolves.toBeNull();
  });

  test('returns null when the request fails', async () => {
    const fetchFn = vi.fn(async () => { throw new Error('offline'); });
    await expect(routeTurnSkill({
      prompt: '写文章',
      candidates,
      port: 1234,
      model: 'router-model',
      fetchFn: fetchFn as typeof fetch,
    })).resolves.toBeNull();
  });

  test('returns null when routing exceeds its deadline', async () => {
    const fetchFn = vi.fn((_url: string | URL | Request, init?: RequestInit) => (
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      })
    ));
    await expect(routeTurnSkill({
      prompt: '写文章',
      candidates,
      port: 1234,
      model: 'router-model',
      timeoutMs: 5,
      fetchFn: fetchFn as typeof fetch,
    })).resolves.toBeNull();
  });
});

describe('shortlistTurnSkills', () => {
  test('uses the lightweight index for cross-language candidate retrieval', async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: '{"candidateIds":["article-writer"]}' } }],
    }), { status: 200 }));

    await expect(shortlistTurnSkills({
      prompt: '帮我写一篇公众号文章',
      index,
      port: 1234,
      model: 'router-model',
      fetchFn: fetchFn as typeof fetch,
    })).resolves.toEqual([index[0]]);

    const requestBody = JSON.parse(fetchFn.mock.calls[0]?.[1]?.body as string);
    expect(requestBody.enable_thinking).toBe(false);
    expect(requestBody.messages[1].content).not.toContain('SKILL.md');
    expect(requestBody.messages[1].content).not.toContain('skillPath');
    const routerInput = JSON.parse(requestBody.messages[1].content);
    expect(routerInput.skills).toEqual(index);
  });

  test('keeps index entries compact without removing any enabled skill', async () => {
    const compactIndex = [
      ...index,
      {
        id: 'long-description',
        name: 'Long\nSkill',
        description: `First line.\n${'x'.repeat(500)}`,
      },
    ];
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: '{"candidateIds":[]}' } }],
    }), { status: 200 }));

    await shortlistTurnSkills({
      prompt: '一个与技能名称没有字面重合的需求',
      index: compactIndex,
      port: 1234,
      model: 'router-model',
      fetchFn: fetchFn as typeof fetch,
    });

    const requestBody = JSON.parse(fetchFn.mock.calls[0]?.[1]?.body as string);
    const routerInput = JSON.parse(requestBody.messages[1].content);
    expect(routerInput.skills).toHaveLength(compactIndex.length);
    expect(routerInput.skills.at(-1).name).toBe('Long Skill');
    expect(routerInput.skills.at(-1).description).toHaveLength(320);
  });

  test('rejects unknown ids, removes duplicates, and caps candidates at three', async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({
        candidateIds: ['article-writer', 'unknown', 'article-writer', 'stock-analyzer', 'meeting-notes', 'poster-maker'],
      }) } }],
    }), { status: 200 }));

    const result = await shortlistTurnSkills({
      prompt: '复杂任务',
      index,
      port: 1234,
      model: 'router-model',
      fetchFn: fetchFn as typeof fetch,
    });
    expect(result.map(entry => entry.id)).toEqual([
      'article-writer',
      'stock-analyzer',
      'meeting-notes',
    ]);
  });

  test('sends the complete enabled index instead of truncating after 100 skills', async () => {
    const largeIndex = Array.from({ length: 101 }, (_, position) => ({
      id: `skill-${position + 1}`,
      name: `Skill ${position + 1}`,
      description: `Capability ${position + 1}`,
    }));
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: '{"candidateIds":["skill-101"]}' } }],
    }), { status: 200 }));

    await expect(shortlistTurnSkills({
      prompt: 'Use the last indexed capability',
      index: largeIndex,
      port: 1234,
      model: 'router-model',
      fetchFn: fetchFn as typeof fetch,
    })).resolves.toEqual([largeIndex[100]]);

    const requestBody = JSON.parse(fetchFn.mock.calls[0]?.[1]?.body as string);
    const routerInput = JSON.parse(requestBody.messages[1].content);
    expect(routerInput.skills).toHaveLength(101);
  });
});
