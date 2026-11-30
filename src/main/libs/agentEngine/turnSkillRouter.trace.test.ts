import { describe, expect, test, vi } from 'vitest';

vi.mock('electron', () => ({
  net: { fetch: vi.fn() },
}));

import { type SkillRouteAttempt,SkillRouteStatus } from './skillRouteDiagnostics';
import {
  routeTurnSkill,
  shortlistTurnSkills,
  type TurnSkillIndexEntry,
} from './turnSkillRouter';

const index: TurnSkillIndexEntry[] = [
  { id: 'docx', name: 'docx', description: 'Word document create/edit' },
  { id: 'pptx', name: 'pptx', description: 'PowerPoint decks' },
  { id: 'xlsx', name: 'xlsx', description: 'Spreadsheet analysis' },
];

const reply = (content: unknown, status = 200) => new Response(JSON.stringify({
  choices: [{ message: { content: JSON.stringify(content) } }],
}), { status });

const rawReply = (content: string, status = 200) => new Response(JSON.stringify({
  choices: [{ message: { content } }],
}), { status });

const prompt = '把这份销售数据整理成 Excel 并做分析';

/** 收集一次调用产生的全部 attempt；不传 callback 时返回空数组，用于不变性对照。 */
async function collect(
  run: (onAttempt?: (attempt: SkillRouteAttempt) => void) => Promise<unknown>,
): Promise<{ result: unknown; attempts: SkillRouteAttempt[] }> {
  const attempts: SkillRouteAttempt[] = [];
  const result = await run(attempt => attempts.push(attempt));
  return { result, attempts };
}

describe('短名单阶段的诊断状态', () => {
  test('合法候选 → ok，且只保留索引内 id', async () => {
    const { result, attempts } = await collect(onAttempt => shortlistTurnSkills({
      prompt,
      index,
      port: 1,
      model: 'm',
      fallbackModels: [],
      timeoutMs: 1000,
      fetchFn: (async () => reply({ candidateIds: ['xlsx', 'docx', 'unknown'] })) as typeof fetch,
      onAttempt,
    }));
    expect((result as TurnSkillIndexEntry[]).map(entry => entry.id)).toEqual(['xlsx', 'docx']);
    expect(attempts).toHaveLength(1);
    expect(attempts[0].status).toBe(SkillRouteStatus.Ok);
    expect(attempts[0].candidateIds).toEqual(['xlsx', 'docx']);
  });

  test('模型合法返回空 → no_match（不是 request_error）', async () => {
    const { attempts } = await collect(onAttempt => shortlistTurnSkills({
      prompt,
      index,
      port: 1,
      model: 'm',
      fallbackModels: [],
      timeoutMs: 1000,
      fetchFn: (async () => reply({ candidateIds: [] })) as typeof fetch,
      onAttempt,
    }));
    expect(attempts[0].status).toBe(SkillRouteStatus.NoMatch);
  });

  test('返回的 id 全部越界 → invalid_choice', async () => {
    const { result, attempts } = await collect(onAttempt => shortlistTurnSkills({
      prompt,
      index,
      port: 1,
      model: 'm',
      fallbackModels: [],
      timeoutMs: 1000,
      fetchFn: (async () => reply({ candidateIds: ['browser-automation', 'code-analyzer'] })) as typeof fetch,
      onAttempt,
    }));
    expect(result).toEqual([]);
    expect(attempts[0].status).toBe(SkillRouteStatus.InvalidChoice);
    expect(attempts[0].errorClass).toBe('all_ids_outside_index');
  });

  test('HTTP 200 但不是约定 JSON → invalid_json', async () => {
    const { attempts } = await collect(onAttempt => shortlistTurnSkills({
      prompt,
      index,
      port: 1,
      model: 'm',
      fallbackModels: [],
      timeoutMs: 1000,
      fetchFn: (async () => rawReply('not json at all')) as typeof fetch,
      onAttempt,
    }));
    expect(attempts[0].status).toBe(SkillRouteStatus.InvalidJson);
    expect(attempts[0].errorClass).toBe('no_json');
  });

  test('HTTP 500 → request_error，且保留状态码', async () => {
    const { attempts } = await collect(onAttempt => shortlistTurnSkills({
      prompt,
      index,
      port: 1,
      model: 'm',
      fallbackModels: [],
      timeoutMs: 1000,
      fetchFn: (async () => new Response('{}', { status: 500 })) as typeof fetch,
      onAttempt,
    }));
    expect(attempts[0].status).toBe(SkillRouteStatus.RequestError);
    expect(attempts[0].httpStatus).toBe(500);
    expect(attempts[0].errorClass).toBe('http_500');
  });

  test('超时 → timeout（与 no_match 可区分）', async () => {
    const hangingFetch = vi.fn((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      });
    }));
    const { result, attempts } = await collect(onAttempt => shortlistTurnSkills({
      prompt,
      index,
      port: 1,
      model: 'm',
      fallbackModels: [],
      timeoutMs: 60,
      fetchFn: hangingFetch as unknown as typeof fetch,
      onAttempt,
    }));
    expect(result).toEqual([]);
    expect(attempts[0].status).toBe(SkillRouteStatus.Timeout);
    expect(attempts[0].errorClass).toBe('timeout');
  });

  test('空索引 → empty_pool；空 prompt → gate_skipped（两者不合并）', async () => {
    const emptyPool = await collect(onAttempt => shortlistTurnSkills({
      prompt, index: [], port: 1, model: 'm', fallbackModels: [], onAttempt,
      fetchFn: (async () => reply({ candidateIds: ['docx'] })) as typeof fetch,
    }));
    const gated = await collect(onAttempt => shortlistTurnSkills({
      prompt: '   ', index, port: 1, model: 'm', fallbackModels: [], onAttempt,
      fetchFn: (async () => reply({ candidateIds: ['docx'] })) as typeof fetch,
    }));
    expect(emptyPool.attempts[0].status).toBe(SkillRouteStatus.EmptyPool);
    expect(gated.attempts[0].status).toBe(SkillRouteStatus.GateSkipped);
    expect(emptyPool.attempts[0].errorClass).not.toBe(gated.attempts[0].errorClass);
  });
});

