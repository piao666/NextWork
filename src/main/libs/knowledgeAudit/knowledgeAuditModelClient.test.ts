import { describe, expect, test, vi } from 'vitest';

import {
  KnowledgeJudgeRecommendation as Recommendation,
  KnowledgeRelationType as Relation,
} from '../../../shared/knowledgeAudit/constants';
import {
  KnowledgeAuditModelClient,
  type ModelJudgeInput,
  type ModelJudgeSide,
  parseModelJudgeResponse,
} from './knowledgeAuditModelClient';

// ---------------------------------------------------------------------------
// 测试夹具（mock fetch，无真实网络）
// ---------------------------------------------------------------------------

const side = (overrides: Partial<ModelJudgeSide> = {}): ModelJudgeSide => ({
  fileName: '网关配置.docx',
  subject: '网关接口',
  predicate: '超时时间',
  value: '60 秒',
  scope: ['生产环境'],
  effectiveFrom: '2026-01-01',
  evidenceTexts: ['网关接口超时时间设定为 60 秒'],
  ...overrides,
});

const judgeInput = (): ModelJudgeInput => ({
  left: side({
    fileName: '网关配置-v2.docx',
    value: '30 秒',
    effectiveFrom: '2026-06-01',
  }),
  right: side(),
});

/** 模型应输出的合法 JSON（键为模型侧命名）。 */
const VALID_VERDICT_JSON = {
  relation_type: Relation.Contradicts,
  confidence: 0.91,
  scope_overlap: true,
  time_overlap: 'yes',
  reason: '同范围同时间下超时时间取值冲突',
  recommended_action: Recommendation.RequestConfirmation,
};

/** 标准 chat/completions 信封响应。 */
const chatCompletionsResponse = (content: string): Response =>
  new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

const MODEL_CONFIG = {
  baseUrl: 'http://model.local',
  apiKey: 'sk-test',
  model: 'test-model',
};

/** 每个测试独立的“成功响应”fetch mock。 */
const okFetch = () =>
  vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit): Promise<Response> =>
    chatCompletionsResponse(JSON.stringify(VALID_VERDICT_JSON)));

/** 挂起直到 abort（模拟超时路径，走真实 setTimeout/AbortController）。 */
const hangUntilAbort = (
  _url: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> =>
  new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => {
      const err = new Error('The operation was aborted');
      err.name = 'AbortError';
      reject(err);
    });
  });

const requestBodyOf = (fetchMock: ReturnType<typeof okFetch>): Record<string, unknown> =>
  JSON.parse(fetchMock.mock.calls[fetchMock.mock.calls.length - 1][1]?.body as string);

// ---------------------------------------------------------------------------
// parseModelJudgeResponse（纯函数）
// ---------------------------------------------------------------------------

describe('parseModelJudgeResponse', () => {
  test('maps a valid plain JSON object to a verdict', () => {
    const verdict = parseModelJudgeResponse(JSON.stringify(VALID_VERDICT_JSON));
    expect(verdict).toEqual({
      relationType: Relation.Contradicts,
      confidence: 0.91,
      scopeOverlap: true,
      timeOverlap: 'yes',
      reason: '同范围同时间下超时时间取值冲突',
      recommendation: Recommendation.RequestConfirmation,
    });
  });

  test('parses JSON inside a ```json fence and after thinking prose', () => {
    const raw = [
      '先分析两条知识：主体相同、范围重叠、时间重叠，但取值不同。',
      '```json',
      JSON.stringify({
        ...VALID_VERDICT_JSON,
        relation_type: Relation.Supersedes,
        recommended_action: Recommendation.SuggestSupersedes,
      }),
      '```',
      '以上是结论。',
    ].join('\n');
    const verdict = parseModelJudgeResponse(raw);
    expect(verdict?.relationType).toBe(Relation.Supersedes);
    expect(verdict?.recommendation).toBe(Recommendation.SuggestSupersedes);
  });

  test('returns null for invalid JSON or trailing garbage', () => {
    expect(parseModelJudgeResponse('完全不是 JSON')).toBeNull();
    // 配平但对象内混入裸词，JSON.parse 失败
    expect(parseModelJudgeResponse('{"relation_type": "contradicts", trailing}')).toBeNull();
    // 未闭合的截断响应
    expect(parseModelJudgeResponse('前置说明 {"relation_type": "contradicts"')).toBeNull();
  });

  test('returns null when confidence is out of range or relation_type is unknown', () => {
    expect(parseModelJudgeResponse(JSON.stringify({ ...VALID_VERDICT_JSON, confidence: 1.5 }))).toBeNull();
    expect(parseModelJudgeResponse(JSON.stringify({ ...VALID_VERDICT_JSON, relation_type: 'bogus' }))).toBeNull();
  });

  test('defaults recommendation to request_confirmation when recommended_action is absent', () => {
    const withoutAction: Record<string, unknown> = { ...VALID_VERDICT_JSON };
    delete withoutAction.recommended_action;
    const verdict = parseModelJudgeResponse(JSON.stringify(withoutAction));
    expect(verdict?.recommendation).toBe(Recommendation.RequestConfirmation);
  });
});

