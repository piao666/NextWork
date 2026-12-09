import { beforeEach, describe, expect, test, vi } from 'vitest';

import { DistillationErrorCode, DistillationLimits, DistillationStage } from '../../shared/agentDistillation/contracts';
import { ExtractionKey } from '../../shared/agentDistillation/v13';
import { ApiFormat, ProviderName } from '../../shared/providers';
import type { ApiConfigResolution } from '../libs/claudeSettings';
import { createDistillationModelClient } from './modelClient';

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), resolve: vi.fn(), port: vi.fn() }));
vi.mock('electron', () => ({ net: { fetch: mocks.fetch } }));
vi.mock('../libs/claudeSettings', () => ({ resolveRawApiConfig: mocks.resolve, listProviderSourceEntries: () => [{ providerName: ProviderName.OpenAI }] }));
vi.mock('../libs/openclawTokenProxy', () => ({ getOpenClawTokenProxyPort: mocks.port }));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.port.mockReturnValue(12345);
  mocks.resolve.mockReturnValue({ config: { apiKey: 'test-key', baseURL: 'https://model.example', model: 'test-model', apiType: ApiFormat.OpenAI },
    providerMetadata: { providerName: ProviderName.OpenAI, codingPlanEnabled: false, supportsImage: true } } satisfies ApiConfigResolution);
  mocks.fetch.mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] })));
});