describe('终选阶段的诊断状态', () => {
  test('合法命中 → ok + selectedId；合法 none → no_match', async () => {
    const hit = await collect(onAttempt => routeTurnSkill({
      prompt, candidates: index.slice(0, 2), port: 1, model: 'm', fallbackModels: [], timeoutMs: 1000,
      fetchFn: (async () => reply({ skillId: 'docx' })) as typeof fetch, onAttempt,
    }));
    const none = await collect(onAttempt => routeTurnSkill({
      prompt, candidates: index.slice(0, 2), port: 1, model: 'm', fallbackModels: [], timeoutMs: 1000,
      fetchFn: (async () => reply({ skillId: null })) as typeof fetch, onAttempt,
    }));
    expect(hit.result).toBe('docx');
    expect(hit.attempts[0].status).toBe(SkillRouteStatus.Ok);
    expect(hit.attempts[0].selectedId).toBe('docx');
    // 2026-11-06 起 Stage2 空终选兜底**默认关**（灰度对照要求 native 臂恒为原生
    // Stage2）：合法 none 就是 none，不再被改写成 shortlist 第一项。开启后的行为
    // 由 turnSkillRouter.test.ts 的「兜底（开关打开时）」一组覆盖。
    expect(none.result).toBeNull();
    expect(none.attempts[0].status).toBe(SkillRouteStatus.NoMatch);
    expect(none.attempts[0].selectedId).toBeNull();
    expect(none.attempts[0].errorClass).toBeNull();
  });

  test('越界 id 被拦截 → invalid_choice，返回值仍是 null（Native 回退不变）', async () => {
    const { result, attempts } = await collect(onAttempt => routeTurnSkill({
      prompt, candidates: index.slice(0, 2), port: 1, model: 'm', fallbackModels: [], timeoutMs: 1000,
      fetchFn: (async () => reply({ skillId: 'xlsx' })) as typeof fetch, onAttempt,
    }));
    expect(result).toBeNull();
    expect(attempts[0].status).toBe(SkillRouteStatus.InvalidChoice);
    expect(attempts[0].errorClass).toBe('id_outside_candidates');
  });

  test('候选为空 → empty_pool 且不发请求', async () => {
    const fetchFn = vi.fn();
    const { result, attempts } = await collect(onAttempt => routeTurnSkill({
      prompt, candidates: [], port: 1, model: 'm', fallbackModels: [], timeoutMs: 1000,
      fetchFn: fetchFn as unknown as typeof fetch, onAttempt,
    }));
    expect(result).toBeNull();
    expect(fetchFn).not.toHaveBeenCalled();
    expect(attempts[0].status).toBe(SkillRouteStatus.EmptyPool);
  });
});

