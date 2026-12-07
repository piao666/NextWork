/**
 * 天问认证 HTTP 客户端 — 手机号绑定流程（能力一）。
 *
 * 此客户端在认证阶段使用，此时还没有 API key，所以用无认证的 HTTP 请求。
 * 认证完成后获得 JWT，再用 JWT 调 ResetAPIKey 获取 tenant API key。
 *
 * 完整链路：
 *   sendSmsCode → phoneLogin → [phoneLoginConfirm] → [switchTenant] → resetApiKey
 *
 * 接口行为要点（代码验证确认）：
 *   - JWT 在 response body 的 token 字段，不在 header
 *   - ResetAPIKey 响应格式: { success, data: { api_key } }，api_key 在 data.api_key
 *   - 多企业两阶段登录: phoneLogin 返回 nextAction + enterprises
 *   - 私有部署阻断: SendSMSCode/PhoneLogin/PhoneLoginConfirm 在 privateDeploy=true 时返回 400
 */

import {
  TIANWEN_DEFAULT_BASE_URL,
  type TianwenConfig,
  type TianwenConnectResult,
  type TianwenEnterpriseSimple,
  type TianwenLoginResponse,
  type TianwenMembership,
  type TianwenResetApiKeyResponse,
  type TianwenTenant,
  type TianwenUser,
} from '../../../shared/tianwen/constants';

// ---------------------------------------------------------------------------
// 内部工具
// ---------------------------------------------------------------------------

const DEFAULT_TIMEOUT_MS = 30_000;

async function readErrorMessage(response: Response): Promise<string> {
  const body = (await response.json().catch((): null => null)) as {
    error?: unknown;
    message?: unknown;
    detail?: unknown;
  } | null;

  const readMessage = (value: unknown): string | undefined => {
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (!value || typeof value !== 'object') return undefined;

    const nestedMessage = (value as { message?: unknown }).message;
    return typeof nestedMessage === 'string' && nestedMessage.trim()
      ? nestedMessage.trim()
      : undefined;
  };

  return readMessage(body?.error)
    || readMessage(body?.message)
    || readMessage(body?.detail)
    || `HTTP ${response.status}`;
}

function resolveBaseUrl(config?: Partial<TianwenConfig>): string {
  return (config?.baseUrl || TIANWEN_DEFAULT_BASE_URL).replace(/\/+$/, '');
}

