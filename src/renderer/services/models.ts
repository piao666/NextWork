/**
 * 模型列表服务
 * 负责从后端获取可用模型列表并转换为应用所需格式
 */

import { resolveServerModelSupportsImage } from '../../shared/providers';
import { apiGet } from './apiClient';
import { authService } from './auth';
import { getModelChannelsUrl } from './endpoints';

// Channel 类型到 API 格式的映射
// 参考：https://github.com/songquanpeng/one-api/blob/main/common/constants.go
// 为了避免 OpenClaw 网关频繁重启，统一使用 OpenAI 格式
// NewAPI 的所有 channel 都支持 OpenAI 兼容格式
// const CHANNEL_TYPE_TO_API_FORMAT: Record<number, 'openai' | 'anthropic'> = {
//   1: 'openai',      // OpenAI
//   2: 'openai',      // API2D
//   3: 'openai',      // Anthropic Claude (使用 OpenAI 兼容格式)
//   5: 'openai',      // Baidu 文心一言
//   8: 'openai',      // 自定义渠道
//   11: 'openai',     // Google PaLM2
//   13: 'openai',     // 百川大模型
//   14: 'openai',     // Anthropic Claude (AWS) (使用 OpenAI 兼容格式)
//   15: 'openai',     // 阿里通义千问
//   16: 'openai',     // 讯飞星火认知
//   17: 'openai',     // 智谱 ChatGLM
//   18: 'openai',     // 阿里通义千问 (兼容)
//   19: 'openai',     // 360 智脑
//   23: 'openai',     // 腾讯混元
//   24: 'openai',     // Moonshot AI
//   25: 'openai',     // 百度文心千帆
//   26: 'openai',     // Minimax
//   28: 'openai',     // Groq
//   29: 'openai',     // Ollama
//   33: 'openai',     // AWS
//   34: 'openai',     // Cohere
//   35: 'openai',     // Coze
//   36: 'openai',     // Cloudflare
//   38: 'openai',     // DeepSeek
//   40: 'openai',     // 阶跃星辰
//   41: 'openai',     // Novita
//   42: 'openai',     // 硅基流动
//   43: 'openai',     // DeepSeek (兼容)
// };

// 获取 channel 的 API 格式
// function getChannelApiFormat(channelType: number): 'openai' | 'anthropic' {
//   return CHANNEL_TYPE_TO_API_FORMAT[channelType] || 'openai';
// }

// 模型是否支持图像输入（根据模型名称判断）
// 此函数已废弃，现在直接使用后端返回的 tags 字段
// function modelSupportsImage(tags?: string[]): boolean {
//   if (!Array.isArray(tags) || tags.length === 0) {
//     return false;
//   }

//   return tags.some(tag => String(tag).trim() === '可读图');
// }

// 判断模型是否支持对话（使用后端返回的 type 字段）
// type=1: 对话模型, type=2: 图像生成模型, type=3: 语音模型
// 如果 type 未定义或为 0，也当作对话模型处理（兼容性）
// function isChatModel(modelType: number | undefined): boolean {
//   // 如果 type 未定义或为 0，默认当作对话模型
//   if (modelType === undefined || modelType === 0) {
//     return true;
//   }
//   return modelType === 1;
// }

// 新 API 的响应格式
export interface ModelListResponse {
  code: number;
  data: ModelItem[];
  msg: string | null;
  success: boolean;
}

export interface ModelItem {
  name: string;
  type?: number; // 后端返回的类型字段：1=文本生成, 2=图像生成, 3=语音, 0=未分类
  isDefaultText?: number; // 是否为默认对话模型 (1=是, 0=否)
  isDefaultImage?: number; // 是否为默认生图模型 (1=是, 0=否)
  description?: string; // 模型描述
  iconUrl?: string; // 模型图标URL
  iconUrlDark?: string; // 深色模式模型图标URL
  group?: string; // 模型分组 (1=极速, 2=主力, 3=顶级)
  priceIndex?: number; // 价格倍率
  sortOrder?: number; // 排序顺序
  enabled?: number; // 是否启用 (1=启用, 0=禁用)
  tags?: string[]; // 模型标签（如 "可读图", "深度思考"）
  [key: string]: any; // 允许其他未知字段
}

export interface ModelInfo {
  id: string;
  name: string;
  provider?: string;
  providerKey?: string;
  supportsImage?: boolean;
  isServerModel?: boolean;
  serverApiFormat?: 'openai' | 'anthropic';
  isDefault?: boolean; // 是否为默认对话模型
  isDefaultImageModel?: boolean; // 是否为默认生图模型
  modelType?: number; // 模型类型：1=对话, 2=图像生成, 3=语音（与 Model 接口保持一致）
  hideInUI?: boolean; // 是否在 UI 中隐藏（图像生成模型不显示在模型选择器中）
  description?: string; // 模型描述
  iconUrl?: string; // 模型图标URL
  iconUrlDark?: string; // 深色模式模型图标URL
  group?: string; // 模型分组 (1=极速, 2=主力, 3=顶级)
  priceIndex?: number; // 价格倍率
  sortOrder?: number; // 排序顺序
  tags?: string[]; // 模型标签（如 "可读图", "深度思考"）
}

/**
 * 获取模型列表
 * @param accessToken - Optional access token to use (for login flow before Redux state is updated)
 */
