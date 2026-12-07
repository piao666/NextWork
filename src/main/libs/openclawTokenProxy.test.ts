import { PassThrough } from 'node:stream';

import http from 'http';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { AuthRefreshOutcome } from '../../shared/auth/constants';

vi.mock('electron', () => ({
  net: { fetch: vi.fn() },
}));

import { net } from 'electron';

import {
  __openClawTokenProxyTestUtils,
  consumeRecentOpenClawTokenProxyQuotaError,
} from './openclawTokenProxy';

const testUtils = __openClawTokenProxyTestUtils;

afterEach(() => {
  // 超时相关用例会用假定时器；每个用例结束后恢复，避免污染后面的用例。
  vi.useRealTimers();
  vi.mocked(net.fetch).mockReset();
});

beforeEach(() => {
  consumeRecentOpenClawTokenProxyQuotaError();
  // 「endpoint 已关闭」的证据只读不消费，没有消费式出口，只能显式清场。
  testUtils.clearRecentEndpointClosedErrorForTest();
});

test('refreshes LobsterAI credentials for authorization failures', () => {
  expect(testUtils.shouldRefreshLobsterAIToken(401)).toBe(true);
  expect(testUtils.shouldRefreshLobsterAIToken(403)).toBe(true);
});

test('turns only transient refresh failures into temporary service errors', () => {
  expect(testUtils.isTemporaryAuthRefreshFailure({
    outcome: AuthRefreshOutcome.TransientFailure,
  })).toBe(true);
  expect(testUtils.isTemporaryAuthRefreshFailure({
    outcome: AuthRefreshOutcome.TerminalFailure,
  })).toBe(false);
});

test('retries an upstream connect failure once', async () => {
  const connectError = Object.assign(new Error('fetch failed'), {
    cause: Object.assign(new Error('connect timeout'), { code: 'UND_ERR_CONNECT_TIMEOUT' }),
  });
  const request = vi.fn()
    .mockRejectedValueOnce(connectError)
    .mockResolvedValueOnce('ok');

  await expect(testUtils.retryTransientUpstreamRequest(request)).resolves.toBe('ok');
  expect(request).toHaveBeenCalledTimes(2);
});

test('does not retry a connection reset that may have reached the upstream', async () => {
  const resetError = Object.assign(new Error('socket reset'), { code: 'ECONNRESET' });
  const request = vi.fn().mockRejectedValue(resetError);

  await expect(testUtils.retryTransientUpstreamRequest(request)).rejects.toBe(resetError);
  expect(request).toHaveBeenCalledTimes(1);
  expect(testUtils.isTransientUpstreamConnectError(resetError)).toBe(false);
});

test('recognizes Chromium connect errors reported only in the message', () => {
  const chromiumError = new Error('net::ERR_NAME_NOT_RESOLVED');

  expect(testUtils.isTransientUpstreamConnectError(chromiumError)).toBe(true);
  expect(testUtils.getTransportErrorCode(chromiumError)).toBe('ERR_NAME_NOT_RESOLVED');
});

test('recognizes the sleep/wake disconnect codes', () => {
  // 机器睡眠唤醒后网卡还没回来时，Chromium 在任何 TCP/TLS 之前就判「断网」，
  // 报出的正是这两个码 —— 比 NAME_NOT_RESOLVED 更贴「本机断网」这个事实。
  // 2026-10-19 客户诊断包 992153c9：原先两个码都不在名单里，于是既不重试、
  // 状态码又落 502，getTransportErrorCode 也取不到码，下游只剩一个裸 502 可判。
  for (const code of ['ERR_INTERNET_DISCONNECTED', 'ERR_NETWORK_CHANGED']) {
    const err = new Error(`net::${code}`);
    expect(testUtils.isTransientUpstreamConnectError(err)).toBe(true);
    expect(testUtils.getTransportErrorCode(err)).toBe(code);
  }
});

type MockProxyResponse = {
  write: ReturnType<typeof vi.fn>;
  end: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
  emitClose: () => void;
  destroyed: boolean;
  writableEnded: boolean;
  writableFinished: boolean;
};

function createMockProxyResponse(): MockProxyResponse {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const res: MockProxyResponse = {
    write: vi.fn(),
    end: vi.fn(() => {
      res.writableEnded = true;
      res.writableFinished = true;
    }),
    destroy: vi.fn(() => {
      res.destroyed = true;
      for (const listener of listeners.get('close') ?? []) {
        listener();
      }
    }),
    on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
      const eventListeners = listeners.get(event) ?? [];
      eventListeners.push(listener);
      listeners.set(event, eventListeners);
      return res;
    }),
    emitClose: () => {
      res.destroyed = true;
      for (const listener of listeners.get('close') ?? []) {
        listener();
      }
    },
    destroyed: false,
    writableEnded: false,
    writableFinished: false,
  };
  return res;
}

function asServerResponse(res: MockProxyResponse): http.ServerResponse {
  return res as unknown as http.ServerResponse;
}