// ---------------------------------------------------------------------------
// KnowledgeAuditModelClient
// ---------------------------------------------------------------------------

describe('KnowledgeAuditModelClient', () => {
  test('returns null without calling fetch when config is null (sync or async)', async () => {
    const fetchFn = vi.fn(
      async (_url: RequestInfo | URL, _init?: RequestInit): Promise<Response> =>
        chatCompletionsResponse(''),
    );
    const syncClient = new KnowledgeAuditModelClient({ getModelConfig: () => null, fetchFn });
    await expect(syncClient.judgeRelation(judgeInput())).resolves.toBeNull();
    const asyncClient = new KnowledgeAuditModelClient({
      getModelConfig: async () => null,
      fetchFn,
    });
    await expect(asyncClient.judgeRelation(judgeInput())).resolves.toBeNull();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  test('retries once after a timeout and returns the verdict (fetch called twice)', async () => {
    let call = 0;
    const fetchFn = vi.fn(async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      call++;
      if (call === 1) return hangUntilAbort(url, init);
      return chatCompletionsResponse(JSON.stringify(VALID_VERDICT_JSON));
    });
    const client = new KnowledgeAuditModelClient({
      getModelConfig: () => MODEL_CONFIG,
      fetchFn,
      timeoutMs: 50,
      sleep: async () => {},
    });
    const verdict = await client.judgeRelation(judgeInput());
    expect(verdict?.relationType).toBe(Relation.Contradicts);
    expect(verdict?.confidence).toBe(0.91);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  test('returns null after timeout on every attempt', async () => {
    const fetchFn = vi.fn(hangUntilAbort);
    const client = new KnowledgeAuditModelClient({
      getModelConfig: () => MODEL_CONFIG,
      fetchFn,
      timeoutMs: 50,
      sleep: async () => {},
    });
    await expect(client.judgeRelation(judgeInput())).resolves.toBeNull();
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  test('retries an HTTP 429 with backoff and returns null on exhaustion, without leaking the apiKey', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchFn = vi.fn(
      async (_url: RequestInfo | URL, _init?: RequestInit): Promise<Response> =>
        new Response('rate limited', { status: 429 }),
    );
    const client = new KnowledgeAuditModelClient({
      getModelConfig: () => MODEL_CONFIG,
      fetchFn,
      timeoutMs: 1_000,
      sleep: async () => {},
    });
    await expect(client.judgeRelation(judgeInput())).resolves.toBeNull();
    // 429 属瞬时错误：默认重试一次（共 2 次），仍失败 → null。
    expect(fetchFn).toHaveBeenCalledTimes(2);
    const logged = warnSpy.mock.calls.flat().join(' ');
    expect(logged).not.toContain('sk-test');
    warnSpy.mockRestore();
  });

  test('omits Authorization header when apiKey is empty and sends it when set', async () => {
    const fetchFn = okFetch();
    const tokenProxyClient = new KnowledgeAuditModelClient({
      getModelConfig: () => ({ ...MODEL_CONFIG, apiKey: '' }),
      fetchFn,
    });
    await tokenProxyClient.judgeRelation(judgeInput());
    const proxyHeaders = fetchFn.mock.calls[0][1]?.headers as Record<string, string>;
    expect(proxyHeaders.Authorization).toBeUndefined();
    expect(proxyHeaders['Content-Type']).toBe('application/json');

    fetchFn.mockClear();
    const keyClient = new KnowledgeAuditModelClient({
      getModelConfig: () => MODEL_CONFIG,
      fetchFn,
    });
    await keyClient.judgeRelation(judgeInput());
    const keyHeaders = fetchFn.mock.calls[0][1]?.headers as Record<string, string>;
    expect(keyHeaders.Authorization).toBe('Bearer sk-test');
  });

  test('normalizes baseUrl: /v1 gets /chat/completions appended, /chat/completions stays unchanged', async () => {
    const fetchFn = okFetch();
    const v1Client = new KnowledgeAuditModelClient({
      getModelConfig: () => ({ ...MODEL_CONFIG, baseUrl: 'http://model.local/v1/' }),
      fetchFn,
    });
    await v1Client.judgeRelation(judgeInput());
    expect(fetchFn.mock.calls[0][0]).toBe('http://model.local/v1/chat/completions');

    fetchFn.mockClear();
    const directClient = new KnowledgeAuditModelClient({
      getModelConfig: () => ({ ...MODEL_CONFIG, baseUrl: 'http://model.local/v1/chat/completions' }),
      fetchFn,
    });
    await directClient.judgeRelation(judgeInput());
    expect(fetchFn.mock.calls[0][0]).toBe('http://model.local/v1/chat/completions');

    fetchFn.mockClear();
    const bareClient = new KnowledgeAuditModelClient({
      getModelConfig: () => ({ ...MODEL_CONFIG, baseUrl: 'http://model.local' }),
      fetchFn,
    });
    await bareClient.judgeRelation(judgeInput());
    expect(fetchFn.mock.calls[0][0]).toBe('http://model.local/v1/chat/completions');
  });

  test('posts a strict non-streaming JSON body with system and user messages', async () => {
    const fetchFn = okFetch();
    const client = new KnowledgeAuditModelClient({
      getModelConfig: () => MODEL_CONFIG,
      fetchFn,
    });
    const verdict = await client.judgeRelation(judgeInput());
    expect(verdict?.relationType).toBe(Relation.Contradicts);
    const body = requestBodyOf(fetchFn);
    expect(body).toMatchObject({
      model: 'test-model',
      stream: false,
      temperature: 0,
      max_tokens: 512,
      enable_thinking: false,
    });
    const messages = body.messages as Array<{ role: string; content: string }>;
    expect(messages).toHaveLength(2);
    expect(messages[0].role).toBe('system');
    expect(messages[1].role).toBe('user');
    // §10.4：用户消息只含事实与证据摘录，绝不含整篇文档
    expect(messages[1].content).toContain('网关配置-v2.docx');
    expect(messages[1].content).toContain('30 秒');
    expect(messages[1].content).toContain('2026-01-01');
  });

  test('caps evidence excerpts at ≤300 chars and max 3 per side', async () => {
    const fetchFn = okFetch();
    const client = new KnowledgeAuditModelClient({
      getModelConfig: () => MODEL_CONFIG,
      fetchFn,
    });
    const input: ModelJudgeInput = {
      left: side({
        evidenceTexts: ['a'.repeat(1_000), 'b'.repeat(1_000), 'c'.repeat(1_000), 'd'.repeat(1_000)],
      }),
      right: side(),
    };
    await client.judgeRelation(input);
    const body = requestBodyOf(fetchFn);
    const userContent = (body.messages as Array<{ role: string; content: string }>)[1].content;
    // 单条证据截到 300 字符
    expect(userContent).toContain('a'.repeat(300));
    expect(userContent).not.toContain('a'.repeat(301));
    // 只保留前 3 条（第 4 条被丢弃）
    expect(userContent).toContain('c'.repeat(300));
    expect(userContent).not.toContain('d'.repeat(300));
  });

  test('caps the total user message at 6000 chars (truncates the overflow)', async () => {
    const fetchFn = okFetch();
    const client = new KnowledgeAuditModelClient({
      getModelConfig: () => MODEL_CONFIG,
      fetchFn,
    });
    const input: ModelJudgeInput = {
      left: side({ value: 'x'.repeat(9_000) }),
      right: side(),
    };
    await client.judgeRelation(input);
    const body = requestBodyOf(fetchFn);
    const userContent = (body.messages as Array<{ role: string; content: string }>)[1].content;
    expect(userContent.length).toBeLessThanOrEqual(6_000);
    // 超长内容被硬截断，绝不整篇发送
    expect(userContent).not.toContain('x'.repeat(6_500));
  });

  test('accepts a bare JSON body without the chat-completions envelope', async () => {
    const fetchFn = vi.fn(
      async (_url: RequestInfo | URL, _init?: RequestInit): Promise<Response> =>
        new Response(JSON.stringify(VALID_VERDICT_JSON), { status: 200 }),
    );
    const client = new KnowledgeAuditModelClient({
      getModelConfig: () => MODEL_CONFIG,
      fetchFn,
    });
    const verdict = await client.judgeRelation(judgeInput());
    expect(verdict?.relationType).toBe(Relation.Contradicts);
    expect(verdict?.recommendation).toBe(Recommendation.RequestConfirmation);
  });
});

// ---------------------------------------------------------------------------
// judgeRelations（批量）
// ---------------------------------------------------------------------------

describe('KnowledgeAuditModelClient.judgeRelations', () => {
  /** 批量响应的合法正文：每组一个元素，index 与组序号对应。 */
  const batchContent = (indices: number[]): string =>
    JSON.stringify({ results: indices.map((index) => ({ index, ...VALID_VERDICT_JSON })) });

  /** 从请求体用户消息里数出组数（`【组 n】` 标记）。 */
  const groupCountOf = (init?: RequestInit): number => {
    const body = JSON.parse(init?.body as string) as {
      messages: Array<{ content: string }>;
    };
    return (body.messages[1].content.match(/【组 /g) ?? []).length;
  };

  test('returns an empty array without calling fetch when there are no inputs', async () => {
    const fetchFn = okFetch();
    const client = new KnowledgeAuditModelClient({ getModelConfig: () => MODEL_CONFIG, fetchFn });
    await expect(client.judgeRelations([])).resolves.toEqual([]);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  test('delegates a single input to the single-pair request', async () => {
    const fetchFn = okFetch();
    const client = new KnowledgeAuditModelClient({ getModelConfig: () => MODEL_CONFIG, fetchFn });
    const verdicts = await client.judgeRelations([judgeInput()]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    // 单对仍走单对请求（max_tokens 512、扁平结果）。
    expect(requestBodyOf(fetchFn).max_tokens).toBe(512);
    expect(verdicts).toHaveLength(1);
    expect(verdicts[0]?.relationType).toBe(Relation.Contradicts);
  });

  test('batches multiple pairs into one request and aligns results by index', async () => {
    const fetchFn = vi.fn(
      async (_url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const groups = groupCountOf(init);
        return chatCompletionsResponse(batchContent(Array.from({ length: groups }, (_, i) => i)));
      },
    );
    const client = new KnowledgeAuditModelClient({ getModelConfig: () => MODEL_CONFIG, fetchFn });
    const verdicts = await client.judgeRelations([judgeInput(), judgeInput(), judgeInput()]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(verdicts).toHaveLength(3);
    expect(verdicts.every((verdict) => verdict?.relationType === Relation.Contradicts)).toBe(true);
  });

  test('keeps missing, out-of-range and duplicate indices as null', async () => {
    const fetchFn = vi.fn(
      async (_url: RequestInfo | URL, _init?: RequestInit): Promise<Response> =>
        chatCompletionsResponse(JSON.stringify({
          results: [
            { index: 1, ...VALID_VERDICT_JSON },
            { index: 1, ...VALID_VERDICT_JSON }, // 重复 → 忽略
            { index: 9, ...VALID_VERDICT_JSON }, // 越界 → 忽略
          ],
        })),
    );
    const client = new KnowledgeAuditModelClient({ getModelConfig: () => MODEL_CONFIG, fetchFn });
    const verdicts = await client.judgeRelations([judgeInput(), judgeInput(), judgeInput()]);
    expect(verdicts[0]).toBeNull();
    expect(verdicts[1]?.relationType).toBe(Relation.Contradicts);
    expect(verdicts[2]).toBeNull();
  });

  test('returns all nulls when the batch response is unparsable', async () => {
    const fetchFn = vi.fn(
      async (_url: RequestInfo | URL, _init?: RequestInit): Promise<Response> =>
        chatCompletionsResponse('这不是 JSON'),
    );
    const client = new KnowledgeAuditModelClient({ getModelConfig: () => MODEL_CONFIG, fetchFn });
    await expect(client.judgeRelations([judgeInput(), judgeInput()])).resolves.toEqual([null, null]);
  });

  test('splits pairs into batches of at most 5 and runs them with bounded concurrency', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const groupCounts: number[] = [];
    const fetchFn = vi.fn(
      async (_url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const groups = groupCountOf(init);
        groupCounts.push(groups);
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          await new Promise((resolve) => setTimeout(resolve, 5));
          return chatCompletionsResponse(batchContent(Array.from({ length: groups }, (_, i) => i)));
        } finally {
          inFlight -= 1;
        }
      },
    );
    const client = new KnowledgeAuditModelClient({ getModelConfig: () => MODEL_CONFIG, fetchFn });
    const inputs = Array.from({ length: 20 }, () => judgeInput());
    const verdicts = await client.judgeRelations(inputs);

    expect(verdicts).toHaveLength(20);
    expect(verdicts.every((verdict) => verdict?.relationType === Relation.Contradicts)).toBe(true);
    expect(fetchFn).toHaveBeenCalledTimes(4);
    expect(groupCounts).toEqual([5, 5, 5, 5]);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(4);
  });
});