async function tianwenFetch(
  url: string,
  body: Record<string, unknown>,
  options?: {
    method?: string;
    jwt?: string;
    baseUrl?: string;
    timeoutMs?: number;
  },
): Promise<Response> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (options?.jwt) {
      headers['Authorization'] = `Bearer ${options.jwt}`;
    }
    return await fetch(url, {
      method: options?.method ?? 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// 认证流程
// ---------------------------------------------------------------------------

export async function tianwenNextWorkConnect(
  accessToken: string,
  baseUrl?: string,
): Promise<TianwenConnectResult> {
  const base = resolveBaseUrl({ baseUrl });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
  try {
    const response = await fetch(`${base}/auth/nextwork-connect`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: '{}',
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`连接天问失败: ${await readErrorMessage(response)}`);
    }
    const body = (await response.json()) as {
      success?: boolean;
      data?: {
        user_id?: string;
        tenant_id?: string | number;
        tenant_name?: string;
        api_key?: string;
        created_user?: boolean;
        created_tenant?: boolean;
      };
    };
    if (body.success === false || !body.data?.api_key || !body.data.tenant_id || !body.data.user_id) {
      throw new Error('连接天问失败: 响应缺少账号或 API Key');
    }
    return {
      userId: body.data.user_id,
      tenantId: String(body.data.tenant_id),
      tenantName: body.data.tenant_name || 'NextWork Workspace',
      apiKey: body.data.api_key,
      createdUser: body.data.created_user === true,
      createdTenant: body.data.created_tenant === true,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 探测天问部署模式（GET /auth/config）。
 *
 * 私有部署模式下 SendSMSCode/PhoneLogin 不可用，需回退到手动配置 API key。
 */
export async function tianwenGetAuthConfig(
  baseUrl?: string,
): Promise<{ privateDeploy: boolean; [key: string]: unknown }> {
  const base = (baseUrl || TIANWEN_DEFAULT_BASE_URL).replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const resp = await fetch(`${base}/auth/config`, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!resp.ok) {
      // 探测失败按非私有部署处理，让后续流程自然报错
      return { privateDeploy: false };
    }
    const data = (await resp.json()) as {
      privateDeploy?: boolean;
      private_deploy?: boolean;
      [key: string]: unknown;
    };
    return {
      ...data,
      privateDeploy: data.privateDeploy ?? data.private_deploy ?? false,
    };
  } catch {
    return { privateDeploy: false };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 发送短信验证码（POST /auth/send-sms-code）。
 */
export async function sendTianwenSmsCode(
  phone: string,
  baseUrl?: string,
): Promise<{ success: boolean; message: string }> {
  const base = resolveBaseUrl({ baseUrl });
  const resp = await tianwenFetch(`${base}/auth/send-sms-code`, {
    mobile: phone,
    agreed_to_terms: true,
  });
  const data = (await resp.json().catch(() => ({}))) as {
    success?: boolean;
    message?: string;
  };
  return {
    success: resp.ok && data.success !== false,
    message: data.message ?? (resp.ok ? '验证码已发送' : `HTTP ${resp.status}`),
  };
}

/**
 * 手机号 + 验证码登录（POST /auth/phone-login）。
 *
 * 可能返回两种情况：
 * 1. 直接登录成功：返回 JWT（在 body.token）
 * 2. 多企业两阶段：返回 nextAction + enterprises，需调 phoneLoginConfirm
 */
export async function tianwenPhoneLogin(
  phone: string,
  code: string,
  baseUrl?: string,
): Promise<TianwenLoginResponse> {
  const base = resolveBaseUrl({ baseUrl });
  const resp = await tianwenFetch(`${base}/auth/phone-login`, {
    phone,
    code,
  });
  const data = (await resp.json().catch(() => ({}))) as TianwenLoginResponse;
  return {
    ...data,
    success: resp.ok && data.success !== false,
  };
}

/**
 * 多企业两阶段登录确认（POST /auth/phone-login-confirm）。
 *
 * 当 phoneLogin 返回 nextAction='select_enterprise' + enterprises 时调用。
 */
export async function tianwenPhoneLoginConfirm(
  preLoginToken: string,
  deptId: number,
  phone: string,
  baseUrl?: string,
): Promise<TianwenLoginResponse> {
  const base = resolveBaseUrl({ baseUrl });
  const resp = await tianwenFetch(`${base}/auth/phone-login-confirm`, {
    preLoginToken,
    deptId,
    phone,
  });
  const data = (await resp.json().catch(() => ({}))) as TianwenLoginResponse;
  return {
    ...data,
    success: resp.ok && data.success !== false,
  };
}

/**
 * 列出用户的 tenant（GET /tenants）。
 */
export async function tianwenGetTenants(
  jwt: string,
  baseUrl?: string,
): Promise<TianwenTenant[]> {
  const base = resolveBaseUrl({ baseUrl });
  const resp = await tianwenFetch(
    `${base}/tenants`,
    {},
    { method: 'GET', jwt, baseUrl },
  );
  if (!resp.ok) {
    throw new Error(`列出 tenant 失败: HTTP ${resp.status}`);
  }
  const data = (await resp.json()) as {
    data?: TianwenTenant[];
  };
  return data.data ?? [];
}

/**
 * 切换 active tenant（POST /auth/switch-tenant）。
 *
 * 多租户用户获取非 home tenant 的 API key 时，需先切换 active tenant。
 * 返回新的 JWT。
 */
export async function tianwenSwitchTenant(
  jwt: string,
  tenantId: number | string,
  baseUrl?: string,
): Promise<{ jwt: string; refreshToken: string }> {
  const base = resolveBaseUrl({ baseUrl });
  const resp = await tianwenFetch(
    `${base}/auth/switch-tenant`,
    { tenantId },
    { jwt },
  );
  if (!resp.ok) {
    throw new Error(`切换 tenant 失败: HTTP ${resp.status}`);
  }
  const data = (await resp.json()) as {
    accessToken?: string;
    refreshToken?: string;
    token?: string;
    refresh_token?: string;
  };
  return {
    jwt: data.accessToken ?? data.token ?? '',
    refreshToken: data.refreshToken ?? data.refresh_token ?? '',
  };
}

/**
 * 重置/获取 tenant API key（POST /tenants/:id/api-key）。
 *
 * ⚠️ 这是轮换操作：旧的 API key 会立即失效。
 * 响应格式: { success, data: { api_key } }，api key 在 data.api_key。
 *
 * PathTenantMatch 守卫：URL 中的 :id 必须与 JWT 中的 active_tenant 一致。
 * 非 home tenant 需先调 switchTenant 切换。
 */
export async function tianwenResetApiKey(
  jwt: string,
  tenantId: string | number,
  baseUrl?: string,
): Promise<string> {
  const base = resolveBaseUrl({ baseUrl });
  const resp = await tianwenFetch(
    `${base}/tenants/${tenantId}/api-key`,
    {},
    { jwt },
  );
  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    throw new Error(`获取 API key 失败: HTTP ${resp.status} ${text}`);
  }
  const data = (await resp.json()) as TianwenResetApiKeyResponse;
  if (!data.success || !data.data?.api_key) {
    throw new Error('获取 API key 失败: 响应缺少 api_key 字段');
  }
  return data.data.api_key;
}

// ---------------------------------------------------------------------------
// 类型导出（供 IPC handler 使用）
// ---------------------------------------------------------------------------

export type {
  TianwenEnterpriseSimple,
  TianwenLoginResponse,
  TianwenMembership,
  TianwenResetApiKeyResponse,
  TianwenTenant,
  TianwenUser,
};