function flushStreamEvents(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

test('extracts LobsterAI monthly quota error from proxy SSE packet', () => {
  const packet = [
    'event: error',
    'data: {"type":"error","error":{"type":"proxy_error","message":"本月积分已用完","code":40202}}',
  ].join('\n');

  expect(testUtils.extractQuotaErrorFromProxySSEPacket(packet)).toEqual({
    message: '本月积分已用完',
    code: 40202,
  });
});

test('ignores generic HTTP 402 without LobsterAI quota code or message', () => {
  const packet = [
    'event: error',
    'data: {"error":{"message":"Request failed with status 402"}}',
  ].join('\n');

  expect(testUtils.extractQuotaErrorFromProxySSEPacket(packet)).toBeNull();
});

// 预扣费拒付必须**单独开一条门**才留得住：上游那句话（「预扣费额度失败, 用户剩余额度:
// ¥x, 需要预扣费额度: ¥y」）一个 isLobsterAIQuotaExhaustedError 的 pattern 都不命中 ——
// 「额度」后面跟的是「失败」和冒号，不是「不足」。上游带不带 4020x 业务码并不稳定，
// 所以下面三条分别钉住：有码、无码、以及余额为 0 时不许标面别。
test('captures a pre-deduction refusal that carries no 4020x code', () => {
  const packet = [
    'event: error',
    'data: {"error":{"message":"预扣费额度失败, 用户剩余额度: ¥0.250996, 需要预扣费额度: ¥0.255785"}}',
  ].join('\n');

  expect(testUtils.extractQuotaErrorFromProxySSEPacket(packet)).toEqual({
    message: '预扣费额度失败, 用户剩余额度: ¥0.250996, 需要预扣费额度: ¥0.255785',
    preDeductionShortOfBalance: true,
  });
});

test('captures the pre-deduction face together with the 4020x code', () => {
  const packet = [
    'event: error',
    'data: {"error":{"message":"预扣费额度失败, 用户剩余额度: ¥0.048022, 需要预扣费额度: ¥0.116437","code":40201}}',
  ].join('\n');

  expect(testUtils.extractQuotaErrorFromProxySSEPacket(packet)).toEqual({
    message: '预扣费额度失败, 用户剩余额度: ¥0.048022, 需要预扣费额度: ¥0.116437',
    code: 40201,
    preDeductionShortOfBalance: true,
  });
});

test('an empty balance stays on the plain quota face (switching models cannot help)', () => {
  // 上游对「真没钱」回的是同一段话术。判据是两个金额的**数值比较**，认字样就会把
  // 「该充值」说成「该换模型」—— 而余额 0 时换成便宜档照样跑不动。
  const packet = [
    'event: error',
    'data: {"error":{"message":"预扣费额度失败, 用户剩余额度: ¥0.000000, 需要预扣费额度: ¥0.116437","code":40201}}',
  ].join('\n');

  expect(testUtils.extractQuotaErrorFromProxySSEPacket(packet)).toEqual({
    message: '预扣费额度失败, 用户剩余额度: ¥0.000000, 需要预扣费额度: ¥0.116437',
    code: 40201,
  });
});

test('scans split SSE chunks and stores a recent quota error', () => {
  const now = 1_000;
  let buffer = testUtils.scanProxySSEBufferForQuotaError(
    'event: error\ndata: {"type":"error","error":{"message":"本月',
    now,
  );

  buffer = testUtils.scanProxySSEBufferForQuotaError(
    `${buffer}积分已用完","code":40202}}\n\n`,
    now + 1,
  );

  expect(buffer).toBe('');
  expect(consumeRecentOpenClawTokenProxyQuotaError(now + 2)).toEqual({
    message: '本月积分已用完',
    code: 40202,
    capturedAt: now + 1,
  });
});

test('expires stale remembered quota errors', () => {
  const capturedAt = 1_000;
  testUtils.rememberQuotaError({ message: '本月积分已用完', code: 40202 }, capturedAt);

  // 超过 TTL 才作废——TTL 内那条由上面扫描 SSE 的用例覆盖。
  expect(
    consumeRecentOpenClawTokenProxyQuotaError(capturedAt + testUtils.RECENT_QUOTA_ERROR_TTL_MS + 1),
  ).toBeNull();
});

// 上游把模型的 endpoint 关掉（2026-11-05 客户机诊断包 058d3126，定时任务「菜品学习」）。
// 这条证据是**只读不消费**的：会话归类翻案与定时任务换模型闸在同一轮里各读一次，
// consume 语义会让后到的那处读空、说出另一句判词。所以这里只测 peek 与窗口。
test('records an upstream "endpoint closed" rejection as evidence', () => {
  testUtils.clearRecentEndpointClosedErrorForTest();
  const now = 1_700_000_000_000;
  // 现场原文（proxy 日志 15:00:01 status=400 bytes=247）。
  const body = Buffer.from(
    '{"error":{"message":"The request targeted an endpoint that is currently closed or '
    + 'temporarily unavailable. Request id: 0217938620","type":"Bad Request","param":"",'
    + '"code":"InvalidEndpoint.ClosedEndpoint"}}',
    'utf8',
  );

  expect(testUtils.peekFreshOpenClawTokenProxyEndpointClosedError(now)).toBeNull();
  testUtils.scanProxyBodyForEndpointClosed(body, now);

  const recorded = testUtils.peekFreshOpenClawTokenProxyEndpointClosedError(now);
  expect(recorded?.capturedAt).toBe(now);
  expect(recorded?.message).toContain('InvalidEndpoint.ClosedEndpoint');
  // 只读不消费：连读两次都要拿得到。
  expect(testUtils.peekFreshOpenClawTokenProxyEndpointClosedError(now + 1)).not.toBeNull();
});

test('does not record unrelated upstream bodies as "endpoint closed"', () => {
  testUtils.clearRecentEndpointClosedErrorForTest();
  const now = 1_700_000_000_000;

  // 引擎自己合成的 schema 模板：这是**下游**产物，不能当上游判词再记一遍。
  testUtils.scanProxyBodyForEndpointClosed(
    Buffer.from('{"error":{"message":"provider rejected the request schema or tool payload."}}'),
    now,
  );
  // 同族的 400，但说的是参数错，不是端点关。
  testUtils.scanProxyBodyForEndpointClosed(
    Buffer.from('{"error":{"message":"InvalidParameter: temperature out of range"}}'),
    now,
  );
  expect(testUtils.peekFreshOpenClawTokenProxyEndpointClosedError(now)).toBeNull();
});

test('expires stale "endpoint closed" evidence', () => {
  testUtils.clearRecentEndpointClosedErrorForTest();
  const capturedAt = 1_700_000_000_000;
  testUtils.scanProxyBodyForEndpointClosed(
    Buffer.from('{"error":{"code":"InvalidEndpoint.ClosedEndpoint"}}'),
    capturedAt,
  );

  // 窗口内还能读到（与 quota 同档：RECENT_QUOTA_ERROR_TTL_MS）。
  expect(
    testUtils.peekFreshOpenClawTokenProxyEndpointClosedError(
      capturedAt + testUtils.ENDPOINT_CLOSED_FRESHNESS_MS,
    ),
  ).not.toBeNull();
  // 超窗即作废 —— 这一条防的是「十几分钟前的 400 把后来的真参数错翻案成模型不可用」。
  expect(
    testUtils.peekFreshOpenClawTokenProxyEndpointClosedError(
      capturedAt + testUtils.ENDPOINT_CLOSED_FRESHNESS_MS + 1,
    ),
  ).toBeNull();
});

test('hydrates missing Gemini package model tool call thought signatures', () => {
  const requestBody = {
    model: 'gemini-3.5-flash-YoudaoInner',
    messages: [
      {
        role: 'assistant',
        tool_calls: [
          {
            id: 'call_memory',
            type: 'function',
            function: {
              name: 'memory_search',
              arguments: '{"query":"福利公告"}',
            },
          },
        ],
      },
    ],
  };

  expect(testUtils.hydrateGeminiToolCallThoughtSignatures(requestBody)).toBe(true);
  expect((requestBody.messages[0].tool_calls[0] as Record<string, unknown>).extra_content).toEqual({
    google: {
      thought_signature: 'skip_thought_signature_validator',
    },
  });
  expect(requestBody.messages[0].tool_calls[0].function.extra_content).toEqual({
    google: {
      thought_signature: 'skip_thought_signature_validator',
    },
  });
  expect(requestBody.messages[0].tool_calls[0].function.thought_signature).toBe(
    'skip_thought_signature_validator',
  );
});

test('mirrors existing Gemini package model tool call thought signatures into function fields', () => {
  const requestBody = {
    model: 'gemini-3.5-flash-YoudaoInner',
    messages: [
      {
        role: 'assistant',
        tool_calls: [
          {
            id: 'call_memory',
            type: 'function',
            extra_content: {
              google: {
                thought_signature: 'existing-signature',
              },
            },
            function: {
              name: 'memory_search',
              arguments: '{}',
            },
          },
        ],
      },
    ],
  };

  expect(testUtils.hydrateGeminiToolCallThoughtSignatures(requestBody)).toBe(true);
  expect(requestBody.messages[0].tool_calls[0].extra_content).toEqual({
    google: {
      thought_signature: 'existing-signature',
    },
  });
  expect(requestBody.messages[0].tool_calls[0].function.extra_content).toEqual({
    google: {
      thought_signature: 'existing-signature',
    },
  });
  expect(requestBody.messages[0].tool_calls[0].function.thought_signature).toBe('existing-signature');
});

test('keeps fully hydrated Gemini package model tool calls unchanged', () => {
  const requestBody = {
    model: 'gemini-3.5-flash-YoudaoInner',
    messages: [
      {
        role: 'assistant',
        tool_calls: [
          {
            id: 'call_memory',
            type: 'function',
            extra_content: {
              google: {
                thought_signature: 'existing-signature',
              },
            },
            function: {
              name: 'memory_search',
              arguments: '{}',
              extra_content: {
                google: {
                  thought_signature: 'existing-signature',
                },
              },
              thought_signature: 'existing-signature',
            },
          },
        ],
      },
    ],
  };

  expect(testUtils.hydrateGeminiToolCallThoughtSignatures(requestBody)).toBe(false);
});

test('leaves non-Gemini package model request bodies unchanged', () => {
  const requestBody = Buffer.from(JSON.stringify({
    model: 'qwen3.5-plus-YoudaoInner',
    messages: [
      {
        role: 'assistant',
        tool_calls: [
          {
            id: 'call_memory',
            type: 'function',
            function: {
              name: 'memory_search',
              arguments: '{}',
            },
          },
        ],
      },
    ],
  }));

  expect(testUtils.hydrateGeminiChatCompletionsBody(requestBody)).toBe(requestBody);
});

test('extractErrorMessageFromBody returns nested upstream error message', () => {
  const body = Buffer.from(JSON.stringify({
    error: {
      message: 'HTTP 400: <400> InvalidParameter: max_completion_tokens [8192] must be greater than thinking_budget [8192]',
    },
  }));

  expect(testUtils.extractErrorMessageFromBody(body)).toBe(
    'HTTP 400: <400> InvalidParameter: max_completion_tokens [8192] must be greater than thinking_budget [8192]',
  );
});

test('fixThinkingBudgetConstraintInBuffer lowers thinking_budget when it equals max_completion_tokens', () => {
  const body = Buffer.from(JSON.stringify({
    model: 'qwen3.6-flash',
    max_completion_tokens: 8192,
    thinking_budget: 8192,
  }));

  const result = testUtils.fixThinkingBudgetConstraintInBuffer(
    body,
    'HTTP 400: <400> InvalidParameter: max_completion_tokens [8192] must be greater than thinking_budget [8192]',
  );

  expect(result.changed).toBe(true);
  expect(result.adjustedThinkingBudget).toBe(8191);
  expect(JSON.parse(result.body.toString('utf8'))).toMatchObject({
    model: 'qwen3.6-flash',
    max_completion_tokens: 8192,
    thinking_budget: 8191,
  });
});

test('fixThinkingBudgetConstraintInBuffer injects thinking_budget when body omits it (gateway injected budget overshoots max)', () => {
  // 2026-11-12 现场（诊断包 e533d1f0，kimi-k2.6）：请求体只有
  // max_completion_tokens=16384，thinking_budget=32768 是 NewAPI 网关注入的
  // —— 修复必须允许 body 缺字段，缺失即注入 max - 1。
  const body = Buffer.from(JSON.stringify({
    model: 'kimi-k2.6',
    max_completion_tokens: 16384,
    reasoning_effort: 'medium',
  }));

  const result = testUtils.fixThinkingBudgetConstraintInBuffer(
    body,
    '400 <400> ***.***.InvalidParameter: max_completion_tokens [16384] must be greater than thinking_budget [32768]',
  );

  expect(result.changed).toBe(true);
  expect(result.adjustedThinkingBudget).toBe(16383);
  expect(JSON.parse(result.body.toString('utf8'))).toMatchObject({
    model: 'kimi-k2.6',
    max_completion_tokens: 16384,
    thinking_budget: 16383,
  });
});

test('fixThinkingBudgetConstraintInBuffer leaves missing-thinking_budget bodies unchanged when max is 1', () => {
  const body = Buffer.from(JSON.stringify({
    model: 'kimi-k2.6',
    max_completion_tokens: 1,
  }));

  const result = testUtils.fixThinkingBudgetConstraintInBuffer(
    body,
    '400 <400> InvalidParameter: max_completion_tokens [1] must be greater than thinking_budget [32768]',
  );

  expect(result.changed).toBe(false);
});

test('fixThinkingBudgetConstraintInBuffer leaves unrelated errors unchanged', () => {
  const body = Buffer.from(JSON.stringify({
    model: 'qwen3.6-flash',
    max_completion_tokens: 8192,
    thinking_budget: 8192,
  }));

  const result = testUtils.fixThinkingBudgetConstraintInBuffer(
    body,
    'HTTP 400: InvalidParameter: unsupported field',
  );

  expect(result).toEqual({
    changed: false,
    body,
  });
});

// 2026-11-16 现场（报障包 56b96c77，glm-5.3）：引擎按 1M 上下文动态推出的
// max_completion_tokens=888554 撞上游 131072 硬上限，错误文案就是上游原句
// 「Range of max_completion_tokens should be [1, 131072]」。下面用例的报错
// 文案与请求体数值全部照抄实发 dump，保证判词不认错形状。
test('fixMaxCompletionTokensRangeInBuffer clamps to upstream range max (glm-5.3 incident)', () => {
  const body = Buffer.from(JSON.stringify({
    model: 'glm-5.3',
    max_completion_tokens: 888554,
    messages: [{ role: 'user', content: '查询我上周的考勤时长' }],
  }));

  const result = testUtils.fixMaxCompletionTokensRangeInBuffer(
    body,
    '<400> InternalError.Algo.InvalidParameter: Range of max_completion_tokens should be [1, 131072]',
  );

  expect(result.changed).toBe(true);
  expect(result.clampedTo).toBe(131072);
  const parsed = JSON.parse(result.body.toString('utf8')) as Record<string, unknown>;
  expect(parsed.max_completion_tokens).toBe(131072);
  expect('max_tokens' in parsed).toBe(false);
  expect(parsed.model).toBe('glm-5.3');
});

test('fixMaxCompletionTokensRangeInBuffer supports max_tokens field and between wording', () => {
  const body = Buffer.from(JSON.stringify({
    model: 'glm-5.3',
    max_tokens: 900000,
  }));

  const result = testUtils.fixMaxCompletionTokensRangeInBuffer(
    body,
    '400 InvalidParameter: max_completion_tokens must be between 1 and 131072',
  );

  expect(result.changed).toBe(true);
  expect(result.clampedTo).toBe(131072);
  const parsed = JSON.parse(result.body.toString('utf8')) as Record<string, unknown>;
  expect(parsed.max_completion_tokens).toBe(131072);
  expect('max_tokens' in parsed).toBe(false);
});

test('fixMaxCompletionTokensRangeInBuffer lowers thinking_budget when it overshoots the clamped max', () => {
  const body = Buffer.from(JSON.stringify({
    model: 'kimi-k2.6',
    max_completion_tokens: 888554,
    thinking_budget: 200000,
  }));

  const result = testUtils.fixMaxCompletionTokensRangeInBuffer(
    body,
    'Range of max_completion_tokens should be [1, 131072]',
  );

  expect(result.changed).toBe(true);
  const parsed = JSON.parse(result.body.toString('utf8')) as Record<string, unknown>;
  expect(parsed.max_completion_tokens).toBe(131072);
  // 反超新上限的 thinking_budget 一并压到 max − 1，避免下一枪
  // 「must be greater than thinking_budget」再吃一次 400。
  expect(parsed.thinking_budget).toBe(131071);
});

test('fixMaxCompletionTokensRangeInBuffer leaves in-range values unchanged', () => {
  const body = Buffer.from(JSON.stringify({
    model: 'glm-5.3',
    max_completion_tokens: 131072,
  }));

  const result = testUtils.fixMaxCompletionTokensRangeInBuffer(
    body,
    'Range of max_completion_tokens should be [1, 131072]',
  );

  expect(result).toEqual({ changed: false, body });
});

test('fixMaxCompletionTokensRangeInBuffer ignores non-range errors (thinking constraint wording must not match)', () => {
  const body = Buffer.from(JSON.stringify({
    model: 'qwen3.6-flash',
    max_completion_tokens: 8192,
    thinking_budget: 8192,
  }));

  // kimi/qwen 那句「[8192] must be greater than thinking_budget [8192]」不含
  // 逗号区间，range 解析必须认不出来，否则会跟 thinking_budget 修复抢道。
  const result = testUtils.fixMaxCompletionTokensRangeInBuffer(
    body,
    'HTTP 400: <400> InvalidParameter: max_completion_tokens [8192] must be greater than thinking_budget [8192]',
  );

  expect(result).toEqual({ changed: false, body });
});

test('keeps Kimi K3 package payloads byte-for-byte transparent', () => {
  const requestBody = Buffer.from(JSON.stringify({
    model: 'kimi-k3-YoudaoInner',
    reasoning_effort: 'max',
    messages: [
      {
        role: 'assistant',
        reasoning_content: 'private reasoning replay',
        tool_calls: [{
          id: 'call_1',
          type: 'function',
          function: { name: 'read', arguments: '{"path":"README.md"}' },
        }],
      },
      {
        role: 'tool',
        tool_call_id: 'call_1',
        content: 'result',
      },
    ],
  }));

  expect(testUtils.hydrateGeminiChatCompletionsBody(requestBody)).toBe(requestBody);
});

test('adds fixed capability and client version headers without trusting incoming values', () => {
  expect(testUtils.buildUpstreamRequestHeaders(
    'access-token',
    {
      accept: 'text/event-stream',
      'content-type': 'application/json',
      'x-lobsterai-client-capabilities': 'attacker-controlled',
      'x-lobsterai-client-version': '0.0.0',
    },
    '2026.7.23',
  )).toEqual({
    Authorization: 'Bearer access-token',
    Accept: 'text/event-stream',
    'Content-Type': 'application/json',
    'X-LobsterAI-Client-Capabilities': 'kimi-k3-agentic-v1',
    'X-LobsterAI-Client-Version': '2026.7.23',
  });
});

test('classifies SSE packets as terminal only on [DONE], finish_reason, or error payloads', () => {
  const terminalPackets = [
    'data: [DONE]',
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
    'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
    'event: error\ndata: {"message":"quota exhausted"}',
    'data: {"type":"error","error":{"message":"boom"}}',
    'event: message_stop\ndata: {"type":"message_stop"}',
  ];
  for (const packet of terminalPackets) {
    expect(testUtils.isTerminalProxySSEPacket(testUtils.parseProxySSEPacket(packet))).toBe(true);
  }

  const nonTerminalPackets = [
    'data: {"choices":[{"delta":{"content":"hi"},"finish_reason":null}]}',
    'data: {"choices":[{"delta":{"content":"hi"}}]}',
    ': keep-alive comment',
    'data: not-json',
    '',
  ];
  for (const packet of nonTerminalPackets) {
    expect(testUtils.isTerminalProxySSEPacket(testUtils.parseProxySSEPacket(packet))).toBe(false);
  }
});

test('classifies the specific SSE terminal packet kind', () => {
  const cases = [
    ['data: [DONE]', testUtils.ProxySSETerminalKind.Done],
    [
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
      testUtils.ProxySSETerminalKind.FinishReason,
    ],
    [
      'event: message_stop\ndata: {"type":"message_stop"}',
      testUtils.ProxySSETerminalKind.MessageStop,
    ],
    [
      'event: error\ndata: {"type":"error","error":{"message":"boom"}}',
      testUtils.ProxySSETerminalKind.Error,
    ],
  ] as const;

  for (const [packet, expectedKind] of cases) {
    expect(testUtils.classifyTerminalProxySSEPacket(testUtils.parseProxySSEPacket(packet)))
      .toBe(expectedKind);
  }
});

test('scan state observes a terminal packet split across chunk boundaries', () => {
  const scanState = testUtils.createProxySSEStreamScanState();

  let buffer = testUtils.scanProxySSEBufferForQuotaError(
    'data: {"choices":[{"delta":{"content":"hi"},"finish_reason":null}]}\n\ndata: [DO',
    1_000,
    scanState,
  );
  expect(scanState.sawTerminalPacket).toBe(false);

  buffer = testUtils.scanProxySSEBufferForQuotaError(`${buffer}NE]\n\n`, 1_001, scanState);
  expect(buffer).toBe('');
  expect(scanState.sawTerminalPacket).toBe(true);
  expect(scanState.terminalKind).toBe(testUtils.ProxySSETerminalKind.Done);
  expect(scanState.eventCount).toBe(2);
});

test('flush detects a terminal packet in a trailing partial SSE frame', () => {
  const scanState = testUtils.createProxySSEStreamScanState();
  testUtils.flushProxySSEBufferForQuotaError('data: [DONE]', 1_000, scanState);
  expect(scanState.sawTerminalPacket).toBe(true);
  expect(scanState.terminalKind).toBe(testUtils.ProxySSETerminalKind.Done);
});

test('node stream: complete SSE response ends the proxied response cleanly', async () => {
  const upstream = new PassThrough();
  const res = createMockProxyResponse();

  testUtils.pipeStreamingResponseWithQuotaScan(upstream, asServerResponse(res));
  upstream.write('data: {"choices":[{"delta":{"content":"hi"},"finish_reason":null}]}\n\n');
  upstream.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n');
  upstream.write('data: [DONE]\n\n');
  upstream.end();
  await flushStreamEvents();

  expect(res.end).toHaveBeenCalledTimes(1);
  expect(res.destroy).not.toHaveBeenCalled();
});

test('node stream: SSE response truncated by a clean upstream end is aborted', async () => {
  const upstream = new PassThrough();
  const res = createMockProxyResponse();

  testUtils.pipeStreamingResponseWithQuotaScan(upstream, asServerResponse(res));
  upstream.write('data: {"choices":[{"delta":{"content":"partial plan **"},"finish_reason":null}]}\n\n');
  upstream.end();
  await flushStreamEvents();

  expect(res.destroy).toHaveBeenCalledTimes(1);
  expect(res.end).not.toHaveBeenCalled();
});

test('node stream: upstream read error aborts the proxied response instead of ending it', async () => {
  const upstream = new PassThrough();
  const res = createMockProxyResponse();

  testUtils.pipeStreamingResponseWithQuotaScan(upstream, asServerResponse(res));
  upstream.write('data: {"choices":[{"delta":{"content":"hi"},"finish_reason":null}]}\n\n');
  await flushStreamEvents();
  upstream.destroy(new Error('net::ERR_CONNECTION_RESET'));
  await flushStreamEvents();

  expect(res.destroy).toHaveBeenCalledTimes(1);
  expect(res.end).not.toHaveBeenCalled();
});

test('node stream: upstream SSE error payload still passes through and ends cleanly', async () => {
  const upstream = new PassThrough();
  const res = createMockProxyResponse();

  testUtils.pipeStreamingResponseWithQuotaScan(upstream, asServerResponse(res));
  upstream.write('event: error\ndata: {"type":"error","error":{"type":"proxy_error","message":"本月积分已用完","code":40202}}\n\n');
  upstream.end();
  await flushStreamEvents();

  expect(res.end).toHaveBeenCalledTimes(1);
  expect(res.destroy).not.toHaveBeenCalled();
  expect(consumeRecentOpenClawTokenProxyQuotaError()).toMatchObject({
    message: '本月积分已用完',
    code: 40202,
  });
});

test('node stream: classifies completion that arrives after the downstream closes', async () => {
  const upstream = new PassThrough();
  const res = createMockProxyResponse();
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  testUtils.setRecentProxyStreamTruncationForTest(null);

  try {
    testUtils.pipeStreamingResponseWithQuotaScan(upstream, asServerResponse(res));
    upstream.write('data: {"choices":[{"delta":{"content":"working"},"finish_reason":null}]}\n\n');
    res.emitClose();
    upstream.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n');
    upstream.write('data: [DONE]\n\n');
    upstream.end();
    await flushStreamEvents();

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('outcome=late_completion_after_downstream_close'),
    );
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('terminal=done'));
    expect(res.end).not.toHaveBeenCalled();
    expect(res.destroy).not.toHaveBeenCalled();
    // [2026-11-27] 断流证据槽：late_completion 落下的那一刻记时，窗口内 peek 为
    // true（adapter 的断流截断闸据此判「残躯」）；过期 / 无证据则 false。
    expect(testUtils.peekRecentProxyStreamTruncation()).toBe(true);
    testUtils.setRecentProxyStreamTruncationForTest(
      Date.now() - testUtils.PROXY_STREAM_TRUNCATION_FRESHNESS_MS - 1,
    );
    expect(testUtils.peekRecentProxyStreamTruncation()).toBe(false);
    testUtils.setRecentProxyStreamTruncationForTest(null);
    expect(testUtils.peekRecentProxyStreamTruncation()).toBe(false);
  } finally {
    warnSpy.mockRestore();
    testUtils.setRecentProxyStreamTruncationForTest(null);
  }
});

