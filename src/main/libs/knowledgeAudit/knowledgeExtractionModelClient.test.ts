import { describe, expect, test, vi } from 'vitest';

import {
  type LocalParsedDocument,
} from '../../../shared/knowledgeAudit/constants';
import {
  KnowledgeExtractionModelClient,
  parseModelExtractionResponse,
  selectWindows,
} from './knowledgeExtractionModelClient';

// ---------------------------------------------------------------------------
// 夹具（mock fetch，无真实网络）
// ---------------------------------------------------------------------------

const doc = (text: string, overrides: Partial<LocalParsedDocument> = {}): LocalParsedDocument => ({
  fileId: 'file-1',
  filePath: '/tmp/gateway.md',
  fileName: 'gateway.md',
  fileHash: 'hash',
  extension: 'md',
  mimeType: 'text/markdown',
  text,
  sections: [],
  tables: [],
  parseCoverage: 1,
  warnings: [],
  ...overrides,
});

const VALID_EXTRACTION_JSON = {
  summary: '网关接口超时时间配置。',
  keywords: ['网关接口', '超时时间'],
  entities: [{ name: '网关接口', type: 'system' }],
  claims: [
    {
      subject: '网关接口',
      predicate: '超时时间',
      value: 60,
      unit: '秒',
      scope: ['生产环境'],
      effective_from: '2026-01-01',
      polarity: 'positive',
      confidence: 0.9,
      evidence: ['网关接口超时时间设定为 60 秒'],
    },
  ],
};

const chatCompletionsResponse = (content: string): Response =>
  new Response(
    JSON.stringify({
      choices: [{ finish_reason: 'stop', index: 0, message: { role: 'assistant', content } }],
      usage: { completion_tokens: 42 },
    }),
    {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    },
  );

const MODEL_CONFIG = {
  baseUrl: 'http://model.local',
  apiKey: 'sk-test',
  model: 'test-model',
};

const okFetch = () =>
  vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit): Promise<Response> =>
    chatCompletionsResponse(JSON.stringify(VALID_EXTRACTION_JSON)));

