import {
  OpenClawProviderId,
  parseModelThinkingLevel,
  resolveOpenClawThinkingLevel,
} from '../../shared/providers';
import { getServerModelMetadata } from './claudeSettings';

const LOBSTERAI_SERVER_MODEL_PREFIX = `${OpenClawProviderId.LobsteraiServer}/`;

export const resolveOpenClawThinkingLevelForModel = (
  modelRef: string,
  productLevel: string,
): string => {
  const normalizedModelRef = modelRef.trim();
  const normalizedProductLevel = parseModelThinkingLevel(productLevel);
  if (
    !normalizedProductLevel
    || !normalizedModelRef.startsWith(LOBSTERAI_SERVER_MODEL_PREFIX)
  ) {
    return productLevel;
  }

  const modelId = normalizedModelRef.slice(LOBSTERAI_SERVER_MODEL_PREFIX.length);
  const thinkingConfig = getServerModelMetadata(modelId)?.thinkingConfig;
  if (!thinkingConfig) return productLevel;

  // Server capability metadata can change between app launches. A persisted
  // product level that the model no longer advertises must follow the latest
  // server default; forwarding the stale value can make sessions.patch fail
  // while the renderer already displays the new default.
  const supportedProductLevel = thinkingConfig.options.some(
    option => option.level === normalizedProductLevel,
  )
    ? normalizedProductLevel
    : thinkingConfig.defaultLevel;
  return resolveOpenClawThinkingLevel(thinkingConfig, supportedProductLevel)
    ?? productLevel;
};

/**
 * 0920 截断缓解之二：会话未显式选思考档时的默认档。LobsterAI deepseek-v4 系
 * 默认 low，压缩 reasoning 预算给工具调用留输出空间——月饼样例的 25.8KB 长脚本
 * 曾被 16384 窗口内的 reasoning 吃满后在工具参数中间截断。窗口侧配套
 * OPENCLAW_LOBSTERAI_COMPLETIONS_DEFAULT_MAX_TOKENS=32768。范围对齐 DSML
 * 兜底（引擎只在 thinkingFormat==='deepseek' 分支消费 effort）。其他模型不设
 * 默认档，维持引擎自身默认。COWORK_DEFAULT_THINKING_LEVEL 可整体覆盖
 * （如 'medium' 恢复旧行为）。
 */
export const resolveSessionDefaultThinkingLevel = (
  modelRef: string,
): string | undefined => {
  const envLevel = process.env.COWORK_DEFAULT_THINKING_LEVEL?.trim();
  if (envLevel) return envLevel;
  return /deepseek-v4/i.test(modelRef) ? 'low' : undefined;
};