test('web stream: truncated SSE response is aborted on clean close', async () => {
  const res = createMockProxyResponse();
  const webStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(
        'data: {"choices":[{"delta":{"content":"hi"},"finish_reason":null}]}\n\n',
      ));
      controller.close();
    },
  });

  testUtils.pipeWebReadableResponseWithQuotaScan(
    webStream,
    asServerResponse(res),
    testUtils.createProxySSEStreamScanState(),
  );
  await vi.waitFor(() => {
    expect(res.destroy).toHaveBeenCalledTimes(1);
  });
  expect(res.end).not.toHaveBeenCalled();
});

test('web stream: read failure aborts the proxied response', async () => {
  const res = createMockProxyResponse();
  const webStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'));
      controller.error(new Error('net::ERR_CONNECTION_RESET'));
    },
  });

  testUtils.pipeWebReadableResponseWithQuotaScan(
    webStream,
    asServerResponse(res),
    testUtils.createProxySSEStreamScanState(),
  );
  await vi.waitFor(() => {
    expect(res.destroy).toHaveBeenCalledTimes(1);
  });
  expect(res.end).not.toHaveBeenCalled();
});

test('web stream: completion check is skipped when no scan state is provided', async () => {
  const res = createMockProxyResponse();
  const webStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"object":"chat.completion","choices":[]}'));
      controller.close();
    },
  });

  testUtils.pipeWebReadableResponseWithQuotaScan(webStream, asServerResponse(res));
  await vi.waitFor(() => {
    expect(res.end).toHaveBeenCalledTimes(1);
  });
  expect(res.destroy).not.toHaveBeenCalled();
});

