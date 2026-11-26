import { DistillationLimits, DistillationStage } from '../../shared/agentDistillation/contracts';
import { ExtractionKey } from '../../shared/agentDistillation/v13';
import { ApiFormat, ProviderName } from '../../shared/providers';

/**
 * 平台 deepseek-v4 系默认关思考（蒸馏的结构化抽取要快、要稳）。`enableThinking`
 * 由 widget 出图（libs/agentEngine/widgetRenderService.ts）传入：画图要先在思考里
 * 逐个列出节点坐标、核对每条线的端点，关了思考复杂图的连线接不上（2026-11-20 实测，
 * 19 节点的 Transformer 全架构 25 条连线 14 条悬空）。
 */
export function modelRequestThinking(
  providerName: string | undefined,
  modelId: string,
  apiType: string | undefined,
  enableThinking = false,
  reasoningEffort?: string,
): Record<string, unknown> {
  if (providerName !== ProviderName.LobsteraiServer || apiType !== ApiFormat.OpenAI) return {};
  if (/^deepseek-v4(?:\.\d+)*(?:-|$)/i.test(modelId)) {
    if (!enableThinking) return { thinking: { type: 'disabled' } };
    // 只开思考不给档位时，deepseek-v4 用自家默认强度思考、吃满整个输出窗口（0917 实测
    // reasoning_tokens = max_tokens 全额；2026-11-21 widget 出图实测 32768 也被吃满、
    // 单张 76–200 秒）。档位值域与 openclawConfigSync 的
    // OPENCLAW_DEEPSEEK_FALLBACK_REASONING_EFFORTS 一致（minimal/low/medium/high）。
    return {
      thinking: { type: 'enabled' },
      ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
    };
  }
  if (/^glm-5\.3$/i.test(modelId)) return { thinking: { type: 'enabled' }, reasoning_effort: 'low' };
  if (/^kimi-k3$/i.test(modelId)) return { reasoning_effort: 'minimal' };
  // 平台 qwen3 系默认开思考，不发字段等于开着（2026-11-26 诊断包 dff1fab5：出图「关思考重试」
  // 打到 qwen3.6-plus 上，日志 thinking=false 实际 reasoningTokens=6255，300 秒照样超时）。
  // 关思考必须显式发 enable_thinking:false（DashScope 约定，同 directCoworkClassify）；
  // 要开思考时维持原样不发字段，不改变既有开思考行为。
  if (/^qwen3/i.test(modelId)) return enableThinking ? {} : { enable_thinking: false };
  return {};
}

/**
 * 开思考时思考 token 也占 max_tokens：默认 8192 的兜底值会让思考把正文挤掉，所以没有
 * 显式声明 maxTokens 的模型开思考时按客户端上限算。`outputTokenCeiling` 让调用方
 * （widget 出图）把这个上限从 ResolvedOutputTokens 抬高；模型自己声明的 maxTokens 仍然优先。
 */
export function modelRequestMaximumOutputTokens(
  providerName: string | undefined,
  modelId: string,
  apiType: string | undefined,
  configuredMaximum?: number,
  options: { enableThinking?: boolean; outputTokenCeiling?: number } = {},
): number {
  const knownReasoningModel = providerName === ProviderName.LobsteraiServer && apiType === ApiFormat.OpenAI && /^glm-5\.3$/i.test(modelId);
  const clientCeiling = Math.max(DistillationLimits.ResolvedOutputTokens, options.outputTokenCeiling ?? 0);
  const fallback = knownReasoningModel ? DistillationLimits.ResolvedOutputTokens
    : options.enableThinking ? clientCeiling : DistillationLimits.ModelOutputTokens;
  const maximum = configuredMaximum !== undefined && Number.isFinite(configuredMaximum) && configuredMaximum >= 1
    ? Math.floor(configuredMaximum) : fallback;
  return maximum;
}

export function modelRequestTimeoutMs(extractionKey?: ExtractionKey, stage?: DistillationStage): number {
  return extractionKey === ExtractionKey.Skills || extractionKey === ExtractionKey.Agents
    || stage === DistillationStage.Reconcile || stage === DistillationStage.Resolve
    || stage === DistillationStage.Verify || stage === DistillationStage.Render
    ? DistillationLimits.StructuredExtractionTimeoutMs : DistillationLimits.ModelTimeoutMs;
}
