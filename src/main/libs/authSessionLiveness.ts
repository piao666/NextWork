/**
 * 会话探活：终态清除前的「凭证裁判」（workaround，见 main.ts 接线处注释）。
 *
 * 背景（2026-11-06 排障报告 §6.2-1）：model-api(-test) 的 profile-summary 从未接受过
 * zs-admin 签发的 accessToken（两环境累计 248 次采样 0 成功），auth/refresh 对活会话一律
 * 回 `{"code":401,"msg":"账号未登录"}`。客户端把这两个业务接口故障放大成了全场登出
 * （聊天必弹「登录已过期」+ 知识库失联）。本模块用全天 42/42 成功的
 * `enterprise/balance` 兜底裁决：
 *
 * - Alive  —— 凭证有效 → 任何业务接口的故障都**不再有权限**作废登录态；
 * - Dead   —— zs-admin 明确拒认凭证（HTTP 401 或信封 401/40100/40101）→ 才允许清除；
 * - Unknown —— 探不出来（网络/超时/异常响应）→ 探活失败 ≠ 凭证作废，同样不清。
 */

export const AuthSessionLiveness = {
  Alive: 'alive',
  Dead: 'dead',
  Unknown: 'unknown',
} as const;
export type AuthSessionLiveness = (typeof AuthSessionLiveness)[keyof typeof AuthSessionLiveness];

const DEFAULT_PROBE_TIMEOUT_MS = 8_000;

/** zs-admin 把业务错误包在 HTTP 200 信封里；这些都是「凭证被明确拒绝」。 */
const DEAD_ENVELOPE_CODES = new Set([401, 40100, 40101]);

/** 纯判定：探活响应 → Alive / Dead / Unknown（与传输层解耦，便于单测）。 */
export function judgeEnterpriseBalanceLiveness(
  httpStatus: number,
  body: unknown,
): AuthSessionLiveness {
  const envelope = body && typeof body === 'object' && !Array.isArray(body)
    ? body as Record<string, unknown>
    : null;
  const code = typeof envelope?.code === 'number' && Number.isFinite(envelope.code)
    ? envelope.code
    : undefined;
  if (code === 0) return AuthSessionLiveness.Alive;
  if (httpStatus === 401 || (code !== undefined && DEAD_ENVELOPE_CODES.has(code))) {
    return AuthSessionLiveness.Dead;
  }
  return AuthSessionLiveness.Unknown;
}

export interface ProbeAuthSessionLivenessInput {
  /** 注入 fetch（main.ts 用 electron net.fetch；测试用假实现，不引 Electron）。 */
  fetchFn: (url: string, init?: RequestInit) => Promise<Response>;
  /** zs-admin 域名，与刷新端点同源（getNextclawAdminBaseUrl()）。 */
  baseUrl: string;
  /** auth_user 里的部门/企业 ID（balance 接口的 `id` 查询参数）。 */
  departmentId: string;
  accessToken: string;
  timeoutMs?: number;
}

/** 探活永不抛错：任何网络/解析异常都归为 Unknown，由接线处决定语义。 */
export async function probeAuthSessionLiveness(
  input: ProbeAuthSessionLivenessInput,
): Promise<AuthSessionLiveness> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS);
  try {
    const url = `${input.baseUrl.replace(/\/+$/, '')}/admin-api/system/enterprise/balance?id=${encodeURIComponent(input.departmentId)}`;
    const response = await input.fetchFn(url, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        'tenant-id': '1',
        Authorization: `Bearer ${input.accessToken}`,
      },
      signal: controller.signal,
    });
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    return judgeEnterpriseBalanceLiveness(response.status, body);
  } catch {
    return AuthSessionLiveness.Unknown;
  } finally {
    clearTimeout(timer);
  }
}