test('models probe matches OpenClaw preflight GET /v1/models and siblings', () => {
  expect(testUtils.isModelsProbeRequest('GET', '/v1/models')).toBe(true);
  expect(testUtils.isModelsProbeRequest('GET', '/models')).toBe(true);
  // Trailing slash and query string tolerated.
  expect(testUtils.isModelsProbeRequest('GET', '/v1/models/')).toBe(true);
  expect(testUtils.isModelsProbeRequest('GET', '/v1/models?ts=123')).toBe(true);
  // Non-GET and unrelated paths must fall through to upstream forwarding.
  expect(testUtils.isModelsProbeRequest('POST', '/v1/models')).toBe(false);
  expect(testUtils.isModelsProbeRequest('GET', '/v1/chat/completions')).toBe(false);
});

test('models probe body lists known server models in OpenAI shape', () => {
  const body = JSON.parse(testUtils.buildModelsProbeBody([
    { modelId: 'qwen3.5-plus' },
    { modelId: 'kimi-k2.6' },
  ]));
  expect(body.object).toBe('list');
  expect(body.data).toEqual([
    { id: 'qwen3.5-plus', object: 'model', created: 0, owned_by: 'lobsterai-server' },
    { id: 'kimi-k2.6', object: 'model', created: 0, owned_by: 'lobsterai-server' },
  ]);
});

