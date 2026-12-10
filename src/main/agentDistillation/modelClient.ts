import { net } from 'electron';

import { DistillationErrorCode, DistillationLimits } from '../../shared/agentDistillation/contracts';
import { ApiFormat, ProviderName } from '../../shared/providers';
import { buildAnthropicMessagesUrl, buildGeminiGenerateContentUrl, extractTextFromAnthropicResponse, extractTextFromGeminiResponse } from '../libs/coworkModelApi';
import { getOpenClawTokenProxyPort } from '../libs/openclawTokenProxy';
import { checkCancelled, DistillationError, ModelHttpError, ModelNetworkError, networkTransportCode } from './errors';
import type { GenerateText } from './generation';
import { assertModelResponseComplete } from './modelResponse';
import { retryAfterMilliseconds } from './modelRetry';
import { resolveDistillationModel } from './modelSelection';
import { modelRequestMaximumOutputTokens, modelRequestThinking, modelRequestTimeoutMs } from './requestPolicy';

export function createDistillationModelClient(onModel: (model: string) => void): GenerateText {
  return async ({ system, input, image, signal, expectedModel, selectedModel, extractionKey, stage, maxOutputTokens, enableThinking, reasoningEffort, timeoutMs: requestedTimeoutMs, outputTokenCeiling }) => {
    checkCancelled(signal);
    const resolution = resolveDistillationModel(selectedModel || expectedModel);
    const config = resolution.config;
    if (!config?.model) throw new DistillationError(DistillationErrorCode.ModelUnavailable);
    const modelRef = `${resolution.providerMetadata?.providerName ?? config.baseURL}/${config.model}`;
    if (expectedModel && expectedModel !== modelRef) throw new DistillationError(DistillationErrorCode.Conflict);
    if (image && !resolution.providerMetadata?.supportsImage) throw new DistillationError(DistillationErrorCode.OcrRequired);
    if (resolution.providerMetadata?.authType === 'oauth'
      && resolution.providerMetadata.providerName !== ProviderName.Minimax) {
      throw new DistillationError(DistillationErrorCode.ModelUnavailable, 'This OAuth provider requires its runtime transport');
    }
    const configuredContextWindow = resolution.providerMetadata?.contextWindow;
    const contextLimit = Number.isFinite(configuredContextWindow) && configuredContextWindow >= 1 ? Math.floor(configuredContextWindow) : 32000;
    const modelMaximumOutputTokens = modelRequestMaximumOutputTokens(resolution.providerMetadata?.providerName, config.model,
      config.apiType, resolution.providerMetadata?.maxTokens, { enableThinking: enableThinking === true, outputTokenCeiling });
    const maximumOutputTokens = Math.min(modelMaximumOutputTokens, contextLimit - system.length - input.length - 1024);
    if (maximumOutputTokens < 1) throw new DistillationError(DistillationErrorCode.TooLarge,
      'Model context budget exhausted: contextWindow=' + contextLimit + ', systemCharacters=' + system.length + ', inputCharacters=' + input.length);
    const requestedOutputTokens = Number.isFinite(maxOutputTokens) && maxOutputTokens >= 1 ? Math.floor(maxOutputTokens) : DistillationLimits.ModelOutputTokens;
    const maxTokens = Math.min(requestedOutputTokens, maximumOutputTokens);
    const anthropic = config.apiType === ApiFormat.Anthropic;
    const gemini = resolution.providerMetadata?.providerName === ProviderName.Gemini;
    const server = resolution.providerMetadata?.providerName === ProviderName.LobsteraiServer;
    const proxyPort = getOpenClawTokenProxyPort();
    if (server && !proxyPort) throw new DistillationError(DistillationErrorCode.ModelUnavailable);
    const base = server ? `http://127.0.0.1:${proxyPort}/v1` : config.baseURL.replace(/\/+$/, '');
    const endpoint = gemini ? buildGeminiGenerateContentUrl(base, config.model) : anthropic ? buildAnthropicMessagesUrl(base)
      : /\/chat\/completions$/.test(base) ? base : `${base}${new URL(base).pathname === '/' ? '/v1' : ''}/chat/completions`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (!server) {
      if (gemini) headers['x-goog-api-key'] = config.apiKey;
      else if (anthropic) { headers['x-api-key'] = config.apiKey; headers['anthropic-version'] = '2023-06-01'; }
      else headers.Authorization = `Bearer ${config.apiKey}`;
    }
    const textContent = image ? anthropic
      ? [{ type: 'text', text: input }, { type: 'image', source: { type: 'base64', media_type: image.split(';')[0].slice(5), data: image.split(',')[1] } }]
      : [{ type: 'text', text: input }, { type: 'image_url', image_url: { url: image } }]
      : input;
    const body = gemini ? {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: input }, ...(image ? [{ inlineData: { mimeType: image.split(';')[0].slice(5), data: image.split(',')[1] } }] : [])] }],
      generationConfig: { maxOutputTokens: maxTokens },
    } : {
      model: config.model, stream: false,
      ...modelRequestThinking(resolution.providerMetadata?.providerName, config.model, config.apiType, enableThinking === true, reasoningEffort),
      max_tokens: maxTokens,
      ...(anthropic ? { system, messages: [{ role: 'user', content: textContent }] }
        : { messages: [{ role: 'system', content: system }, { role: 'user', content: textContent }] }),
    };
    onModel(modelRef);
    const timeoutMs = requestedTimeoutMs ?? modelRequestTimeoutMs(extractionKey, stage);
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      const response = await net.fetch(endpoint, {
        method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.any([signal, timeout]),
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new ModelHttpError(response.status, retryAfterMilliseconds(response.headers.get('retry-after')));
      }
      if (!response.body) throw new DistillationError(DistillationErrorCode.ModelFailed, 'Model response has no body');
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          bytes += chunk.value.byteLength;
          if (bytes > DistillationLimits.ModelResponseBytes) throw new DistillationError(DistillationErrorCode.TooLarge,
            'Model response byte budget exceeded: receivedBytes=' + bytes + ', limit=' + DistillationLimits.ModelResponseBytes);
          chunks.push(chunk.value);
        }
      } finally { await reader.cancel(); }
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const usageNumber = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
      console.info('[Distillation] Model output budget', {
        model: modelRef, task: extractionKey ?? stage, configuredMaxTokens: resolution.providerMetadata?.maxTokens,
        contextWindow: contextLimit, requestedMaxTokens: maxTokens, maximumOutputTokens,
        finishReason: payload?.choices?.[0]?.finish_reason ?? payload?.stop_reason ?? payload?.candidates?.[0]?.finishReason,
        inputTokens: usageNumber(payload?.usage?.prompt_tokens ?? payload?.usage?.input_tokens ?? payload?.usageMetadata?.promptTokenCount),
        outputTokens: usageNumber(payload?.usage?.completion_tokens ?? payload?.usage?.output_tokens ?? payload?.usageMetadata?.candidatesTokenCount),
        reasoningTokens: usageNumber(payload?.usage?.completion_tokens_details?.reasoning_tokens ?? payload?.usage?.output_tokens_details?.reasoning_tokens ?? payload?.usage?.reasoning_tokens ?? payload?.usageMetadata?.thoughtsTokenCount),
      });
      assertModelResponseComplete(payload, maxTokens, maximumOutputTokens);
      if (gemini) return extractTextFromGeminiResponse(payload);
      if (anthropic) return extractTextFromAnthropicResponse(payload);
      const content = payload.choices?.[0]?.message?.content;
      if (typeof content === 'string') return content;
      if (Array.isArray(content)) return content.map(part => typeof part.text === 'string' ? part.text : '').join('\n');
      throw new DistillationError(DistillationErrorCode.InvalidOutput);
    } catch (error) {
      checkCancelled(signal);
      if (timeout.aborted) throw new DistillationError(DistillationErrorCode.Timeout, `Model request exceeded ${timeoutMs / 1000}s (${extractionKey ?? stage ?? 'generation'})`);
      if (error instanceof DistillationError) throw error;
      // 连接在本机就失败了（断网、网络切换）：单独报，调用方才知道该等一会儿重试，
      // 而不是当成服务端错误去换模型（2026-12-08 诊断包「流程图」）。
      const transportCode = networkTransportCode(error);
      if (transportCode) throw new ModelNetworkError(transportCode);
      throw new DistillationError(DistillationErrorCode.ModelFailed);
    }
  };
}