describe('观测旁路不影响 Native 行为（不变性）', () => {
  const scenarios: Array<[string, () => typeof fetch]> = [
    ['ok', (() => async () => reply({ skillId: 'docx' })) as () => typeof fetch],
    ['none', (() => async () => reply({ skillId: null })) as () => typeof fetch],
    ['invalid', (() => async () => reply({ skillId: 'xlsx' })) as () => typeof fetch],
    ['bad-json', (() => async () => rawReply('nope')) as () => typeof fetch],
    ['http-500', (() => async () => new Response('{}', { status: 500 })) as () => typeof fetch],
  ];

  test.each(scenarios)('相同输入下传与不传 onAttempt 结果一致：%s', async (_name, factory) => {
    const base = {
      prompt,
      candidates: index.slice(0, 2),
      port: 1,
      model: 'm',
      fallbackModels: [],
      timeoutMs: 1000,
    };
    const withTrace = await routeTurnSkill({ ...base, fetchFn: factory(), onAttempt: () => undefined });
    const withoutTrace = await routeTurnSkill({ ...base, fetchFn: factory() });
    expect(withTrace).toBe(withoutTrace);
  });

  test('观测回调抛错也不会改变返回值', async () => {
    const result = await routeTurnSkill({
      prompt,
      candidates: index.slice(0, 2),
      port: 1,
      model: 'm',
      fallbackModels: [],
      timeoutMs: 1000,
      fetchFn: (async () => reply({ skillId: 'docx' })) as typeof fetch,
      onAttempt: () => { throw new Error('observer blew up'); },
    });
    expect(result).toBe('docx');
  });
});

describe('兜底腿（真实 Router 2026-10-28 起的行为）', () => {
  test('主腿 500 → 兜底腿命中，返回兜底结果', async () => {
    const fetchFn = vi.fn()
      .mockResolvedValueOnce(new Response('{}', { status: 500 }))
      .mockResolvedValueOnce(reply({ skillId: 'docx' }));
    const { result, attempts } = await collect(onAttempt => routeTurnSkill({
      prompt,
      candidates: index.slice(0, 2),
      port: 1,
      model: 'primary',
      fallbackModels: ['fb-1', 'fb-2'],
      timeoutMs: 2000,
      fetchFn: fetchFn as unknown as typeof fetch,
      onAttempt,
    }));
    expect(result).toBe('docx');
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(attempts[0].status).toBe(SkillRouteStatus.Ok);
  });

  test('主腿超时 → 不再开兜底腿（共享预算，fetch 只发一次）', async () => {
    const hangingFetch = vi.fn((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      });
    }));
    const { result, attempts } = await collect(onAttempt => routeTurnSkill({
      prompt,
      candidates: index.slice(0, 2),
      port: 1,
      model: 'primary',
      fallbackModels: ['fb-1', 'fb-2'],
      timeoutMs: 80,
      fetchFn: hangingFetch as unknown as typeof fetch,
      onAttempt,
    }));
    expect(result).toBeNull();
    expect(hangingFetch).toHaveBeenCalledTimes(1);
    expect(attempts[0].status).toBe(SkillRouteStatus.Timeout);
  });

  test('全部腿都 500 → request_error（不是 no_match）', async () => {
    const fetchFn = vi.fn().mockResolvedValue(new Response('{}', { status: 500 }));
    const { result, attempts } = await collect(onAttempt => routeTurnSkill({
      prompt,
      candidates: index.slice(0, 2),
      port: 1,
      model: 'primary',
      fallbackModels: ['fb-1'],
      timeoutMs: 2000,
      fetchFn: fetchFn as unknown as typeof fetch,
      onAttempt,
    }));
    expect(result).toBeNull();
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(attempts[0].status).toBe(SkillRouteStatus.RequestError);
  });
});