test('models probe body is a valid empty list when no server models are known', () => {
  const body = JSON.parse(testUtils.buildModelsProbeBody([]));
  expect(body).toEqual({ object: 'list', data: [] });
});

// ── [2026-12-03] 转发上游的两道超时 ──────────────────────────────────────
// 现场（诊断包「docx 简述周五北京天气-超时无模型名」，Win 测试机 1.2.1）：19:27:39 代理
// 把一次模型请求转发给上游，之后两边都没有这次请求的任何记录 —— 没响应、没报错、
// 也没超时。那一轮白挂 58 分钟后被 1 小时硬上限掐掉，一个字都没产出。
// 根因是两段都没有超时保护：引擎侧的 timeoutMs 只在配置了代理策略时生效（现场
// proxy=none），代理转发上游的 net.fetch 又不带中止信号。

/** 构造一个最小的 ServerResponse 替身，只带看门狗/读流会用到的成员。 */
function createFakeServerResponse() {
  const listeners = new Map<string, Array<(arg?: unknown) => void>>();
  const res = {
    destroyed: false,
    writableEnded: false,
    on(event: string, handler: (arg?: unknown) => void) {
      const list = listeners.get(event) ?? [];
      list.push(handler);
      listeners.set(event, list);
      return res;
    },
    emit(event: string, arg?: unknown) {
      for (const handler of listeners.get(event) ?? []) handler(arg);
    },
    destroy() {
      res.destroyed = true;
    },
    write() {
      return true;
    },
    end() {
      res.writableEnded = true;
    },
  };
  return res;
}

