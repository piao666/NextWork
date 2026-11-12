import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('electron', () => ({
  net: { fetch: vi.fn() },
}));

import { SkillRouteStatus } from './skillRouteDiagnostics';
import {
  isStage2EmptyFallbackEnabled,
  resolveSkillRouteLegs,
  routeTurnSkill,
  routeTurnSkillDecision,
  selectStage2EmptyFallbackCandidate,
  shortlistTurnSkills,
  STAGE2_EMPTY_FALLBACK_ENV,
  type TurnSkillIndexEntry,
  TurnSkillRouteFallback,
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

  // 注意：`{"skillId":null}`（合法空判决）不在本组 —— 2026-11-03 起它由
  // 「Stage2 空终选兜底」接管，见下面 `Stage2 空终选兜底` 一组。
  test.each([
    '{"skillId":"not-a-candidate"}',
    'not json',
  ])('rejects invalid or malformed model selection: %s', async (content) => {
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

/**
 * 2026-11-03 新增：Stage2「空终选」兜底。
 *
 * 背景：P3 全量跑里 O08/T1（shortlist=`["docx","pdf"]`，Stage2 合法回
 * `{"skillId":null}`）落成空终选，adapter 下发 `skillFilter: []`，Gateway 把它
 * 读成「本轮不要技能」，模型反而看到全量技能目录。兜底只接管「Stage1 有候选 +
 * Stage2 合法回空」这一格：请求失败 / 超时 / 越界 id 一律不兜底（上游坏了要让
 * 它继续报错，不能把静默错误洗成错误路由）。
 */
describe('Stage2 空终选兜底（开关打开时）', () => {
  // 2026-11-06 裁决：兜底默认关。本组验证「打开后」的行为，所以统一置 env；
  // 默认关的行为见下面「Stage2 空终选兜底默认关」一组。
  let savedEnv: string | undefined;
  beforeEach(() => {
    savedEnv = process.env[STAGE2_EMPTY_FALLBACK_ENV];
    process.env[STAGE2_EMPTY_FALLBACK_ENV] = '1';
  });
  afterEach(() => {
    if (savedEnv === undefined) delete process.env[STAGE2_EMPTY_FALLBACK_ENV];
    else process.env[STAGE2_EMPTY_FALLBACK_ENV] = savedEnv;
  });

  const officeIndex: TurnSkillIndexEntry[] = [
    { id: 'docx', name: 'docx', description: 'Word 文档生成与编辑' },
    { id: 'pdf', name: 'pdf', description: 'PDF 生成与读取' },
    { id: 'pptx', name: 'pptx', description: 'PowerPoint 演示文稿生成' },
    { id: 'xlsx', name: 'xlsx', description: 'Excel 工作簿与公式' },
  ];
  const nullReply = () => new Response(JSON.stringify({
    choices: [{ message: { content: '{"skillId":null}' } }],
  }), { status: 200 });
  const replyWith = (skillId: string) => new Response(JSON.stringify({
    choices: [{ message: { content: JSON.stringify({ skillId }) } }],
  }), { status: 200 });

  test('(a) shortlist=[docx,pdf] + 合法空判决 → 兜底 docx（题目主格式顺序）', async () => {
    const fetchFn = vi.fn(async () => nullReply());

    const decision = await routeTurnSkillDecision({
      prompt: '用下面三条须知同时产出 Word 和 PDF 两个文件：P3-O08-note.docx 与 P3-O08-note.pdf',
      candidates: [officeIndex[0], officeIndex[1]],
      port: 1234,
      model: 'router-model',
      fetchFn: fetchFn as unknown as typeof fetch,
    });

    expect(decision).toEqual({
      skillId: 'docx',
      fallback: TurnSkillRouteFallback.Stage2Empty,
      stage2Empty: true,
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    // 兼容入口：调用方（adapter）不改也能拿到兜底后的 id
    await expect(routeTurnSkill({
      prompt: '用下面三条须知同时产出 Word 和 PDF 两个文件',
      candidates: [officeIndex[0], officeIndex[1]],
      port: 1234,
      model: 'router-model',
      fetchFn: fetchFn as unknown as typeof fetch,
    })).resolves.toBe('docx');
  });

  test('(a2) 题目先点名 PDF → 兜底 pdf（顺序跟着题目走，不是固定 docx 优先）', async () => {
    const fetchFn = vi.fn(async () => nullReply());
    await expect(routeTurnSkill({
      prompt: '先出一份 PDF，再把同一份内容整理成 Word 文档',
      candidates: [officeIndex[0], officeIndex[1]],
      port: 1234,
      model: 'router-model',
      fetchFn: fetchFn as unknown as typeof fetch,
    })).resolves.toBe('pdf');
  });

  test('(b) shortlist=[pptx] + 合法空判决 → 兜底 pptx', async () => {
    const fetchFn = vi.fn(async () => nullReply());
    const decision = await routeTurnSkillDecision({
      prompt: '把上一轮的 Excel 结果做成 3 页 PPTX 演示文稿',
      candidates: [officeIndex[2]],
      port: 1234,
      model: 'router-model',
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(decision.skillId).toBe('pptx');
    expect(decision.fallback).toBe(TurnSkillRouteFallback.Stage2Empty);
    expect(decision.stage2Empty).toBe(true);
  });

  test('(c) shortlist=[] + null → 仍是 null（Stage1 空不触发兜底，也不发请求）', async () => {
    const fetchFn = vi.fn(async () => nullReply());
    const decision = await routeTurnSkillDecision({
      prompt: '写一篇文章',
      candidates: [],
      port: 1234,
      model: 'router-model',
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(decision).toEqual({ skillId: null });
    expect(decision.fallback).toBeUndefined();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  test('(d) Stage2 抛错 → null 且不抛（fail-open）', async () => {
    const fetchFn = vi.fn(async () => { throw new Error('offline'); });
    const decision = await routeTurnSkillDecision({
      prompt: '把内容整理成 Word',
      candidates: [officeIndex[0]],
      port: 1234,
      model: 'router-model',
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(decision).toEqual({ skillId: null });
    expect(decision.stage2Empty).toBeUndefined();
  });

  test('Stage2 超时 → 不兜底（上游坏了，兜底会把静默错误变成错误路由）', async () => {
    const attempts: Array<{ status: string; selectedId?: string | null; errorClass: string | null }> = [];
    const hangingFetch = vi.fn((_url: string | URL | Request, init?: RequestInit) => (
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      })
    ));
    const decision = await routeTurnSkillDecision({
      prompt: '把内容做成 PPT',
      candidates: [officeIndex[2]],
      port: 1234,
      model: 'router-model',
      timeoutMs: 5,
      fetchFn: hangingFetch as unknown as typeof fetch,
      onAttempt: attempt => attempts.push(attempt),
    });
    expect(decision).toEqual({ skillId: null });
    expect(hangingFetch).toHaveBeenCalledTimes(1);
    expect(attempts[0]).toMatchObject({ status: 'timeout', selectedId: null, errorClass: 'timeout' });
  });

  test('越界 id（invalid_choice）→ 不兜底，仍是 null 且可诊断', async () => {
    const attempts: Array<{ status: string; errorClass: string | null }> = [];
    const fetchFn = vi.fn(async () => replyWith('xlsx'));
    const decision = await routeTurnSkillDecision({
      prompt: '做成 Word',
      candidates: [officeIndex[0], officeIndex[2]],
      port: 1234,
      model: 'router-model',
      fetchFn: fetchFn as unknown as typeof fetch,
      onAttempt: attempt => attempts.push(attempt),
    });
    expect(decision).toEqual({ skillId: null });
    expect(attempts[0]).toMatchObject({ status: 'invalid_choice', errorClass: 'id_outside_candidates' });
  });

  test('模型正常命中时返回字段与兜底前完全一致（不新增标记）', async () => {
    const attempts: Array<{ status: string; selectedId?: string | null; errorClass: string | null }> = [];
    const decision = await routeTurnSkillDecision({
      prompt: '做一份 PDF',
      candidates: [officeIndex[0], officeIndex[1]],
      port: 1234,
      model: 'router-model',
      fetchFn: vi.fn(async () => replyWith('pdf')) as unknown as typeof fetch,
      onAttempt: attempt => attempts.push(attempt),
    });
    expect(decision).toEqual({ skillId: 'pdf' });
    expect(attempts[0]).toMatchObject({ status: 'ok', selectedId: 'pdf', errorClass: null });
  });

  test('兜底在 trace 里留痕：status 仍是 no_match，errorClass 标 stage2_empty_fallback', async () => {
    const attempts: Array<{ status: string; selectedId?: string | null; errorClass: string | null }> = [];
    await routeTurnSkillDecision({
      prompt: '同时产出 Word 与 PDF',
      candidates: [officeIndex[0], officeIndex[1]],
      port: 1234,
      model: 'router-model',
      fetchFn: vi.fn(async () => nullReply()) as unknown as typeof fetch,
      onAttempt: attempt => attempts.push(attempt),
    });
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({
      status: 'no_match',
      selectedId: 'docx',
      errorClass: 'stage2_empty_fallback',
    });
  });
});

/**
 * 2026-11-06 裁决：Stage2 空终选兜底默认关。
 *
 * 灰度对照要求 native 臂恒为「原生 Stage2」：Laya 替 Stage2 终选，native 只在
 * Laya 超时/报错时兜底。native 若默认带「空终选 → shortlist 第一名」的改写，
 * 它的 none 率会被人为压低，对照失真。
 */
describe('Stage2 空终选兜底默认关', () => {
  const docxPdf: TurnSkillIndexEntry[] = [
    { id: 'docx', name: 'docx', description: 'Word' },
    { id: 'pdf', name: 'pdf', description: 'PDF' },
  ];
  const nullReply = () => new Response(JSON.stringify({
    choices: [{ message: { content: '{"skillId":null}' } }],
  }), { status: 200 });

  let savedEnv: string | undefined;
  beforeEach(() => {
    savedEnv = process.env[STAGE2_EMPTY_FALLBACK_ENV];
    delete process.env[STAGE2_EMPTY_FALLBACK_ENV];
  });
  afterEach(() => {
    if (savedEnv === undefined) delete process.env[STAGE2_EMPTY_FALLBACK_ENV];
    else process.env[STAGE2_EMPTY_FALLBACK_ENV] = savedEnv;
  });

  test('isStage2EmptyFallbackEnabled：默认关，显式值优先，env 只认精确的 1', () => {
    expect(isStage2EmptyFallbackEnabled(undefined, {})).toBe(false);
    expect(isStage2EmptyFallbackEnabled(undefined, { [STAGE2_EMPTY_FALLBACK_ENV]: '1' })).toBe(true);
    expect(isStage2EmptyFallbackEnabled(undefined, { [STAGE2_EMPTY_FALLBACK_ENV]: 'true' })).toBe(false);
    expect(isStage2EmptyFallbackEnabled(undefined, { [STAGE2_EMPTY_FALLBACK_ENV]: '0' })).toBe(false);
    expect(isStage2EmptyFallbackEnabled(true, {})).toBe(true);
    expect(isStage2EmptyFallbackEnabled(false, { [STAGE2_EMPTY_FALLBACK_ENV]: '1' })).toBe(false);
  });

  test('默认：合法空判决保持 null，不被改写成 shortlist 第一名', async () => {
    const attempts: Array<{ status: string; selectedId?: string | null; errorClass: string | null }> = [];
    const decision = await routeTurnSkillDecision({
      prompt: '同时产出 Word 和 PDF',
      candidates: docxPdf,
      port: 1234,
      model: 'router-model',
      fetchFn: vi.fn(async () => nullReply()) as unknown as typeof fetch,
      onAttempt: attempt => attempts.push(attempt),
    });
    expect(decision).toEqual({ skillId: null });
    expect(attempts[0]).toMatchObject({ status: 'no_match', selectedId: null, errorClass: null });
  });

  test('routeTurnSkill 兼容入口默认同样返回 null', async () => {
    await expect(routeTurnSkill({
      prompt: '同时产出 Word 和 PDF',
      candidates: docxPdf,
      port: 1234,
      model: 'router-model',
      fetchFn: vi.fn(async () => nullReply()) as unknown as typeof fetch,
    })).resolves.toBeNull();
  });

  test('显式 stage2EmptyFallback:true 才启用兜底（不依赖 env）', async () => {
    const decision = await routeTurnSkillDecision({
      prompt: '同时产出 Word 和 PDF',
      candidates: docxPdf,
      port: 1234,
      model: 'router-model',
      stage2EmptyFallback: true,
      fetchFn: vi.fn(async () => nullReply()) as unknown as typeof fetch,
    });
    expect(decision.skillId).toBe('docx');
    expect(decision.fallback).toBe(TurnSkillRouteFallback.Stage2Empty);
  });
});

describe('selectStage2EmptyFallbackCandidate', () => {
  const officeEntries: TurnSkillIndexEntry[] = [
    { id: 'docx', name: 'docx', description: 'Word' },
    { id: 'pdf', name: 'pdf', description: 'PDF' },
    { id: 'pptx', name: 'pptx', description: 'PPT' },
    { id: 'xlsx', name: 'xlsx', description: 'Excel' },
  ];

  test('非 Office 候选：取 shortlist 第一项（Stage1 已按相关性排序）', () => {
    const candidates = [
      { id: 'article-writer', name: '公众号文章写作', description: '撰写文章' },
      { id: 'stock-analyzer', name: '股票分析', description: '分析股票' },
    ];
    expect(selectStage2EmptyFallbackCandidate(candidates, '帮我写点东西')?.id).toBe('article-writer');
  });

  test('多格式但题面没点名格式：仍取第一项', () => {
    expect(selectStage2EmptyFallbackCandidate(
      [officeEntries[3], officeEntries[0]],
      '把这些内容整理交付一下',
    )?.id).toBe('xlsx');
  });

  test('题面点名的格式不在候选里：退回第一项', () => {
    expect(selectStage2EmptyFallbackCandidate(
      [officeEntries[1], officeEntries[0]],
      '做成一份 Excel 表格',
    )?.id).toBe('pdf');
  });

  test('「表格」「文档」这类泛称不算点名格式：输入介质不该把兜底引向 xlsx', () => {
    // 「表格」指输入介质，真正的输出格式是 PDF —— 泛称若算点名，这里会错选 xlsx。
    expect(selectStage2EmptyFallbackCandidate(
      [officeEntries[1], officeEntries[3]],
      '把表格里的数据做成 PDF',
    )?.id).toBe('pdf');
    // 「文档」同样不收：没人点名格式时按 Stage1 相关性取第一项（此处 pdf）。
    expect(selectStage2EmptyFallbackCandidate(
      [officeEntries[1], officeEntries[0]],
      '把这些内容整理成一份文档',
    )?.id).toBe('pdf');
  });

  test('单候选 / 空候选 / 形状异常条目都不抛', () => {
    expect(selectStage2EmptyFallbackCandidate([officeEntries[2]], '随便')?.id).toBe('pptx');
    expect(selectStage2EmptyFallbackCandidate([], '随便')).toBeNull();
    expect(selectStage2EmptyFallbackCandidate(
      [{ id: '   ', name: 'broken', description: '' }],
      '随便',
    )).toBeNull();
  });
});

/**
 * F1（2026-11-06）：阶段 Schema 校验必须发生在**换腿循环内部**（requestRouterJson
 * 的每一腿），而不是拿到 JSON 之后只在校验后置层挂牌。
 *
 * 锁四件事：
 *   1. 能解析出 JSON ≠ 阶段应答合法（{"foo":1} / 缺 skillId 键）→ 该腿作废并换备腿；
 *   2. 越界 id（invalid_choice）同样换腿；
 *   3. 有效 none（candidateIds:[] / skillId:null）**不**换腿 —— 重问只会得到同一答案；
 *   4. 换腿受 fallbackModels 腿列表约束，不无限重试（主+1 备共 2 次后 fail-open）。
 */
describe('F1: stage schema validation inside the retry loop', () => {
  const f1Index: TurnSkillIndexEntry[] = [
    { id: 'docx', name: 'docx', description: 'Word 文档生成与编辑' },
    { id: 'pdf', name: 'pdf', description: 'PDF 生成与读取' },
  ];
  const reply = (content: string) => new Response(JSON.stringify({
    choices: [{ message: { content } }],
  }), { status: 200 });
  /** 主腿 router-model + 备腿 router-backup：resolveSkillRouteLegs 去重后两条。 */
  const twoLegs = { fallbackModels: ['router-backup'] };

  test('Stage1 replies with an unrelated JSON object → first leg dies as invalid_json/shape, backup leg rescues', async () => {
    const fetchFn = vi.fn()
      .mockResolvedValueOnce(reply('{"foo":1}'))
      .mockResolvedValueOnce(reply('{"candidateIds":["docx"]}'));
    const result = await shortlistTurnSkills({
      prompt: '做一个 Word 文档',
      index: f1Index,
      port: 1234,
      model: 'router-model',
      ...twoLegs,
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(result.map(entry => entry.id)).toEqual(['docx']);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  test('Stage2 missing skillId key / object value → invalid_json/shape, backup leg rescues; valid ids pass', async () => {
    const fetchFn = vi.fn()
      .mockResolvedValueOnce(reply('{"chosen":"maybe"}'))
      .mockResolvedValueOnce(reply('{"skillId":{"id":"docx"}}'))
      .mockResolvedValueOnce(reply('{"skillId":"docx"}'));
    const first = await routeTurnSkillDecision({
      prompt: '做一个 Word 文档',
      candidates: f1Index,
      port: 1234,
      model: 'router-model',
      ...twoLegs,
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(first.skillId).toBeNull();
    expect(fetchFn).toHaveBeenCalledTimes(2);
    const second = await routeTurnSkillDecision({
      prompt: '做一个 Word 文档',
      candidates: f1Index,
      port: 1234,
      model: 'router-model',
      ...twoLegs,
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(second).toEqual({ skillId: 'docx' });
    expect(second.fallback).toBeUndefined();
  });

  test('Stage2 id outside the shortlist → invalid_choice/id_outside_candidates, backup leg rescues; single-leg case surfaces the final status', async () => {
    // 备腿可用：主腿越界失败、备腿救回。失败腿不走 onAttempt（既有 trace 契约只在
    // 结算时发一次，逐腿诊断在 console.warn），最终 emit 的是成功口径。
    const fetchFn = vi.fn()
      .mockResolvedValueOnce(reply('{"skillId":"not-in-candidates"}'))
      .mockResolvedValueOnce(reply('{"skillId":"pdf"}'));
    const attempts: Array<{ status: string; errorClass: string | null; selectedId: string | null }> = [];
    const decision = await routeTurnSkillDecision({
      prompt: '做一个 Word 文档',
      candidates: f1Index,
      port: 1234,
      model: 'router-model',
      ...twoLegs,
      fetchFn: fetchFn as unknown as typeof fetch,
      onAttempt: attempt => attempts.push({
        status: attempt.status,
        errorClass: attempt.errorClass,
        selectedId: attempt.selectedId,
      }),
    });
    expect(decision.skillId).toBe('pdf');
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(attempts[0]).toMatchObject({ status: SkillRouteStatus.Ok, selectedId: 'pdf' });

    // 双腿都越界（resolveSkillRouteLegs 默认会补 classify 兜底腿，opts 不传 fallbackModels
    // 也无单腿形态）：invalid_choice 进入最终口径，选择落到 null（fail-open，Native 回
    // 退不变），且不无限重试。
    const allBadFetch = vi.fn()
      .mockImplementation(async () => reply('{"skillId":"not-in-candidates"}'));
    const allBadAttempts: Array<{ status: string; errorClass: string | null; selectedId: string | null }> = [];
    const allBad = await routeTurnSkillDecision({
      prompt: '做一个 Word 文档',
      candidates: f1Index,
      port: 1234,
      model: 'router-model',
      ...twoLegs,
      fetchFn: allBadFetch as unknown as typeof fetch,
      onAttempt: attempt => allBadAttempts.push({
        status: attempt.status,
        errorClass: attempt.errorClass,
        selectedId: attempt.selectedId,
      }),
    });
    expect(allBad).toEqual({ skillId: null });
    expect(allBadFetch).toHaveBeenCalledTimes(2);
    expect(allBadAttempts[0]).toMatchObject({
      status: SkillRouteStatus.InvalidChoice,
      errorClass: 'id_outside_candidates',
      selectedId: null,
    });
  });

  test('valid none never retries: Stage1 empty candidateIds and Stage2 explicit null each issue exactly one request', async () => {
    const fetchFn = vi.fn()
      .mockResolvedValueOnce(reply('{"candidateIds":[]}'));
    await expect(shortlistTurnSkills({
      prompt: '纯文本闲聊',
      index: f1Index,
      port: 1234,
      model: 'router-model',
      ...twoLegs,
      fetchFn: fetchFn as unknown as typeof fetch,
    })).resolves.toEqual([]);
    expect(fetchFn).toHaveBeenCalledTimes(1);

    const selectionFetch = vi.fn()
      .mockResolvedValueOnce(reply('{"skillId":null}'));
    await expect(routeTurnSkillDecision({
      prompt: '纯文本闲聊',
      candidates: f1Index,
      port: 1234,
      model: 'router-model',
      ...twoLegs,
      fetchFn: selectionFetch as unknown as typeof fetch,
    })).resolves.toEqual({ skillId: null });
    expect(selectionFetch).toHaveBeenCalledTimes(1);
  });

  test('no infinite retries: both legs failing schema → exactly 2 requests, then fail-open (no candidates / null selection)', async () => {
    // 注：Response 是一次性流 —— 双腿场景必须每次新建（mockImplementation），
    // 复用同一 Response 第二次 json() 会抛 already-read，被误记成 network 错误。
    const shortlistFetch = vi.fn()
      .mockImplementation(async () => reply('{"foo":"forever-bad"}'));
    await expect(shortlistTurnSkills({
      prompt: '做一个 Word 文档',
      index: f1Index,
      port: 1234,
      model: 'router-model',
      ...twoLegs,
      fetchFn: shortlistFetch as unknown as typeof fetch,
    })).resolves.toEqual([]);
    expect(shortlistFetch).toHaveBeenCalledTimes(2);

    const routeFetch = vi.fn()
      .mockImplementation(async () => reply('{"skillId":123}'));
    await expect(routeTurnSkillDecision({
      prompt: '做一个 Word 文档',
      candidates: f1Index,
      port: 1234,
      model: 'router-model',
      ...twoLegs,
      fetchFn: routeFetch as unknown as typeof fetch,
    })).resolves.toEqual({ skillId: null });
    expect(routeFetch).toHaveBeenCalledTimes(2);
  });
});