export async function fetchModelChannels(accessToken?: string): Promise<ModelInfo[]> {
  
  const token = accessToken || authService.getAccessToken();
  
  if (!token) {
    console.error('[ModelsService] 未登录，无法获取模型列表');
    throw new Error('未登录，无法获取模型列表');
  }

  // 获取用户信息中的 deptId
  const userInfo = authService.getUserInfo();
  const departmentId = userInfo?.deptId || '';

  // 校验必需参数
  if (!departmentId) {
    console.error('[ModelsService] 缺少必需参数 departmentId，用户信息可能不完整');
    throw new Error('MISSING_DEPT_ID'); // 特殊错误码，用于触发强制登出
  }

  const baseUrl = getModelChannelsUrl();
  
  const textUrl = `${baseUrl}?type=${encodeURIComponent('文本生成')}&departmentId=${encodeURIComponent(departmentId)}`;
  const imageUrl = `${baseUrl}?type=${encodeURIComponent('图像生成')}&departmentId=${encodeURIComponent(departmentId)}`;
  
  console.log('[ModelsService] departmentId:', departmentId);
  console.log('[ModelsService] 文本模型 URL:', textUrl);
  console.log('[ModelsService] 图像模型 URL:', imageUrl);
  console.log('[ModelsService] 请求头 Authorization:', `Bearer ${token.substring(0, 20)}...`);

  try {
    // 并行调用两次 API（使用统一的 API 客户端，自动处理 401）
    const [textResponse, imageResponse] = await Promise.all([
      // 1. 获取文本生成模型
      apiGet(textUrl),
      // 2. 获取图像生成模型
      apiGet(imageUrl),
    ]);

    if (!textResponse.ok) {
      console.error('[ModelsService] Error response:', textResponse.data);
      throw new Error(`获取文本模型失败: ${textResponse.status}`);
    }

    const textResult = textResponse.data as ModelListResponse;
    const imageResult = imageResponse.ok ? (imageResponse.data as ModelListResponse) : null;
    
    if (!textResult.success || textResult.code !== 0) {
      throw new Error(textResult.msg || '获取模型列表失败');
    }

    if (!textResult.data || !Array.isArray(textResult.data)) {
      throw new Error('获取模型列表失败: 返回数据格式错误');
    }

    // 转换文本生成模型（只保留 enabled=1 的模型）
    const textModels: ModelInfo[] = textResult.data
      .filter(model => model.enabled === 1)
      .map(model => ({
      id: model.name,
      name: model.name,
      provider: 'server',
      providerKey: 'server',
      supportsImage: resolveServerModelSupportsImage(model.name, false, model.tags),
      isServerModel: true,
      serverApiFormat: 'openai',
      isDefault: model.isDefaultText === 1,
      isDefaultImageModel: false,
      modelType: 1, // 1=对话模型
      hideInUI: false,
      description: model.description,
      iconUrl: model.iconUrl,
      iconUrlDark: model.iconUrlDark,
      group: model.group,
      priceIndex: model.priceIndex,
      sortOrder: model.sortOrder,
      tags: model.tags,
    }));

    // 转换图像生成模型（只保留 enabled=1 的模型）
    const imageModels: ModelInfo[] = imageResult?.data 
      ? imageResult.data
          .filter(model => model.enabled === 1)
          .map(model => ({
          id: model.name,
          name: model.name,
          provider: 'server',
          providerKey: 'server',
          supportsImage: false,
          isServerModel: true,
          serverApiFormat: 'openai',
          isDefault: false,
          isDefaultImageModel: model.isDefaultImage === 1,
          modelType: 2, // 2=图像生成模型
          hideInUI: false,
          description: model.description,
          iconUrl: model.iconUrl,
          iconUrlDark: model.iconUrlDark,
          group: model.group,
          priceIndex: model.priceIndex,
          sortOrder: model.sortOrder,
          tags: model.tags,
        }))
      : [];

    // 合并所有模型
    const models = [...textModels, ...imageModels];

    console.log('[ModelsService] ========== 最终结果 ==========');
    console.log('[ModelsService] 文本模型数(enabled=1):', textModels.length);
    console.log('[ModelsService] 图像模型数(enabled=1):', imageModels.length);
    console.log('[ModelsService] 总模型数:', models.length);
    console.log('[ModelsService] 文本模型列表:', textModels.map(m => `${m.name} (group: ${m.group})`));
    console.log('[ModelsService] 图像模型列表:', imageModels.map(m => m.name));
    console.log('[ModelsService] 默认对话模型:', models.find(m => m.isDefault)?.id || '未指定');
    console.log('[ModelsService] 默认生图模型:', models.find(m => m.isDefaultImageModel)?.id || '未指定');
    console.log('[ModelsService] ========================================');
    
    return models;
  } catch (error) {
    // 处理特殊错误码
    if (error instanceof Error && error.message === 'MISSING_DEPT_ID') {
      console.error('[ModelsService] 检测到参数缺失，触发强制登出');
      await authService.forceLogout('登录信息不完整，请重新登录');
    }
    // UNAUTHORIZED 错误已经在 apiClient 中处理，这里不需要再处理
    throw error;
  }
}

/**
 * 模型服务
 */
export const modelsService = {
  fetchModelChannels,
};