test('upstream headers timeout aborts a request that never gets response headers', async () => {
  // 现场形态：上游连响应头都不回。此前 net.fetch 的 await 会永远挂起。
  vi.useFakeTimers();
  const signalSeenByFetch: AbortSignal[] = [];
  vi.mocked(net.fetch).mockImplementation(((_url: unknown, init?: RequestInit) => {
    signalSeenByFetch.push(init?.signal as AbortSignal);
    // 模拟 Chromium：请求挂在信号上，信号中止时以 reason 拒绝。
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject((init.signal as AbortSignal).reason);
      }, { once: true });
    });
  }) as typeof net.fetch);

  const pending = testUtils.forwardRequest(
    'https://upstream.example/v1/chat/completions',
    'POST',
    'token',
    Buffer.from('{}'),
    {},
    '1.0.0',
  );
  const rejection = expect(pending).rejects.toMatchObject({ code: 'ETIMEDOUT' });

  // 快进到上限之前：请求还挂着，信号未触发。
  await vi.advanceTimersByTimeAsync(testUtils.UPSTREAM_RESPONSE_HEADERS_TIMEOUT_MS - 1000);
  expect(signalSeenByFetch[0]?.aborted).toBe(false);

  // 到点：信号触发，请求以带 code 的超时错误被拒。
  await vi.advanceTimersByTimeAsync(1000);
  await rejection;
  expect(signalSeenByFetch[0]?.aborted).toBe(true);
});

