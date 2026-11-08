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
  new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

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
    });
    const result = await client.extract(doc('网关接口超时时间设定为 60 秒'));
    expect(result?.claims).toHaveLength(1);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  test('returns null on HTTP 429 with a single fetch call (no retry) and no apiKey leak in logs', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchFn = vi.fn(
      async (_url: RequestInfo | URL, _init?: RequestInit): Promise<Response> =>
        new Response('rate limited', { status: 429 }),
    );
    const client = new KnowledgeExtractionModelClient({
      getModelConfig: () => MODEL_CONFIG,
      fetchFn,
    });
    await expect(client.extract(doc('网关接口超时时间设定为 60 秒'))).resolves.toBeNull();
    expect(fetchFn).toHaveBeenCalledTimes(1);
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
});