describe('tool-free model transport', () => {
  test('allows larger full-candidate output only when requested and supported by the selected model', async () => {
    const config = mocks.resolve() as ApiConfigResolution;
    config.providerMetadata!.maxTokens = 32768;
    const generate = createDistillationModelClient(() => {});
    const request = { system: 'instructions', input: 'data', signal: new AbortController().signal };
    for (const expected of [DistillationLimits.ModelOutputTokens, DistillationLimits.ResolvedOutputTokens, 4096]) {
      if (expected === 4096) config.providerMetadata!.maxTokens = 4096;
      mocks.fetch.mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: '{}' } }] })));
      await generate({ ...request, ...(expected === DistillationLimits.ModelOutputTokens ? {} : { maxOutputTokens: DistillationLimits.ResolvedOutputTokens }) });
      expect(JSON.parse(mocks.fetch.mock.calls.at(-1)![1].body).max_tokens).toBe(expected);
    }
  });

  test('widget 出图：enableThinking 让平台 deepseek-v4 发 thinking=enabled，并按上限放宽输出与超时', async () => {
    const config = mocks.resolve() as ApiConfigResolution;
    config.config!.model = 'deepseek-v4.1-flash-1017';
    config.providerMetadata!.providerName = ProviderName.LobsteraiServer;
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(new AbortController().signal);
    try {
      const generate = createDistillationModelClient(() => {});
      const request = {
        system: 'instructions', input: 'data', signal: new AbortController().signal,
        selectedModel: `${ProviderName.LobsteraiServer}/deepseek-v4.1-flash-1017`,
        maxOutputTokens: DistillationLimits.ResolvedOutputTokens, timeoutMs: 70_000,
      };
      await generate(request);
      let body = JSON.parse(mocks.fetch.mock.calls.at(-1)![1].body);
      expect(body.thinking).toEqual({ type: 'disabled' });
      expect(timeout).toHaveBeenLastCalledWith(70_000);

      mocks.fetch.mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] })));
      await generate({ ...request, enableThinking: true });
      body = JSON.parse(mocks.fetch.mock.calls.at(-1)![1].body);
      expect(body.thinking).toEqual({ type: 'enabled' });
      expect(body.max_tokens).toBe(DistillationLimits.ResolvedOutputTokens);
    } finally { timeout.mockRestore(); }
  });

  test('outputTokenCeiling 只抬高客户端上限，模型自己声明的 maxTokens 仍然优先', async () => {
    const config = mocks.resolve() as ApiConfigResolution;
    config.config!.model = 'deepseek-v4.1-flash-1017';
    config.providerMetadata!.providerName = ProviderName.LobsteraiServer;
    // 与平台真实声明一致（flash 系 contextWindow=1000000）；缺省 32000 装不下 32768 输出。
    config.providerMetadata!.contextWindow = 1_000_000;
    const generate = createDistillationModelClient(() => {});
    const request = {
      system: 'instructions', input: 'data', signal: new AbortController().signal,
      selectedModel: `${ProviderName.LobsteraiServer}/deepseek-v4.1-flash-1017`,
      maxOutputTokens: 32768, enableThinking: true,
    };
    await generate(request);
    expect(JSON.parse(mocks.fetch.mock.calls.at(-1)![1].body).max_tokens).toBe(DistillationLimits.ResolvedOutputTokens);

    mocks.fetch.mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] })));
    await generate({ ...request, outputTokenCeiling: 32768 });
    expect(JSON.parse(mocks.fetch.mock.calls.at(-1)![1].body).max_tokens).toBe(32768);

    config.providerMetadata!.maxTokens = 20000;
    mocks.fetch.mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] })));
    await generate({ ...request, outputTokenCeiling: 32768 });
    expect(JSON.parse(mocks.fetch.mock.calls.at(-1)![1].body).max_tokens).toBe(20000);
  });

  test('uses a bounded complex-stage budget for reconciliation, resolution, verification and rendering', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(new AbortController().signal);
    try {
      for (const stage of [DistillationStage.Reconcile, DistillationStage.Resolve, DistillationStage.Verify, DistillationStage.Render, DistillationStage.Extract]) {
        mocks.fetch.mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] })));
        await createDistillationModelClient(() => {})({ system: 'instructions', input: 'data', signal: new AbortController().signal, stage, selectedModel: 'openai/test-model' });
        expect(timeout).toHaveBeenLastCalledWith(stage === DistillationStage.Extract ? DistillationLimits.ModelTimeoutMs : DistillationLimits.StructuredExtractionTimeoutMs);
        expect(JSON.parse(mocks.fetch.mock.calls.at(-1)![1].body).model).toBe('test-model');
      }
      expect(mocks.fetch).toHaveBeenCalledTimes(5);
    } finally { timeout.mockRestore(); }
  });

  test('applies the longer budget only to skill and role extraction without automatic retries', async () => {
    const controller = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    try {
      const generate = createDistillationModelClient(() => {});
      for (const extractionKey of [ExtractionKey.Skills, ExtractionKey.Agents, ExtractionKey.Identity, undefined]) {
        mocks.fetch.mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] })));
        await generate({ system: 'instructions', input: 'data', signal: new AbortController().signal, extractionKey });
        expect(timeout).toHaveBeenLastCalledWith(extractionKey === ExtractionKey.Skills || extractionKey === ExtractionKey.Agents
          ? DistillationLimits.StructuredExtractionTimeoutMs : DistillationLimits.ModelTimeoutMs);
      }
      mocks.fetch.mockImplementation((_url, options) => new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true })));
      const result = generate({ system: 'instructions', input: 'data', signal: new AbortController().signal, extractionKey: ExtractionKey.Agents });
      const rejected = expect(result).rejects.toMatchObject({ code: DistillationErrorCode.Timeout, message: 'Model request exceeded 180s (agents)' });
      controller.abort();
      await rejected;
      expect(mocks.fetch).toHaveBeenCalledTimes(5);
    } finally { timeout.mockRestore(); }
  });

  test('user cancellation interrupts the longer extraction budget immediately', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(new AbortController().signal);
    try {
      const controller = new AbortController();
      mocks.fetch.mockImplementation((_url, options) => new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true })));
      const result = createDistillationModelClient(() => {})({ system: 'instructions', input: 'data', signal: controller.signal, extractionKey: ExtractionKey.Skills });
      const rejected = expect(result).rejects.toMatchObject({ code: DistillationErrorCode.Cancelled });
      controller.abort();
      await rejected;
      expect(mocks.fetch).toHaveBeenCalledOnce();
    } finally { timeout.mockRestore(); }
  });

  // 2026-12-08 诊断包「流程图」：本机断网时 net.fetch 抛 Chromium 的连接错误，原先被统一包成
  // ModelFailed，调用方分不清「本机断网」与「服务端报错」。
  test('本机断网（Chromium 连接错误）：抛 ModelNetworkError 并带上传输错误码，而不是笼统的 ModelFailed', async () => {
    mocks.fetch.mockRejectedValue(Object.assign(new Error('net::ERR_INTERNET_DISCONNECTED'), { code: 'ERR_INTERNET_DISCONNECTED' }));
    const generate = createDistillationModelClient(() => {});
    await expect(generate({ system: 'instructions', input: 'data', signal: new AbortController().signal }))
      .rejects.toMatchObject({ name: 'ModelNetworkError', transportCode: 'ERR_INTERNET_DISCONNECTED' });
  });

  test('本机断网：错误对象上没有 code 时，按 message 里的 Chromium 错误码识别', async () => {
    mocks.fetch.mockRejectedValue(new Error('net::ERR_NETWORK_CHANGED'));
    const generate = createDistillationModelClient(() => {});
    await expect(generate({ system: 'instructions', input: 'data', signal: new AbortController().signal }))
      .rejects.toMatchObject({ name: 'ModelNetworkError', transportCode: 'ERR_NETWORK_CHANGED' });
  });

  test('resolves the explicitly selected model and preserves it across retries', async () => {
    const generate = createDistillationModelClient(() => {});
    await generate({ system: 'instructions', input: 'data', signal: new AbortController().signal, selectedModel: 'openai/test-model' });
    expect(mocks.resolve).toHaveBeenCalledWith({ modelId: 'test-model', providerName: ProviderName.OpenAI });
    expect(JSON.parse(mocks.fetch.mock.calls[0][1].body).model).toBe('test-model');
  });

  test('uses OpenAI-compatible chat completion without granting tools', async () => {
    const model = vi.fn();
    const result = await createDistillationModelClient(model)({ system: 'instructions', input: 'data', signal: new AbortController().signal });
    expect(result).toBe('{"ok":true}');
    expect(mocks.fetch.mock.calls[0][0]).toBe('https://model.example/v1/chat/completions');
    const body = JSON.parse(mocks.fetch.mock.calls[0][1].body);
    expect(body.stream).toBe(false);
    expect(body.tools).toBeUndefined();
    expect(model).toHaveBeenCalledWith('openai/test-model');
  });

  test('uses the local server proxy without embedding authentication tokens', async () => {
    const config = mocks.resolve() as ApiConfigResolution;
    config.providerMetadata!.providerName = ProviderName.LobsteraiServer;
    await createDistillationModelClient(() => {})({ system: 'instructions', input: 'data', signal: new AbortController().signal });
    expect(mocks.fetch.mock.calls[0][0]).toBe('http://127.0.0.1:12345/v1/chat/completions');
    expect(mocks.fetch.mock.calls[0][1].headers.Authorization).toBeUndefined();
  });

  test('rejects changed models, missing vision and failed HTTP responses explicitly', async () => {
    const generate = createDistillationModelClient(() => {});
    const request = { system: 'instructions', input: 'data', signal: new AbortController().signal };
    await expect(generate({ ...request, expectedModel: 'openai/another-model' })).rejects.toMatchObject({ code: DistillationErrorCode.Conflict });
    await expect(generate({ ...request, expectedModel: 'unknown/model' })).rejects.toMatchObject({ code: DistillationErrorCode.ModelUnavailable });
    const config = mocks.resolve() as ApiConfigResolution;
    config.providerMetadata!.supportsImage = false;
    await expect(generate({ ...request, image: 'data:image/png;base64,a' })).rejects.toMatchObject({ code: DistillationErrorCode.OcrRequired });
    expect(mocks.fetch).not.toHaveBeenCalled();
    mocks.fetch.mockResolvedValue(new Response('quota exceeded', { status: 429 }));
    await expect(generate(request)).rejects.toMatchObject({ code: DistillationErrorCode.ModelFailed });
  });

  test('supports Gemini native content and extracts only response text', async () => {
    const config = mocks.resolve() as ApiConfigResolution;
    config.providerMetadata!.providerName = ProviderName.Gemini;
    config.config!.baseURL = 'https://generativelanguage.googleapis.com';
    mocks.fetch.mockResolvedValue(new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'result' }] } }] })));
    expect(await createDistillationModelClient(() => {})({ system: 'instructions', input: 'data', signal: new AbortController().signal })).toBe('result');
    expect(mocks.fetch.mock.calls[0][0]).toContain('/v1beta/models/test-model:generateContent');
    expect(JSON.parse(mocks.fetch.mock.calls[0][1].body).systemInstruction.parts[0].text).toBe('instructions');
  });
});