test('upstream headers timeout is cancelled once response headers arrive', async () => {
  // 这条是本修复最容易写错的地方：超时**只能在「发出请求 → 响应头到达」这一段**生效。
  // 若写成 AbortSignal.timeout(N)（按绝对时间触发），一次总时长超过 N 的健康长回答
  // 会在读到一半时被掐断 —— 所以响应头一到就必须撤表。
  vi.useFakeTimers();
  let signalSeenByFetch: AbortSignal | undefined;
  const fakeResponse = {
    status: 200,
    headers: new Map([['content-type', 'application/json']]),
    arrayBuffer: async () => new TextEncoder().encode('{"ok":true}').buffer,
  };
  vi.mocked(net.fetch).mockImplementation(((_url: unknown, init?: RequestInit) => {
    signalSeenByFetch = init?.signal as AbortSignal;
    return Promise.resolve(fakeResponse);
  }) as unknown as typeof net.fetch);

  const result = await testUtils.forwardRequest(
    'https://upstream.example/v1/models',
    'POST',
    'token',
    Buffer.from('{}'),
    {},
    '1.0.0',
  );
  expect(result.status).toBe(200);

  // 响应头早已到达：此后无论过多久，信号都不该再触发。
  await vi.advanceTimersByTimeAsync(testUtils.UPSTREAM_RESPONSE_HEADERS_TIMEOUT_MS * 3);
  expect(signalSeenByFetch?.aborted).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

test('upstream stream idle watchdog fires when no data arrives after headers', () => {
  // 现场的另一种形态：上游回了响应头，之后一个字节都不吐。读流循环里的下一次
  // reader.read() 会永远挂起。创建即启动看门狗（头到 → 首块之间也算空闲）。
  vi.useFakeTimers();
  const res = createFakeServerResponse();
  testUtils.createUpstreamStreamIdleWatchdog(res);

  expect(res.destroyed).toBe(false);
  vi.advanceTimersByTime(testUtils.UPSTREAM_STREAM_IDLE_TIMEOUT_MS - 1);
  expect(res.destroyed).toBe(false);
  vi.advanceTimersByTime(1);
  expect(res.destroyed).toBe(true);
});

test('upstream stream idle watchdog resets on every chunk so long streams are not cut', () => {
  // 语义是「空闲」不是「总时长」：持续有数据的流，总时长远超上限也不能被掐断。
  vi.useFakeTimers();
  const res = createFakeServerResponse();
  const watchdog = testUtils.createUpstreamStreamIdleWatchdog(res);
  const step = testUtils.UPSTREAM_STREAM_IDLE_TIMEOUT_MS / 2;

  for (let i = 0; i < 6; i += 1) {
    vi.advanceTimersByTime(step);
    watchdog.touch();
  }
  // 累计已过 3 倍上限，但每一步之间都有数据，看门狗始终没触发。
  expect(res.destroyed).toBe(false);

  // 停止喂数据后再空闲满一个上限，才触发。
  vi.advanceTimersByTime(testUtils.UPSTREAM_STREAM_IDLE_TIMEOUT_MS);
  expect(res.destroyed).toBe(true);
});

test('upstream stream idle watchdog stops when the stream ends or the downstream closes', () => {
  // 流正常结束 / 下游（引擎）先断开时必须停表：否则会在一个已结束的响应上
  // 再打一行超时日志，把一次正常完成误记成超时。
  vi.useFakeTimers();
  const ended = createFakeServerResponse();
  testUtils.createUpstreamStreamIdleWatchdog(ended).done();
  const closed = createFakeServerResponse();
  testUtils.createUpstreamStreamIdleWatchdog(closed).done();

  vi.advanceTimersByTime(testUtils.UPSTREAM_STREAM_IDLE_TIMEOUT_MS * 2);
  expect(ended.destroyed).toBe(false);
  expect(closed.destroyed).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

test('proxy timeout limits sit above the engine model timeout so the engine times out first', () => {
  // 代理这道只是引擎超时失效时的兜底，不该抢在引擎前面把请求掐断：引擎知道这一轮
  // 还要不要继续，能正常落「模型响应超时」并带重试入口。引擎侧的值是
  // openclawConfigSync 的 OPENCLAW_LOBSTERAI_MODEL_TIMEOUT_SECONDS = 600（代理不
  // import 它，那个模块已 import 本文件）。两处要一起改。
  const ENGINE_MODEL_TIMEOUT_MS = 600_000;
  expect(testUtils.UPSTREAM_RESPONSE_HEADERS_TIMEOUT_MS).toBeGreaterThan(ENGINE_MODEL_TIMEOUT_MS);
  expect(testUtils.UPSTREAM_RESPONSE_HEADERS_TIMEOUT_MS - ENGINE_MODEL_TIMEOUT_MS).toBe(60_000);
  expect(testUtils.UPSTREAM_STREAM_IDLE_TIMEOUT_MS).toBe(testUtils.UPSTREAM_RESPONSE_HEADERS_TIMEOUT_MS);
});
