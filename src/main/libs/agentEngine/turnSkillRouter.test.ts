import { describe, expect, test, vi } from 'vitest';

vi.mock('electron', () => ({
  net: { fetch: vi.fn() },
}));

import {
  resolveSkillRouteLegs,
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

describe('classifier-leg fallback', () => {
  test('resolveSkillRouteLegs puts the primary first, dedupes, and drops blanks', () => {
    expect(resolveSkillRouteLegs({
      model: 'deepseek-v4-flash-0731',
      fallbackModels: ['ic-model', ' ', 'ic-model-bk', 'deepseek-v4-flash-0731'],
    })).toEqual(['deepseek-v4-flash-0731', 'ic-model', 'ic-model-bk']);
  });

  test('resolveSkillRouteLegs without an explicit list shares the classify env switch', () => {
    const original = process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL;
    const originalBk = process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL_BK;
    try {
      delete process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL;
      delete process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL_BK;
      expect(resolveSkillRouteLegs({ model: 'primary' })).toEqual(['primary', 'ic-model', 'ic-model-bk']);
      // 空值 = 全部兜底腿关闭，技能路由退回单腿（与档位分类器同一个 env 语义）
      process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL = '';
      expect(resolveSkillRouteLegs({ model: 'primary' })).toEqual(['primary']);
    } finally {
      if (original === undefined) delete process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL;
      else process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL = original;
      if (originalBk === undefined) delete process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL_BK;
      else process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL_BK = originalBk;
    }
  });

  test('falls through to the next leg when the gateway rejects the primary model', async () => {
    const fetchFn = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(init?.body as string);
      if (body.model === 'primary') {
        return new Response('{"error":"model not found"}', { status: 404 });
      }
      return new Response(JSON.stringify({
        choices: [{ message: { content: '{"candidateIds":["article-writer"]}' } }],
      }), { status: 200 });
    });

    await expect(shortlistTurnSkills({
      prompt: '帮我写一篇公众号文章',
      index,
      port: 1234,
      model: 'primary',
      fallbackModels: ['ic-model', 'ic-model-bk'],
      fetchFn: fetchFn as typeof fetch,
    })).resolves.toEqual([index[0]]);

    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchFn.mock.calls[1]?.[1]?.body as string).model).toBe('ic-model');
  });

  test('does not retry a leg that merely answered "no match"', async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: '{"candidateIds":[]}' } }],
    }), { status: 200 }));

    await expect(shortlistTurnSkills({
      prompt: '今天天气怎么样',
      index,
      port: 1234,
      model: 'primary',
      fallbackModels: ['ic-model', 'ic-model-bk'],
      fetchFn: fetchFn as typeof fetch,
    })).resolves.toEqual([]);

    // 空判决是有效判决 —— 换腿重问只会得到同一个答案，白烧 token
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  test('does not open another leg once the shared budget is spent by a timeout', async () => {
    const fetchFn = vi.fn((_url: string | URL | Request, init?: RequestInit) => (
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      })
    ));

    await expect(shortlistTurnSkills({
      prompt: '写文章',
      index,
      port: 1234,
      model: 'primary',
      fallbackModels: ['ic-model', 'ic-model-bk'],
      timeoutMs: 5,
      fetchFn: fetchFn as typeof fetch,
    })).resolves.toEqual([]);

    // 超时已经吃光预算：换腿只会被立刻 abort —— 兜底不许让任何一轮变慢
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  test('routeTurnSkill also falls through when the primary model is rejected', async () => {
    const fetchFn = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(init?.body as string);
      if (body.model === 'primary') {
        return new Response('{"error":"forbidden"}', { status: 403 });
      }
      return new Response(JSON.stringify({
        choices: [{ message: { content: '{"skillId":"stock-analyzer"}' } }],
      }), { status: 200 });
    });

    await expect(routeTurnSkill({
      prompt: '分析一下这只股票',
      candidates: index.slice(0, 3),
      port: 1234,
      model: 'primary',
      fallbackModels: ['ic-model'],
      fetchFn: fetchFn as typeof fetch,
    })).resolves.toBe('stock-analyzer');
  });

  // 2026-11-05 v3 F1：JSON 合法 ≠ 阶段协议合法。旧实现把 `{"foo":1}` 这类
  // 「能 parse 但形状不对」的回复当有效判决（retryable:false，阻断备腿、被
  // 下游解释成空候选）—— 现在交 stageValidator 判形状，不合法 → 换腿。
  test('F1 (Stage1)：主腿吐 JSON 但形状不对 → 换腿，兜底腿给出候选', async () => {
    const fetchFn = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(init?.body as string);
      if (body.model === 'primary') {
        // 合法 JSON 对象，但既没有 candidateIds 数组也不是空判决形状。
        return new Response(JSON.stringify({
          choices: [{ message: { content: '{"foo": 1}' } }],
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        choices: [{ message: { content: '{"candidateIds":["article-writer"]}' } }],
      }), { status: 200 });
    });

    await expect(shortlistTurnSkills({
      prompt: '帮我写一篇公众号文章',
      index,
      port: 1234,
      model: 'primary',
      fallbackModels: ['ic-model'],
      fetchFn: fetchFn as typeof fetch,
    })).resolves.toEqual([index[0]]);

    // 旧实现这里只有 1 次调用（形状错误被当成有效空判决，阻断备腿）。
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  test('F1 (Stage2)：主腿吐合法空形状 → 不换腿（合法空是有效判决）', async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: '{"skillId":null}' } }],
    }), { status: 200 }));

    await expect(routeTurnSkill({
      prompt: '今天天气怎么样',
      candidates: index.slice(0, 3),
      port: 1234,
      model: 'primary',
      fallbackModels: ['ic-model'],
      fetchFn: fetchFn as typeof fetch,
    })).resolves.toBeNull();

    // 模型看过候选后明确回 null：换腿重问只会得到同一个答案，白烧 token。
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  test('F1 (Stage2)：主腿吐 skillId 为对象 → 形状不对，换腿', async () => {
    const fetchFn = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(init?.body as string);
      if (body.model === 'primary') {
        // skillId 既非 null 也非字符串 —— 旧实现当「无效但不再换腿」处理。
        return new Response(JSON.stringify({
          choices: [{ message: { content: '{"skillId": {"id": "article-writer"}}' } }],
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        choices: [{ message: { content: '{"skillId":"meeting-notes"}' } }],
      }), { status: 200 });
    });

    await expect(routeTurnSkill({
      prompt: '整理会议纪要',
      candidates: index.slice(0, 3),
      port: 1234,
      model: 'primary',
      fallbackModels: ['ic-model'],
      fetchFn: fetchFn as typeof fetch,
    })).resolves.toBe('meeting-notes');

    expect(fetchFn).toHaveBeenCalledTimes(2);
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
