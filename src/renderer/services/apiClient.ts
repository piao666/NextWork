/**
 * 统一的 API 客户端
 * 提供统一的错误处理、401 拦截等功能
 */

import { authService } from './auth';

export interface ApiRequestOptions {
  timeoutMs?: number;
  url: string;
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
  headers?: Record<string, string>;
  body?: string;
}

export interface ApiResponse<T = any> {
  ok: boolean;
  status: number;
  statusText?: string;
  data: T;
}

/**
 * 将 HTTP 状态码转换为友好的错误提示
 */
function getFriendlyErrorMessage(status: number, statusText?: string): string {
  switch (status) {
    case 429:
      return '请求过于频繁，请稍后重试';
    case 502:
    case 503:
    case 504:
      return '服务暂时不可用，请稍后重试';
    case 500:
      return '服务器内部错误，请稍后重试';
    case 408:
      return '请求超时，请检查网络后重试';
    default:
      if (status >= 500) {
        return '服务器错误，请稍后重试';
      }
      if (status >= 400) {
        return `请求失败（${status}），请重试`;
      }
      return statusText || '网络错误，请重试';
  }
}

/**
 * 统一的 API 请求方法
 * 自动处理 401 错误，触发强制登出
 * 自动将网络错误和服务器错误转换为友好提示
 */
export async function apiRequest<T = any>(options: ApiRequestOptions): Promise<ApiResponse<T>> {
  console.log('[ApiClient] 发起请求:', options.method, options.url);
  console.log('[ApiClient] 请求头:', JSON.stringify(options.headers, null, 2));
  
  try {
    const response = await window.electron.api.fetch({
      ...options,
      headers: options.headers ?? {},
    });
    
    console.log('[ApiClient] 响应状态:', response.status, response.statusText);
    
    // 检查 401 未授权错误
    if (response.status === 401) {
      console.error('[ApiClient] 收到 401 未授权响应，触发强制登出');
      console.error('[ApiClient] 响应数据:', response.data);
      await authService.forceLogout('登录已过期，请重新登录');
      throw new Error('UNAUTHORIZED');
    }
    
    // 检查其他错误状态码（429、502、503、504等）
    if (!response.ok) {
      const friendlyMessage = getFriendlyErrorMessage(response.status, response.statusText);
      console.error('[ApiClient] HTTP 错误:', response.status, friendlyMessage);
      throw new Error(friendlyMessage);
    }
    
    return response;
  } catch (error) {
    console.error('[ApiClient] 请求失败:', error);
    
    // 如果已经是友好错误消息，直接抛出
    if (error instanceof Error) {
      throw error;
    }
    
    // 网络错误或其他未知错误
    throw new Error('网络连接失败，请检查网络后重试');
  }
}

/**
 * 创建带有认证 token 的请求头
 */
export function createAuthHeaders(additionalHeaders?: Record<string, string>): Record<string, string> {
  const accessToken = authService.getAccessToken();
  
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'tenant-id': '1',
    ...additionalHeaders,
  };
  
  if (accessToken) {
    headers['Authorization'] = `Bearer ${accessToken}`;
  }
  
  return headers;
}

/**
 * GET 请求的便捷方法
 */
export async function apiGet<T = any>(url: string, additionalHeaders?: Record<string, string>, options?: Pick<ApiRequestOptions, 'timeoutMs'>): Promise<ApiResponse<T>> {
  return apiRequest<T>({
    ...options,
    url,
    method: 'GET',
    headers: createAuthHeaders(additionalHeaders),
  });
}

/**
 * POST 请求的便捷方法
 */
export async function apiPost<T = any>(
  url: string,
  body?: any,
  additionalHeaders?: Record<string, string>
): Promise<ApiResponse<T>> {
  return apiRequest<T>({
    url,
    method: 'POST',
    headers: createAuthHeaders(additionalHeaders),
    body: body ? JSON.stringify(body) : undefined,
  });
}

/**
 * PUT 请求的便捷方法
 */
export async function apiPut<T = any>(
  url: string,
  body?: any,
  additionalHeaders?: Record<string, string>
): Promise<ApiResponse<T>> {
  return apiRequest<T>({
    url,
    method: 'PUT',
    headers: createAuthHeaders(additionalHeaders),
    body: body ? JSON.stringify(body) : undefined,
  });
}

/**
 * DELETE 请求的便捷方法
 */
export async function apiDelete<T = any>(url: string, additionalHeaders?: Record<string, string>): Promise<ApiResponse<T>> {
  return apiRequest<T>({
    url,
    method: 'DELETE',
    headers: createAuthHeaders(additionalHeaders),
  });
}