const hangUntilAbort = (_url: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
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
// parseModelExtractionResponse（纯函数）
// ---------------------------------------------------------------------------

describe('parseModelExtractionResponse', () => {
  test('maps a valid JSON object and binds evidence to document offsets', () => {
    const document = doc('# 网关\n\n网关接口超时时间设定为 60 秒，仅适用于生产环境。');
    const result = parseModelExtractionResponse(JSON.stringify(VALID_EXTRACTION_JSON), document);

    expect(result?.summary).toBe('网关接口超时时间配置。');
    expect(result?.keywords).toEqual(['网关接口', '超时时间']);
    expect(result?.entities).toEqual([{ name: '网关接口', type: 'system' }]);
    expect(result?.claims).toHaveLength(1);
    const claim = result!.claims[0];
    expect(claim.subject).toBe('网关接口');
    expect(claim.value).toBe(60);
    expect(claim.unit).toBe('秒');
    expect(claim.effectiveFrom).toBe('2026-01-01');
    expect(claim.evidence).toHaveLength(1);
    expect(claim.evidence[0].startOffset).toBe(document.text.indexOf('网关接口超时时间设定为 60 秒'));
  });

  test('parses JSON inside a ```json fence and after thinking prose', () => {
    const document = doc('网关接口超时时间设定为 60 秒');
    const raw = [
      '先看正文，主体是网关接口。',
      '```json',
      JSON.stringify(VALID_EXTRACTION_JSON),
      '```',
    ].join('\n');
    const result = parseModelExtractionResponse(raw, document);
    expect(result?.claims).toHaveLength(1);
  });

  test('ignores a <think> block (even one containing braces) before the JSON', () => {
    const document = doc('网关接口超时时间设定为 60 秒');
    const raw = [
      '<think>先想想 {"draft": true} 再输出结论</think>',
      JSON.stringify(VALID_EXTRACTION_JSON),
    ].join('\n');
    const result = parseModelExtractionResponse(raw, document);
    expect(result?.claims).toHaveLength(1);
    expect(result?.summary).toBe('网关接口超时时间配置。');
  });

  test('returns null for invalid JSON or schema violations', () => {
    const document = doc('正文');
    expect(parseModelExtractionResponse('完全不是 JSON', document)).toBeNull();
    expect(
      parseModelExtractionResponse('{"claims": [{"subject": "a"}]}', document),
    ).toBeNull();
    // 未闭合的截断响应
    expect(parseModelExtractionResponse('{"summary": "x"', document)).toBeNull();
  });

  test('accepts explicit nulls for omitted optional fields (2026-11-09 model shape regression)', () => {
    // deepseek-v4.1-flash 实测输出：可选字段写成显式 null 而不是省略。
    // 旧 .optional() 校验会整份拒绝，把合法输出误判成 unparsable 并降级规则（0 facts）。
    const document = doc('# X项目报价\n\nX项目初始报价为120万元\n\n经与客户协商，最终成交价为110万元');
    const raw = JSON.stringify({
      summary: 'X项目初始报价120万元，经协商最终成交价110万元。',
      keywords: ['X项目', '报价', '成交价', '协商'],
      entities: [{ name: 'X项目', type: '项目' }],
      claims: [
        {
          subject: 'X项目',
          predicate: '初始报价',
          value: 120,
          unit: '万元',
          effective_from: null,
          effective_to: null,
          polarity: 'positive',
          confidence: 0.95,
          evidence: ['X项目初始报价为120万元'],
        },
        {
          subject: 'X项目',
          predicate: '最终成交价',
          value: 110,
          unit: null,
          scope: null,
          effective_from: null,
          effective_to: null,
          polarity: 'positive',
          confidence: 0.95,
          evidence: ['经与客户协商，最终成交价为110万元'],
        },
      ],
    });
    const result = parseModelExtractionResponse(raw, document);
    expect(result).not.toBeNull();
    expect(result!.claims).toHaveLength(2);
    expect(result!.claims[0].value).toBe(120);
    expect(result!.claims[0].unit).toBe('万元');
    expect(result!.claims[0].effectiveFrom).toBeUndefined();
    expect(result!.claims[1].unit).toBeUndefined();
    expect(result!.claims[1].scope).toBeUndefined();
    expect(result!.claims[1].polarity).toBe('positive');
  });

  test('drops claims with no evidence or missing subject/predicate', () => {
    const document = doc('正文只有一句话。');
    const result = parseModelExtractionResponse(
      JSON.stringify({
        claims: [
          { subject: 'A', predicate: 'P', evidence: [] },
          { subject: '', predicate: 'P', evidence: ['正文'] },
          { subject: 'B', predicate: 'Q', evidence: ['正文只有一句话。'] },
        ],
      }),
      document,
    );
    expect(result?.claims).toHaveLength(1);
    expect(result?.claims[0].subject).toBe('B');
  });

  test('maps normalized_value into the claim for cross-document value comparison', () => {
    const document = doc('生产环境接口超时时间为 60 秒');
    const result = parseModelExtractionResponse(
      JSON.stringify({
        claims: [{
          subject: '接口',
          predicate: '超时时间',
          value: 60,
          unit: '秒',
          normalized_value: 60,
          evidence: ['生产环境接口超时时间为 60 秒'],
        }],
      }),
      document,
    );
    expect(result?.claims[0].normalizedValue).toBe(60);
  });

  test('keeps a claim while omitting offsets when evidence is not verbatim in the document', () => {
    const document = doc('正文没有这句摘录。');
    const result = parseModelExtractionResponse(
      JSON.stringify({
        claims: [{ subject: 'A', predicate: 'P', evidence: ['模型改写的摘录'] }],
      }),
      document,
    );
    expect(result?.claims[0].evidence[0].startOffset).toBeUndefined();
    expect(result?.claims[0].evidence[0].text).toBe('模型改写的摘录');
  });
});

// ---------------------------------------------------------------------------
// selectWindows（纯函数）
// ---------------------------------------------------------------------------

describe('selectWindows', () => {
  test('returns no windows for empty text', () => {
    expect(selectWindows('')).toEqual([]);
  });

  test('caps windows and total input chars', () => {
    // 12 段各 ~2200 字符，超过窗口数与字符预算时被截断。
    const paragraph = '测试内容'.repeat(550);
    const text = Array.from({ length: 12 }, () => paragraph).join('\n\n');
    const windows = selectWindows(text);
    expect(windows.length).toBeLessThanOrEqual(6);
    const total = windows.reduce((sum, window) => sum + window.text.length, 0);
    expect(total).toBeLessThanOrEqual(12_000);
  });
});

// ---------------------------------------------------------------------------
// KnowledgeExtractionModelClient
// ---------------------------------------------------------------------------

describe('KnowledgeExtractionModelClient', () => {
  test('returns null without calling fetch when config is null', async () => {
    const fetchFn = vi.fn(okFetch());
    const client = new KnowledgeExtractionModelClient({ getModelConfig: () => null, fetchFn });
    await expect(client.extract(doc('网关接口超时时间设定为 60 秒'))).resolves.toBeNull();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  test('returns null for an empty document without calling fetch', async () => {
    const fetchFn = vi.fn(okFetch());
    const client = new KnowledgeExtractionModelClient({
      getModelConfig: () => MODEL_CONFIG,
      fetchFn,
    });
    await expect(client.extract(doc('   '))).resolves.toBeNull();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  test('retries once after a timeout and returns the parsed result', async () => {
    let call = 0;
    const fetchFn = vi.fn(async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      call++;
      if (call === 1) return hangUntilAbort(url, init);
      return chatCompletionsResponse(JSON.stringify(VALID_EXTRACTION_JSON));
    });
    const client = new KnowledgeExtractionModelClient({
      getModelConfig: () => MODEL_CONFIG,
      fetchFn,
      timeoutMs: 50,
      sleep: async () => {},
    });
    const result = await client.extract(doc('网关接口超时时间设定为 60 秒'));
    expect(result?.claims).toHaveLength(1);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  test('retries an HTTP 429 with backoff and returns null on exhaustion, without leaking the apiKey', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchFn = vi.fn(
      async (_url: RequestInfo | URL, _init?: RequestInit): Promise<Response> =>
        new Response('rate limited', { status: 429 }),
    );
    const client = new KnowledgeExtractionModelClient({
      getModelConfig: () => MODEL_CONFIG,
      fetchFn,
      sleep: async () => {},
    });
    await expect(client.extract(doc('网关接口超时时间设定为 60 秒'))).resolves.toBeNull();
    // 429 属瞬时错误：默认重试一次（共 2 次），仍失败 → null。
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(warnSpy.mock.calls.flat().join(' ')).not.toContain('sk-test');
    warnSpy.mockRestore();
  });

  test('omits Authorization header when apiKey is empty and sends it when set', async () => {
    const fetchFn = okFetch();
    const proxyClient = new KnowledgeExtractionModelClient({
      getModelConfig: () => ({ ...MODEL_CONFIG, apiKey: '' }),
      fetchFn,
    });
    await proxyClient.extract(doc('网关接口超时时间设定为 60 秒'));
    const proxyHeaders = fetchFn.mock.calls[0][1]?.headers as Record<string, string>;
    expect(proxyHeaders.Authorization).toBeUndefined();

    fetchFn.mockClear();
    const keyClient = new KnowledgeExtractionModelClient({
      getModelConfig: () => MODEL_CONFIG,
      fetchFn,
    });
    await keyClient.extract(doc('网关接口超时时间设定为 60 秒'));
    const keyHeaders = fetchFn.mock.calls[0][1]?.headers as Record<string, string>;
    expect(keyHeaders.Authorization).toBe('Bearer sk-test');
  });

  test('normalizes baseUrl and posts a strict non-streaming JSON body', async () => {
    const fetchFn = okFetch();
    const client = new KnowledgeExtractionModelClient({
      getModelConfig: () => ({ ...MODEL_CONFIG, baseUrl: 'http://model.local/v1/' }),
      fetchFn,
    });
    await client.extract(doc('网关接口超时时间设定为 60 秒'));
    expect(fetchFn.mock.calls[0][0]).toBe('http://model.local/v1/chat/completions');

    const body = requestBodyOf(fetchFn);
    expect(body).toMatchObject({
      model: 'test-model',
      stream: false,
      temperature: 0,
      enable_thinking: false,
    });
    const messages = body.messages as Array<{ role: string; content: string }>;
    expect(messages).toHaveLength(2);
    expect(messages[0].role).toBe('system');
    expect(messages[1].role).toBe('user');
    expect(messages[1].content).toContain('gateway.md');
    expect(messages[1].content).toContain('网关接口超时时间设定为 60 秒');
  });

  test('accepts a bare JSON body without the chat-completions envelope', async () => {
    const fetchFn = vi.fn(
      async (_url: RequestInfo | URL, _init?: RequestInit): Promise<Response> =>
        new Response(JSON.stringify(VALID_EXTRACTION_JSON), { status: 200 }),
    );
    const client = new KnowledgeExtractionModelClient({
      getModelConfig: () => MODEL_CONFIG,
      fetchFn,
    });
    const result = await client.extract(doc('网关接口超时时间设定为 60 秒'));
    expect(result?.claims).toHaveLength(1);
  });

  test('retries an unparsable model response and returns the parsed result on the second attempt', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let call = 0;
    const fetchFn = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit): Promise<Response> => {
      call += 1;
      if (call === 1) return chatCompletionsResponse('抱歉，我无法处理该请求。');
      return chatCompletionsResponse(JSON.stringify(VALID_EXTRACTION_JSON));
    });
    const client = new KnowledgeExtractionModelClient({ getModelConfig: () => MODEL_CONFIG, fetchFn, sleep: async () => {} });
    const result = await client.extract(doc('网关接口超时时间设定为 60 秒'));
    expect(result?.claims).toHaveLength(1);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    const warnText = warnSpy.mock.calls.flat().join(' ');
    expect(warnText).toContain('unparsable model response on attempt 1');
    expect(warnText).toContain('envelope=yes');
    expect(warnText).toContain('finishReason=stop');
    warnSpy.mockRestore();
  });

  test('returns null after retries are exhausted on persistent unparsable responses', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchFn = vi.fn(
      async (_url: RequestInfo | URL, _init?: RequestInit): Promise<Response> =>
        chatCompletionsResponse('完全不是 JSON 的模型输出'),
    );
    const client = new KnowledgeExtractionModelClient({ getModelConfig: () => MODEL_CONFIG, fetchFn, sleep: async () => {} });
    await expect(client.extract(doc('网关接口超时时间设定为 60 秒'))).resolves.toBeNull();
    expect(fetchFn).toHaveBeenCalledTimes(2);
    const warnText = warnSpy.mock.calls.flat().join(' ');
    expect(warnText).toContain('extraction failed after 2 attempts');
    warnSpy.mockRestore();
  });

  test('treats a 200 error envelope as unparsable instead of a zero-claim model result', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchFn = vi.fn(
      async (_url: RequestInfo | URL, _init?: RequestInit): Promise<Response> =>
        new Response(JSON.stringify({ error: { message: 'upstream busy' } }), { status: 200 }),
    );
    const client = new KnowledgeExtractionModelClient({ getModelConfig: () => MODEL_CONFIG, fetchFn, sleep: async () => {} });
    await expect(client.extract(doc('网关接口超时时间设定为 60 秒'))).resolves.toBeNull();
    expect(fetchFn).toHaveBeenCalledTimes(2);
    const warnText = warnSpy.mock.calls.flat().join(' ');
    expect(warnText).toContain('errorField=yes');
    warnSpy.mockRestore();
  });

  test('never dumps raw response content unless KNOWLEDGE_AUDIT_DEBUG_RAW is set', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const secret = '内部诊断内容不得进入日志';
    const fetchFn = vi.fn(
      async (_url: RequestInfo | URL, _init?: RequestInit): Promise<Response> =>
        chatCompletionsResponse(secret),
    );
    const client = new KnowledgeExtractionModelClient({ getModelConfig: () => MODEL_CONFIG, fetchFn, sleep: async () => {} });
    await expect(client.extract(doc('网关接口超时时间设定为 60 秒'))).resolves.toBeNull();
    expect(warnSpy.mock.calls.flat().join(' ')).not.toContain(secret);
    expect(errorSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
    errorSpy.mockRestore();
  });
});
