import crypto from 'crypto';
import { BrowserWindow } from 'electron';
import http from 'http';

import { loadAuthUrlWithPlaceholder } from '../libs/authWindowPlaceholder';
import {
  attachDingtalkAuthCloseButton,
  dingtalkAuthWebPreferences,
  registerDingtalkAuthCloseChannel,
} from '../libs/dingtalkAuthWindow';
import { startDwsAuthWindowRaiser } from '../libs/dingtalkDwsInstall';
import {
  clearDingtalkToken,
  DingtalkTokenData,
  isAccessTokenValid,
  isRefreshTokenValid,
  loadDingtalkToken,
  saveDingtalkToken,
} from './dingtalkTokenStore';
import { APP_PROFILE } from '../appConstants';
import { coworkLog } from '../libs/coworkLogger';

/** 授权窗排障日志统一走 cowork.log（标签 dingtalk-auth-window），与 [dingtalk-connect]
 *  那条链路按时间对得上。原先这里只有 console.log，落到 main-*.log 且几乎没有
 *  窗口生命周期的记录——客户机报「点了没反应」时，只能看到「开窗」一行。 */
const AUTH_WIN_TAG = 'dingtalk-auth-window';

/** 日志里的地址脱敏：授权链路的 URL 携带 code / token 等凭证，只留 origin+path。 */
function describeUrlForLog(rawUrl: string): string {
  // data: 地址的 pathname 是整段内联内容（授权窗的占位页 / 成功页有几百字符的 HTML），
  // 不能进日志——只报「这是个 data: 页」并带上长度，足够认出是哪一页。
  if (/^data:/i.test(rawUrl)) {
    const mime = /^data:([^,;]*)/i.exec(rawUrl)?.[1] ?? '';
    return `data:${mime}(长度${rawUrl.length})`;
  }
  try {
    const url = new URL(rawUrl);
    const queryKeys = [...url.searchParams.keys()];
    // about: 这类地址没有 origin，url.origin 返回字符串 "null"——直接拼会得到 "nullblank"。
    const origin = url.origin === 'null' ? '' : url.origin;
    return `${origin}${url.pathname}${queryKeys.length ? `?<${queryKeys.join(',')}>` : ''}${url.hash ? '#…' : ''}`;
  } catch {
    return rawUrl.slice(0, 120);
  }
}

/**
 * 授权窗里哪些请求要逐条记进日志。
 *
 * 「点头像 → 登录中 → 转圈后停住」发生在页面发往钉钉服务端的接口调用上，所以
 * xhr / fetch 类（resourceType 'xhr'）必须逐条记，连同状态码与耗时。页面跳转
 * （mainFrame）单独记。其余是脚本、样式、图片、字体等静态资源——它们加载失败
 * 会有单独的「请求出错」记录，成功的不逐条记，否则一次开窗就是几十行噪音。
 */
const QUIET_RESOURCE_TYPES = new Set([
  'stylesheet',
  'script',
  'image',
  'font',
  'media',
  'webSocket',
  'ping',
  'cspReport',
  'object',
  'other',
  'subFrame',
]);

/**
 * DingTalk OAuth (scan-to-authorize) for NextWork.
 *
 * Mirrors qichachaMcpAuth.ts but uses DingTalk's MCP-proxy OAuth flow as
 * reverse-engineered from the dws CLI source (internal/auth/endpoints.go,
 * oauth_helpers.go). Key differences from Qichacha:
 *   - client_id is fetched at runtime from the MCP meta server (not hardcoded).
 *   - No PKCE, no state parameter.
 *   - Token exchange/refresh go through https://mcp.dingtalk.com (no
 *     client_secret locally — the secret is server-side in managed mode).
 *   - We persist access + refresh tokens and auto-refresh, whereas Qichacha
 *     stores only an API key.
 *
 * All network constants below come from the dws source spike:
 *   AuthorizeURL    = https://login.dingtalk.com/oauth2/auth
 *   ClientIDPath     = /cli/clientId            (GET, anonymous)
 *   MCPOAuthTokenPath     = /oauth2/getToken    (POST, code -> tokens)
 *   MCPRefreshTokenPath   = /oauth2/refreshToken (POST)
 *   MCPRevokeTokenPath    = /oauth2/revokeToken  (POST)
 *   Scopes           = "openid corpid"; response_type = "code"; prompt = "consent"
 */

const DINGTALK_LOGIN_URL = 'https://login.dingtalk.com/oauth2/auth';
const DINGTALK_MCP_BASE = 'https://mcp.dingtalk.com';
const DINGTALK_CLIENT_ID_PATH = '/cli/clientId';
const DINGTALK_GET_TOKEN_PATH = '/oauth2/getToken';
const DINGTALK_REFRESH_TOKEN_PATH = '/oauth2/refreshToken';
const DINGTALK_REVOKE_TOKEN_PATH = '/oauth2/revokeToken';
const CALLBACK_PATH = '/callback';
// Covers scan + (when needed) the in-window PAT approve flow: dws waits up to
// 10min for the PAT device-flow approval, so give the combined window the same
// headroom rather than cutting off at the old 5min scan timeout.
const AUTH_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_ACCESS_TOKEN_TTL_SEC = 7200;
const DEFAULT_REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * 测试用 TTL 覆盖：仅 dev/test profile + 显式环境变量同时满足才生效，生产链
 * （prod / dev-prod / 未设置环境变量）永远返回 null、走服务端给的真实 TTL。
 * 用途：把「链接时间」压缩到 ~2 分钟，端到端验证过时/断开/重扫的状态流转。
 *  - NEXTWORK_DINGTALK_ACCESS_TOKEN_TTL_SEC   覆盖 access token TTL（秒）
 *  - NEXTWORK_DINGTALK_REFRESH_TOKEN_TTL_MS   覆盖 refresh token TTL（毫秒）
 * 覆盖值会同时压掉服务端返回的 expiresIn，保证测试时间确定性。
 */
function dingtalkTokenTtlOverrides(): { accessTtlSec: number | null; refreshTtlMs: number | null } {
  if (APP_PROFILE !== 'dev' && APP_PROFILE !== 'test') {
    return { accessTtlSec: null, refreshTtlMs: null };
  }
  const accessRaw = Number(process.env.NEXTWORK_DINGTALK_ACCESS_TOKEN_TTL_SEC);
  const refreshRaw = Number(process.env.NEXTWORK_DINGTALK_REFRESH_TOKEN_TTL_MS);
  return {
    accessTtlSec: Number.isFinite(accessRaw) && accessRaw > 0 ? accessRaw : null,
    refreshTtlMs: Number.isFinite(refreshRaw) && refreshRaw > 0 ? refreshRaw : null,
  };
}

// --- Supplementary PAT (org data permission) flow -----------------------------
// The scan-to-authorize token carries ONLY identity (openid + corpid). Writing
// org data (docs / report / todo) additionally requires "PAT" (permission
// authorization token) bound to the same identity — dws runs this as a second
// step (`pat.batch_plan` → `pat.batch_grant` → device-flow poll). We replicate
// that inside the SAME login window so the user sees one flow instead of two
// separate prompts. Origin: dws internal/pat/chmod.go (RunLoginRecommend-
// Authorization / planLoginRecommend), internal/errors/pat.go (ClassifyMCP-
// ResponseText / PATAuthorizationURL) and internal/app/pat_auth_retry.go
// (pollPatDeviceFlowWithInterval).
const DINGTALK_PAT_SERVER_ID = 'abc3c880fb90f04b52d1426aaf093766e5fc9ec38411688cbb74df42a584d374';
const DINGTALK_MCP_GW_BASE = 'https://mcp-gw.dingtalk.com/server';
const DINGTALK_PAT_DEVICE_POLL_PATH = '/cli/oauth/device/poll';
const PAT_POLL_INTERVAL_MS = 2000;
const PAT_POLL_TIMEOUT_MS = 10 * 60 * 1000;
const PAT_GRANT_TYPE_PERMANENT = 'permanent';
const PAT_CALLER_AUTH_LOGIN_RECOMMEND = 'auth_login_recommend';

/**
 * Marker set on errors that represent the user backing out of the scan flow
 * (closing the auth window or letting it time out) — not a real failure.
 * The connect IPC handler turns this into `{ success: false, cancelled: true }`
 * so the renderer can suppress the red error banner for these expected exits.
 */
export const DINGTALK_AUTH_CANCELLED = 'auth_cancelled';

/** 判断一次 token 失败是不是钉钉「明确拒收」——token 被撤销/客户登出/授权失效
 *  （invalid_grant、HTTP 401 等），区别于瞬断 / 5xx / 限流。只有这种才该清本地
 *  死 token、把卡片翻回「连接」；其余情况宁可多等一轮也不把自己登出
 *  （见 [[dingtalk-mcp-layer-split]]）。 */
export function isDefinitiveTokenFailure(error: unknown): boolean {
  // 服务端 HTTP 200 却拒绝发令牌的形态由 refreshDingtalkToken 打标，优先认标记：
  // 它比文案正则可靠（服务端返回的 code 文案不可枚举）。
  if (error && typeof error === 'object' && (error as Record<string, unknown>)[TOKEN_REJECTED_FLAG] === true) {
    return true;
  }
  const message = error instanceof Error ? error.message : String(error);
  return (
    /invalid_grant|invalid token|invalid_token|invalid_request|unauthorized|access_denied|revok|refresh.*expir|authoriz.*expir|已失效|已过期|已撤销|未授权/i.test(message)
    || /HTTP 401/.test(message)
  );
}

function cancelledError(message: string): Error {
  return Object.assign(new Error(message), { code: DINGTALK_AUTH_CANCELLED });
}

export interface DingtalkAccountInfo {
  corpId: string;
  corpName?: string;
  userId?: string;
  userName?: string;
  expiresAt: number;
  refreshExpiresAt: number;
  /** 扫码后组织数据权限（PAT）是否已拿到。true=一次授权即全功能；
   *  false=只有身份、读写入组织数据（发消息/待办/文档）会缺权限，
   *  需要走 dws CLI 浏览器授权补齐。 */
  patGranted: boolean;
}

interface TokenResponse {
  accessToken?: string;
  refreshToken?: string;
  persistentCode?: string;
  expiresIn?: number;
  corpId?: string;
  corpName?: string;
  userId?: string;
  userName?: string;
  success?: boolean;
  // 服务端业务错误字段。钉钉刷新失败时回的是 HTTP 200 + 业务码（响应里没有
  // accessToken），只解析 accessToken 的话错误消息里就只剩「no access token」，
  // 服务端到底说了什么被吞掉，探活也就认不出这是「已被撤销」。
  code?: string;
  errorCode?: string;
  error?: string;
  message?: string;
  msg?: string;
  // some DingTalk payloads nest data under "result"
  result?: TokenResponse;
}

function trimNonEmpty(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** 把服务端返回的业务错误码/消息拼成一行，供错误消息与日志使用；没有则返回空串。 */
function describeTokenResponseError(tokenResp: TokenResponse): string {
  const code = trimNonEmpty(tokenResp.code)
    ?? trimNonEmpty(tokenResp.errorCode)
    ?? trimNonEmpty(tokenResp.error);
  const message = trimNonEmpty(tokenResp.message) ?? trimNonEmpty(tokenResp.msg);
  return [code, message].filter(Boolean).join(' · ');
}

/** 服务端明确拒绝令牌链的标记：HTTP 200 但响应里没有令牌，这不是网络抖动。 */
const TOKEN_REJECTED_FLAG = 'dingtalkTokenRejected';

/**
 * 构造「服务端已明确拒绝令牌链」的错误。refreshDingtalkToken 用它，
 * isDefinitiveTokenFailure 靠这个标记把「已被钉钉撤销」和「网络抖动」分开——
 * 前者要清 token 让卡片翻回「连接」，后者必须保守保持已连接、绝不误登出。
 */
export const tokenRejectedError = (message: string): Error =>
  Object.assign(new Error(message), { [TOKEN_REJECTED_FLAG]: true });

async function fetchClientId(): Promise<string> {
  const response = await fetch(`${DINGTALK_MCP_BASE}${DINGTALK_CLIENT_ID_PATH}`, {
    headers: { accept: 'application/json' },
    cache: 'no-store',
  });
  const text = await response.text();
  let data: { result?: string; clientId?: string; success?: boolean } | null = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  const clientId = trimNonEmpty(data?.result) || trimNonEmpty(data?.clientId);
  if (!response.ok || !clientId) {
    throw new Error(`Failed to fetch DingTalk client_id: HTTP ${response.status}`);
  }
  return clientId;
}

function startCallbackServer(): Promise<{ redirectUri: string; close: () => void; waitForCode: () => Promise<string> }> {
  return new Promise((resolve, reject) => {
    // Deferred resolved with the OAuth code when DingTalk hits /callback.
    // Failure paths (port-in-use, timeout, window closed) are handled by the
    // outer Promise rejection / the login-flow settle() — no reject needed here.
    let codeResolve: ((code: string) => void) | null = null;
    const codePromise = new Promise<string>(res => {
      codeResolve = res;
    });

    const server = http.createServer((req, res) => {
      const parsed = new URL(req.url || '/', 'http://localhost');
      // 回调是否到达必须落盘：授权页上点完头像后「加载半天没反应」，要能区分
      // 「钉钉根本没跳回本地回调」和「回调到了、但换 token 那一步卡住」。
      // 只记路径与参数名，不记参数值（code 是一次性凭证）。
      coworkLog(
        'INFO',
        AUTH_WIN_TAG,
        `本地回调服务器收到请求 · ${req.method} ${parsed.pathname} · 参数名=[${[...parsed.searchParams.keys()].join(',')}]`,
      );
      if (parsed.pathname !== CALLBACK_PATH) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }
      // DingTalk redirects with ?code=... (response_type=code). We did not send
      // a state parameter, so none is validated here.
      const code = trimNonEmpty(parsed.searchParams.get('code'));
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(
        '<!doctype html><html><head><meta charset="utf-8"><title>NextWork</title></head>' +
        '<body style="font-family:system-ui;display:flex;height:100vh;align-items:center;justify-content:center;margin:0;color:#0f172a">' +
        '<div style="text-align:center"><h2>钉钉授权完成</h2><p>已返回 NextWork，可关闭此窗口。</p></div>' +
        '</body></html>',
      );
      if (code && codeResolve) {
        codeResolve(code);
        codeResolve = null;
      }
    });

    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('Failed to allocate DingTalk callback port'));
        return;
      }
      const redirectUri = `http://127.0.0.1:${address.port}${CALLBACK_PATH}`;
      coworkLog('INFO', AUTH_WIN_TAG, `本地回调服务器已监听 · redirect_uri=${redirectUri}`);
      resolve({
        redirectUri,
        close: () => {
          try { server.close(); } catch { /* ignore close races */ }
        },
        waitForCode: () => codePromise,
      });
    });
  });
}

function buildAuthorizeUrl(clientId: string, redirectUri: string): string {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid corpid',
    prompt: 'consent',
  });
  return `${DINGTALK_LOGIN_URL}?${params.toString()}`;
}

// --- PAT (organization data permission) supplementary authorization ----------
// The scan token only proves identity (openid+corpid). Writing org data (docs /
// report / todo) additionally requires a PAT (permission authorization token)
// bound to the same identity — dws performs this as a dedicated post-login step
// (`pat.batch_plan` -> `pat.batch_grant` -> device-flow poll). We replicate that
// in-app so the user lands in the DingTalk approve page instead of a raw
// CLI_ORG_NOT_AUTHORIZED error. All requests mirror what dws issues: the PAT
// mcp-gw server id + batch tool RPCs (dws internal/pat/chmod.go:RunLogin-
// RecommendAuthorization) and the /cli/oauth/device/poll flow (dws
// internal/app/pat_auth_retry.go:pollPatDeviceFlowWithInterval).

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Port of dws `PATAuthorizationURL` (internal/errors/pat.go): DingTalk's legacy
 * PAT approve page uses a `/fe/old` hash-route form whose query (flowId, userCode)
 * lives in the URL fragment. When needed, rewrite it to the query+hash shape the
 * login page actually accepts so the BrowserWindow lands on the right screen.
 */
function normalizePatAuthUrl(rawUri: string): string {
  let url: URL;
  try {
    url = new URL(rawUri);
  } catch {
    return rawUri;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return rawUri;
  if (!url.pathname.endsWith('/fe/old')) return rawUri;
  if (url.searchParams.get('hash') && url.hash.includes('personalAuthorization')) return rawUri;

  const routeQuery = patAuthRouteQuery(url);
  const flowId = routeQuery.get('flowId');
  const userCode = routeQuery.get('userCode');
  if (!flowId || !userCode) return rawUri;

  const route = `/personalAuthorization?${routeQuery.toString()}`;
  url.searchParams.set('hash', `#${route}`);
  url.hash = route;
  return url.toString();
}

function patAuthRouteQuery(url: URL): URLSearchParams {
  const candidates = [url.hash, url.searchParams.get('hash') ?? ''];
  for (const candidate of candidates) {
    const values = parsePersonalAuthorizationRouteQuery(candidate);
    if (values.get('flowId') && values.get('userCode')) return values;
    try {
      const decoded = decodeURIComponent(candidate);
      if (decoded !== candidate) {
        const values = parsePersonalAuthorizationRouteQuery(decoded);
        if (values.get('flowId') && values.get('userCode')) return values;
      }
    } catch {
      // malformed encoding — try the next candidate
    }
  }
  return new URLSearchParams();
}

function parsePersonalAuthorizationRouteQuery(route: string): URLSearchParams {
  let trimmed = route.trim().replace(/^#/, '');
  const start = trimmed.indexOf('personalAuthorization?');
  if (start < 0) return new URLSearchParams();
  trimmed = trimmed.slice(start + 'personalAuthorization?'.length);
  const cut = trimmed.search(/[?#]/);
  if (cut >= 0) trimmed = trimmed.slice(0, cut);
  try {
    return new URLSearchParams(trimmed);
  } catch {
    return new URLSearchParams();
  }
}

function extractContentText(msg: Record<string, unknown> | null | undefined): string {
  if (!msg) return '';
  const content = msg.result as { content?: Array<{ type?: string; text?: string; json?: unknown }> } | undefined;
  if (content && Array.isArray(content.content)) {
    for (const item of content.content) {
      if (typeof item.text === 'string' && item.text.length > 0) return item.text;
      if (item.json !== undefined) return JSON.stringify(item.json);
    }
  }
  if (msg.error) return typeof msg.error === 'string' ? msg.error : JSON.stringify(msg.error);
  return '';
}

async function parsePatGwResponse(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text();
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { _raw: text.slice(0, 800) } as Record<string, unknown>;
  }
}

/** Issue a JSON-RPC tools/call against the PAT mcp-gw server with the scan token. */
async function patToolsCall(accessToken: string, tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const url = `${DINGTALK_MCP_GW_BASE}/${DINGTALK_PAT_SERVER_ID}`;
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    authorization: `Bearer ${accessToken}`,
    'x-user-access-token': accessToken,
  };
  const body = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: tool, arguments: args },
  });
  const res = await fetch(url, { method: 'POST', headers, body, cache: 'no-store' });
  return parsePatGwResponse(res);
}

/**
 * Replicate dws `planLoginRecommend` (recommend mode): ask the PAT server which
 * scopes are missing for org data access. Returns the still-unauthorized scope
 * list; empty means no supplementary authorization is needed.
 */
async function planPatLoginRecommend(accessToken: string): Promise<string[]> {
  const args = {
    productCodes: [] as string[],
    recommend: true,
    grantType: PAT_GRANT_TYPE_PERMANENT,
    caller: PAT_CALLER_AUTH_LOGIN_RECOMMEND,
    dryRun: true,
  };
  const msg = await patToolsCall(accessToken, 'pat.batch_plan', args);
  const text = extractContentText(msg);
  let data: Record<string, unknown> | undefined;
  try {
    data = (JSON.parse(text) as Record<string, unknown>).data as Record<string, unknown>;
  } catch {
    data = undefined;
  }
  if (!data) return [];
  const raw = data.selectedScopes;
  if (!Array.isArray(raw)) return [];
  return raw.filter((s): s is string => typeof s === 'string');
}

/**
 * Replicate dws `RunLoginRecommendAuthorization`: for the missing scopes run
 * `pat.batch_grant` with startFlow=true (server creates a device-flow approval
 * request). Returns { flowId, authUrl } to drive the user-through-approval, or
 * null when nothing needs additional approval.
 */
async function grantPatLoginRecommend(
  accessToken: string,
  scopes: string[],
): Promise<{ flowId: string; authUrl: string } | null> {
  const args = {
    scopes,
    grantType: PAT_GRANT_TYPE_PERMANENT,
    caller: PAT_CALLER_AUTH_LOGIN_RECOMMEND,
    clientRequestId: `auth-login-recommend-${Date.now()}`,
    startFlow: true,
    noWait: true,
  };
  const msg = await patToolsCall(accessToken, 'pat.batch_grant', args);
  const text = extractContentText(msg);
  let body: Record<string, unknown> | undefined;
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    body = undefined;
  }
    if (!body || body.code !== 'PAT_BATCH_AUTH_PENDING') {
      // 服务端没给出「待审批」流程：把业务码和消息落盘，否则调用方只会看到一个 false。
      coworkLog(
        'INFO',
        AUTH_WIN_TAG,
        `pat.batch_grant 未返回待审批流程 · code=${String(body?.code ?? '(无)')} · msg=${String(body?.message ?? body?.msg ?? '').slice(0, 200)}`,
      );
      return null;
    }
    const data = (body.data ?? {}) as Record<string, string>;
    const authUrl = normalizePatAuthUrl(data.uri || data.authUrl || data.authorizationUrl || '');
    const flowId = data.flowId || '';
    if (!flowId || !authUrl) {
      coworkLog('INFO', AUTH_WIN_TAG, `pat.batch_grant 返回不完整 · 有flowId=${Boolean(flowId)} 有authUrl=${Boolean(authUrl)}`);
      return null;
    }
  return { flowId, authUrl };
}

/**
 * Poll the PAT device-flow status endpoint until APPROVED / REJECTED / EXPIRED.
 * Mirrors dws internal/app/pat_auth_retry.go:pollPatDeviceFlowWithInterval
 * (GET /cli/oauth/device/poll?flowId=..., x-user-access-token header).
 */
async function pollPatDeviceFlow(
  accessToken: string,
  flowId: string,
  isWindowGone: () => boolean,
): Promise<'APPROVED' | 'REJECTED' | 'EXPIRED' | 'CANCELLED'> {
  const url = `${DINGTALK_MCP_BASE}${DINGTALK_PAT_DEVICE_POLL_PATH}?flowId=${encodeURIComponent(flowId)}`;
  const deadline = Date.now() + PAT_POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (isWindowGone()) return 'CANCELLED';
    try {
      const res = await fetch(url, {
        headers: { accept: 'application/json', 'x-user-access-token': accessToken },
        cache: 'no-store',
      });
      if (res.status === 301 || res.status === 302) {
        await sleep(PAT_POLL_INTERVAL_MS); // SSO gateway redirect — keep polling
        continue;
      }
      const body = (await parsePatGwResponse(res)) as Record<string, unknown>;
      const data = (typeof body.data === 'object' && body.data !== null ? body.data : {}) as Record<string, unknown>;
      const status = typeof data.status === 'string' ? data.status.toUpperCase() : '';
      if (status === 'APPROVED' || status === 'REJECTED' || status === 'EXPIRED') {
        return status;
      }
    } catch {
      // transient network error — keep polling
    }
    await sleep(PAT_POLL_INTERVAL_MS);
  }
  return 'EXPIRED';
}

/**
 * Run the supplementary PAT authorization inside the SAME scan window. Returns
 * true when org data permission is confirmed (or was never needed); false when
 * it could not be granted (window closed / rejected / expired) — the caller then
 * still completes login, and org-level errors surface with admin guidance.
 */
export async function runDingtalkPatAuthorization(
  accessToken: string,
  isWindowGone: () => boolean,
  navigate: (url: string) => Promise<void>,
): Promise<boolean> {
  try {
    const missingScopes = await planPatLoginRecommend(accessToken);
    coworkLog('INFO', AUTH_WIN_TAG, `PAT 缺失权限范围=${JSON.stringify(missingScopes)}`);
    if (missingScopes.length === 0) return true;
    const pending = await grantPatLoginRecommend(accessToken, missingScopes);
    if (!pending) return false;
    await navigate(pending.authUrl);
    const result = await pollPatDeviceFlow(accessToken, pending.flowId, isWindowGone);
    coworkLog('INFO', AUTH_WIN_TAG, `PAT 设备流轮询结束 · 结果=${result}`);
    return result === 'APPROVED';
  } catch (error) {
    // PAT 是登录后的补充步骤，失败不阻断登录；但必须落盘——它发生在「换 token
    // 成功」之后、成功页之前，卡在这一步时窗口没有任何界面反馈，用户看到的
    // 就是「点完头像后一直转圈」。网络异常与「服务端不要求补授权」要分得开。
    coworkLog(
      'WARN',
      AUTH_WIN_TAG,
      `PAT 补充授权异常（登录仍按成功继续）：${error instanceof Error ? error.message : String(error)}`,
    );
    return false;
  }
}

async function postMcpJson(path: string, body: Record<string, unknown>): Promise<TokenResponse> {
  const response = await fetch(`${DINGTALK_MCP_BASE}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  const text = await response.text();
  let data: TokenResponse | null = null;
  try {
    data = JSON.parse(text) as TokenResponse;
  } catch {
    data = null;
  }
  if (!response.ok) {
    const msg = (data && (data as { message?: string }).message) || `HTTP ${response.status}`;
    throw new Error(`DingTalk token endpoint ${path} failed: ${msg}`);
  }
  // Some payloads nest the real fields under "result".
  return (data && data.result) ? data.result : (data ?? {});
}

function toTokenData(clientId: string, t: TokenResponse): DingtalkTokenData {
  const accessToken = trimNonEmpty(t.accessToken);
  const refreshToken = trimNonEmpty(t.refreshToken);
  const corpId = trimNonEmpty(t.corpId);
  if (!accessToken || !refreshToken || !corpId) {
    throw new Error('DingTalk token response missing required fields (accessToken/refreshToken/corpId)');
  }
  const overrides = dingtalkTokenTtlOverrides();
  // 测试 TTL 覆盖压过服务端返回的 expiresIn（mcp.dingtalk.com 固定回 7200s）。
  const expiresInSec = overrides.accessTtlSec
    ?? (typeof t.expiresIn === 'number' && t.expiresIn > 0 ? t.expiresIn : DEFAULT_ACCESS_TOKEN_TTL_SEC);
  return {
    clientId,
    accessToken,
    refreshToken,
    persistentCode: trimNonEmpty(t.persistentCode),
    corpId,
    corpName: trimNonEmpty(t.corpName),
    userId: trimNonEmpty(t.userId),
    userName: trimNonEmpty(t.userName),
    expiresAt: Date.now() + expiresInSec * 1000,
    refreshExpiresAt: Date.now() + (overrides.refreshTtlMs ?? DEFAULT_REFRESH_TOKEN_TTL_MS),
  };
}

/** 授权窗的成功页：data URL 内联 Html，风格对齐钉钉官方授权完成页——
 *  白底、居中、系统字体、圆角对勾图标，不另搞一套花哨配色（用户点名要
 *  参考第二个弹窗的样式，即钉钉自家授权完成页那种干净观感）。 */
function buildAuthSuccessPageUrl(userName?: string, corpName?: string): string {
  const who = [trimNonEmpty(userName), trimNonEmpty(corpName)].filter(Boolean).join(' · ');
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
    :root{color-scheme:light}
    *{box-sizing:border-box}
    body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
      background:#f5f6f7;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",
      "Microsoft YaHei","Segoe UI",sans-serif}
    .card{background:#fff;border-radius:8px;padding:56px 72px;text-align:center;
      box-shadow:0 2px 12px rgba(0,0,0,.06)}
    .badge{width:52px;height:52px;margin:0 auto;border-radius:50%;
      background:#00b96b;display:flex;align-items:center;justify-content:center}
    .badge svg{width:26px;height:26px}
    h1{font-size:16px;font-weight:500;color:#1f2329;margin:20px 0 6px}
    p{font-size:13px;color:#86909c;margin:0}
    .tip{margin-top:20px;font-size:12px;color:#a0a4ad}
  </style></head><body><div class="card">
    <div class="badge"><svg viewBox="0 0 24 24" fill="none"><path d="M5 13l4 4L19 7"
      stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
    <h1>授权成功</h1>
    <p>${escapeHtml(who || '钉钉账号')}</p>
    <div class="tip">窗口即将自动关闭</div>
  </div></body></html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Run the in-app scan-to-authorize flow: fetch client_id, open an isolated
 * BrowserWindow with the DingTalk authorize URL (which renders a QR the user
 * scans with the DingTalk mobile app), capture the OAuth code on the local
 * callback, exchange it for tokens, and persist them. Resolves with account
 * info on success.
 */
/**
 * 本机钉钉客户端授权确认窗的层级抬升器，在 A 轨授权窗存活期间的启停管理。
 *
 * 背景（2026-12-02，Windows x64 实测）：用户在应用内授权窗里点自己的头像后，钉钉
 * 网页会唤起**本机钉钉客户端**弹一个「DingTalk-Workspace」确认窗（登录 / 取消登录）。
 * 这个窗由另一条后台进程链路拉起，拿不到前台权，会被压在所有应用下面——用户看不见
 * 它，表现就是「点头像没反应」，钉钉页面轮询 local/login 持续返回 11021 直到用户关窗。
 *
 * 11-03 已经为 B 轨两条链路做了同一个抬升器（dingtalkDwsInstall.startDwsAuthWindowRaiser，
 * 按标题把确认窗抬到前台），但当时只挂在 B 轨。A 轨授权窗同样会触发那个确认窗，
 * 所以这里也要挂，且生命周期必须与授权窗一致：窗口一创建就启动，成功 / 关窗 /
 * 超时任一出口都要停。
 *
 * 做成独立的小类而不是散在 startDingtalkLogin 里的几行：那个函数依赖 Electron 窗口、
 * 本地回调服务器和钉钉接口，整条跑通才能测；启停逻辑单独拎出来才能直接验证
 * 「一定会停、只停一次、只停自己启动的那个」。
 */
export class AuthWindowRaiserScope {
  private raiser: { stop(): void } | null = null;
  private stopped = false;

  constructor(private readonly startRaiser: (durationMs: number) => { stop(): void } | null) {}

  /** 启动抬升器。重复调用无效（以第一次为准）；抬升器不可用（非 win32 / 启动失败）时静默。 */
  start(durationMs: number): void {
    if (this.raiser || this.stopped) return;
    try {
      this.raiser = this.startRaiser(durationMs);
    } catch (error) {
      // 抬升只是辅助，起不来不能影响授权本身——最坏退回原状（确认窗仍压在下面）。
      coworkLog('WARN', AUTH_WIN_TAG, `授权弹窗抬升启动异常（不影响授权）：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** 是否有正在运行的抬升器（启动成功且未停止）。 */
  get active(): boolean {
    return this.raiser !== null;
  }

  /** 停止抬升器。幂等；停过之后 start() 不再生效（授权流程已结束，不该再掀窗）。 */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    const raiser = this.raiser;
    this.raiser = null;
    if (!raiser) return;
    try {
      raiser.stop();
    } catch (error) {
      coworkLog('WARN', AUTH_WIN_TAG, `授权弹窗抬升停止异常（不影响授权）：${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

export async function startDingtalkLogin(parentWindow?: BrowserWindow | null): Promise<DingtalkAccountInfo> {
  const clientId = await fetchClientId();
  const callbackServer = await startCallbackServer();
  let authWindow: BrowserWindow | null = null;
  let timeout: NodeJS.Timeout | null = null;
  // 抬升本机钉钉客户端的授权确认窗，与授权窗同生命周期（见 AuthWindowRaiserScope 注释）。
  const windowRaiser = new AuthWindowRaiserScope(startDwsAuthWindowRaiser);

  try {
    const authorizeUrl = buildAuthorizeUrl(clientId, callbackServer.redirectUri);
    console.log('[DingTalk] opening OAuth login window');

    return await new Promise<DingtalkAccountInfo>((resolve, reject) => {
      let settled = false;
      const settle = (error: Error | null, account?: DingtalkAccountInfo) => {
        if (settled) return;
        settled = true;
        if (timeout) clearTimeout(timeout);
        callbackServer.close();
        windowRaiser.stop();
        if (authWindow && !authWindow.isDestroyed()) authWindow.close();
        if (error) reject(error);
        else resolve(account!);
      };

      authWindow = new BrowserWindow({
        width: 960,
        height: 720,
        parent: parentWindow || undefined,
        modal: true,
        // 不显示系统标题栏/右上角系统按钮（只留应用内注入的 ✕ 关闭，
        // 避免 Windows 右上角系统关闭与应用内 ✕ 并存看着乱）
        frame: false,
        title: '钉钉授权登录',
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          partition: `dingtalk-auth-${crypto.randomUUID()}`,
          ...dingtalkAuthWebPreferences(),
        },
      });
      // 扫码窗右上角给个 ✕ 关闭按钮（页面是远端钉钉页，直接 window.close()
      // 无效，靠 preload 桥接 IPC 关窗）；同时注册唯一的 IPC 关窗通道。
      registerDingtalkAuthCloseChannel();
      attachDingtalkAuthCloseButton(authWindow);

      // --- 以下全部是排障埋点，只记日志、不改变任何流程 ---
      // 背景（1202）：用户点「连接」→ 授权窗打开 → 点自己头像授权后「加载半天没反应」，
      // 而 cowork.log 停在「弹应用内扫码窗」之后再无记录——既没有成功、也没有失败，
      // 窗口内部发生了什么完全看不见。下面把窗口的加载结果、每次导航、页面发出的
      // 失败请求、渲染进程异常逐项落盘，日志能直接回答卡在哪一步。
      const wc = authWindow.webContents;
      const startedAt = Date.now();
      const elapsed = (): string => `${((Date.now() - startedAt) / 1000).toFixed(1)}s`;

      wc.on('did-start-loading', () => {
        coworkLog('INFO', AUTH_WIN_TAG, `[${elapsed()}] did-start-loading`);
      });

      wc.on('did-stop-loading', () => {
        coworkLog('INFO', AUTH_WIN_TAG, `[${elapsed()}] did-stop-loading · 当前地址=${describeUrlForLog(wc.getURL())}`);
      });

      /**
       * 记录钉钉登录接口返回内容的摘要（1202）。
       *
       * webRequest 的 onCompleted 只给状态码与响应头，拿不到响应体。「点头像后
       * local/login 每次 5 秒返回 200 却没登录上」到底是服务端说了什么，必须读响应体。
       *
       * 为什么用调试器接口而不是往页面里注入脚本：注入要等页面加载完，而登录页
       * 在加载完成之前就已经发出了 local/login（1202 实测：请求在 3.2s 发出，
       * did-finish-load 在 3.2s 之后才到），包 fetch 的脚本装上去时请求早已发完。
       * 调试器接口在网络层工作，窗口一创建就 attach，不依赖页面时机。
       *
       * 凭证保护：字段名含 token / secret / cookie / ticket / session / sign / key / 密码
       * 字样的，以及 authCode 这类令牌字段，一律只记「<hidden>」。
       * 放行的两类（都不是凭证，而是排障必须看到的）：errorCode / errorMsg 是服务端的
       * 状态码与提示；local_confirm.htm 链接是给人打开的确认页地址。整体截断到 1500 字符。
       */
      try {
        const debuggerApi = wc.debugger;
        // 请求 id -> 脱敏后的地址。只登记登录相关接口，其余请求不占内存。
        const loginRequestIdToUrl = new Map<string, string>();
        const isDingtalkLoginApi = (url: string): boolean =>
          /login\.dingtalk\.com\/oauth2\/(local\/login|local\/query_user|login_with_qr|local\/generate_code)[?/]/.test(url);
        const summarizeResponseBody = (text: string): string => {
          const SENSITIVE = /token|secret|cookie|auth|ticket|session|sign|key|pwd|password/i;
          const redact = (value: unknown, name: string, depth: number): unknown => {
            if (value === null || value === undefined) return value;
            if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
              if (typeof value === 'string' && SENSITIVE.test(name)) return '<hidden>';
              // errorCode / errorMsg 这类字段名带 code 但不是凭证（上面已从 SENSITIVE 去掉 code），
              // 只有真正的授权码 authCode 会被 auth 规则命中。
              if (typeof value === 'string' && value.length > 200) return `${value.slice(0, 200)}…`;
              return value;
            }
            if (depth >= 3) return Array.isArray(value) ? '[…]' : '{…}';
            if (Array.isArray(value)) return value.slice(0, 3).map(item => redact(item, '', depth + 1));
            if (typeof value === 'object') {
              const out: Record<string, unknown> = {};
              let count = 0;
              for (const key of Object.keys(value as Record<string, unknown>)) {
                if (count++ >= 20) {
                  out.__more__ = '…';
                  break;
                }
                out[key] = redact((value as Record<string, unknown>)[key], key, depth + 1);
              }
              return out;
            }
            return String(value);
          };
          let summary: string;
          try {
            summary = JSON.stringify(redact(JSON.parse(text), '', 0));
          } catch {
            // 不是 JSON（比如网关返回的登录页 HTML）：只报长度与开头，原文可能带凭证。
            summary = `(非JSON, 长度${text.length}) ${text.replace(/\s+/g, ' ').slice(0, 120)}`;
          }
          return summary.length > 1500 ? `${summary.slice(0, 1500)}…` : summary;
        };
        /** 从响应体里把「本机确认页」链接原样取出来，单独打一行、不截断。
         *  优先走 JSON 解析取 result 字段——解析后 JSON 里的转义斜杠已经还原成普通斜杠；
         *  解析不了（或字段不在 result 下）再用正则在整个文本里找，并把 \/ 还原。 */
        const CONFIRM_URL_PATTERN = 'https://login.dingtalk.com/oauth2/local_confirm.htm';
        const extractConfirmUrl = (text: string): string | null => {
          const normalize = (value: string): string => value.split('\\/').join('/').replace(/[^\w\-./?=&%:+#,]/g, '');
          const startsWithConfirm = (value: unknown): string | null =>
            typeof value === 'string' && normalize(value).startsWith(CONFIRM_URL_PATTERN) ? normalize(value) : null;
          try {
            const parsed = JSON.parse(text) as { result?: unknown };
            const direct = startsWithConfirm(parsed.result);
            if (direct) return direct;
          } catch {
            // 不是 JSON，走下面的全文查找
          }
          const index = normalize(text).indexOf(CONFIRM_URL_PATTERN);
          if (index < 0) return null;
          return startsWithConfirm(normalize(text).slice(index));
        };
        debuggerApi.attach('1.3');
        debuggerApi.on('message', (_event, method, params) => {
          try {
            if (method === 'Network.requestWillBeSent') {
              const p = params as { requestId: string; request: { url: string } };
              if (isDingtalkLoginApi(p.request.url)) {
                loginRequestIdToUrl.set(p.requestId, describeUrlForLog(p.request.url));
              }
              return;
            }
            if (method !== 'Network.loadingFinished') return;
            const { requestId } = params as { requestId: string };
            const url = loginRequestIdToUrl.get(requestId);
            if (!url) return;
            loginRequestIdToUrl.delete(requestId);
            void debuggerApi
              .sendCommand('Network.getResponseBody', { requestId })
              .then((result: { body?: string; base64Encoded?: boolean }) => {
                const body = result.base64Encoded ? Buffer.from(result.body ?? '', 'base64').toString('utf8') : (result.body ?? '');
                // 确认页链接单独打一整行、不截断：本机钉钉客户端没弹出确认窗时，
                // 把这一行复制到浏览器打开，就能在网页上完成确认。
                const confirmUrl = extractConfirmUrl(body);
                if (confirmUrl) {
                  coworkLog('INFO', AUTH_WIN_TAG, `[${elapsed()}] 本机确认页链接（复制到浏览器打开可完成确认）· ${confirmUrl}`);
                }
                coworkLog('INFO', AUTH_WIN_TAG, `[${elapsed()}] 接口返回 · ${url} · ${summarizeResponseBody(body)}`);
              })
              .catch((reason: unknown) => {
                coworkLog('WARN', AUTH_WIN_TAG, `[${elapsed()}] 接口返回体读取失败 · ${url} · ${reason instanceof Error ? reason.message : String(reason)}`);
              });
          } catch (error) {
            coworkLog('WARN', AUTH_WIN_TAG, `[${elapsed()}] 响应体记录异常：${error instanceof Error ? error.message : String(error)}`);
          }
        });
        void debuggerApi.sendCommand('Network.enable').catch((reason: unknown) => {
          coworkLog('WARN', AUTH_WIN_TAG, `[${elapsed()}] 调试器 Network.enable 失败：${reason instanceof Error ? reason.message : String(reason)}`);
        });
        coworkLog('INFO', AUTH_WIN_TAG, `[${elapsed()}] 响应体记录已就绪（调试器接口）`);
      } catch (error) {
        coworkLog('WARN', AUTH_WIN_TAG, `[${elapsed()}] 响应体记录初始化失败：${error instanceof Error ? error.message : String(error)}`);
      }
      // 加载失败：错误码 + 失败地址 + 是否主帧。原先没有任何监听，页面打不开是静默的。
      wc.on('did-fail-load', (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
        coworkLog(
          'WARN',
          AUTH_WIN_TAG,
          `[${elapsed()}] did-fail-load · code=${errorCode}(${errorDescription}) · mainFrame=${isMainFrame} · url=${describeUrlForLog(validatedURL)}`,
        );
      });
      // 每次导航：isInPlace=页内路由（登录页是 SPA，点头像多走页内跳转）、isMainFrame。
      // 想知道「点完头像到底跳没跳」，看这一条的时间序列。
      wc.on('did-start-navigation', (_event, url, isInPlace, isMainFrame) => {
        coworkLog(
          'INFO',
          AUTH_WIN_TAG,
          `[${elapsed()}] did-start-navigation · inPlace=${isInPlace} mainFrame=${isMainFrame} · ${describeUrlForLog(url)}`,
        );
      });
      wc.on('did-navigate', (_event, url, httpResponseCode, httpStatusText) => {
        coworkLog(
          'INFO',
          AUTH_WIN_TAG,
          `[${elapsed()}] did-navigate · http=${httpResponseCode}${httpStatusText ? ` ${httpStatusText}` : ''} · ${describeUrlForLog(url)}`,
        );
      });
      wc.on('did-navigate-in-page', (_event, url, isMainFrame) => {
        coworkLog('INFO', AUTH_WIN_TAG, `[${elapsed()}] did-navigate-in-page · mainFrame=${isMainFrame} · ${describeUrlForLog(url)}`);
      });
      wc.on('did-finish-load', () => {
        coworkLog('INFO', AUTH_WIN_TAG, `[${elapsed()}] did-finish-load · ${describeUrlForLog(wc.getURL())}`);
      });
      wc.on('did-finish-load', () => {
        // 页面标题是判断「停在哪一步」最直观的线索（二维码页 / 头像授权页 / 空白页）。
        setTimeout(() => {
          if (wc.isDestroyed()) return;
          coworkLog('INFO', AUTH_WIN_TAG, `[${elapsed()}] 页面标题="${wc.getTitle().slice(0, 80)}"`);
        }, 1500);
      });
      // 渲染进程崩溃/无响应：页面「点了没反应」也可能是渲染进程已经挂了。
      wc.on('render-process-gone', (_event, details) => {
        coworkLog(
          'WARN',
          AUTH_WIN_TAG,
          `[${elapsed()}] render-process-gone · reason=${details.reason} exitCode=${details.exitCode}`,
        );
      });
      wc.on('unresponsive', () => {
        coworkLog('WARN', AUTH_WIN_TAG, `[${elapsed()}] 页面无响应(unresponsive)`);
      });
      // 页面发出的网络请求。全部接口调用（xhr）逐条记：地址、状态码、耗时。
      // 为什么连成功的也要记（1202）：用户点头像后显示「登录中」转圈然后停住，
      // 而当时的埋点只记失败请求——日志里一行都没有，分不清是「接口失败」「接口
      // 成功但页面没继续」还是「压根没发请求」。三个都要能看到才判断得了。
      //
      // 注意：webRequest 的监听按 session 计、每种事件只能挂一个（后挂的覆盖先挂的），
      // 所以这里必须改写现有的 onCompleted / onErrorOccurred，不能再另外加一个。
      //
      // 耗时：onCompleted 只给结束时间戳，开始时间靠 onBeforeRequest 按请求 id 记下来。
      // onBeforeRequest 的回调必须调用 callback({}) 放行，漏掉会让所有请求挂住。
      const requestStartedAt = new Map<number, number>();
      const describeRequest = (details: { id: number; url: string; method: string; resourceType: string; timestamp: number }): string => {
        const startedAt = requestStartedAt.get(details.id);
        requestStartedAt.delete(details.id);
        return `#${details.id} ${details.method} ${describeUrlForLog(details.url)}${startedAt !== undefined ? ` · ${details.timestamp - startedAt}ms` : ''}`;
      };
      wc.session.webRequest.onBeforeRequest(
        { urls: ['http://*/*', 'https://*/*'] },
        (details, callback) => {
          requestStartedAt.set(details.id, details.timestamp);
          if (QUIET_RESOURCE_TYPES.has(details.resourceType)) {
            callback({});
            return;
          }
          coworkLog('INFO', AUTH_WIN_TAG, `[${elapsed()}] 请求发出 · ${details.resourceType} #${details.id} ${details.method} ${describeUrlForLog(details.url)}`);
          callback({});
        },
      );
      wc.session.webRequest.onCompleted(
        { urls: ['http://*/*', 'https://*/*'] },
        (details) => {
          if (QUIET_RESOURCE_TYPES.has(details.resourceType)) return;
          coworkLog(
            details.statusCode >= 400 ? 'WARN' : 'INFO',
            AUTH_WIN_TAG,
            `[${elapsed()}] 请求完成 · http=${details.statusCode}${details.fromCache ? ' (缓存)' : ''} · ${details.resourceType} ${describeRequest(details)}`,
          );
        },
      );
      wc.session.webRequest.onErrorOccurred((details) => {
        // 静态资源出错也记：字体、脚本加载失败同样可能让页面行为异常。
        // net::ERR_ABORTED 多为页面正常取消的请求（跳转时中断旧请求），单独标出来免得误判。
        const aborted = details.error === 'net::ERR_ABORTED';
        coworkLog(
          aborted ? 'INFO' : 'WARN',
          AUTH_WIN_TAG,
          `[${elapsed()}] 请求出错 · ${details.error} · ${details.resourceType} ${describeRequest(details)}${aborted ? '（通常是跳转时取消，未必异常）' : ''}`,
        );
      });
      // 页面自己的 console 报错与未捕获异常。window.dingtalkAuthClose 是我们注入的，
      // 报错里出现它说明是关窗按钮的问题而非钉钉页面的问题。
      // WebContents 的 console-message 只有一个签名：(event, level, message, line, sourceId)。
      // level 是数字 0~3（verbose / info / warning / error）。注意别跟 ServiceWorkers
      // 同名事件的 (event, details) 签名搞混——那是另一个类的方法。只留 warning(2)、error(3)。
      wc.on('console-message', (_event, level, message, line, sourceId) => {
        if (level < 2) return;
        const text = String(message);
        coworkLog(
          'WARN',
          AUTH_WIN_TAG,
          `[${elapsed()}] 页面console.${level >= 3 ? 'error' : 'warn'} · ${text.slice(0, 400)} · 来源=${describeUrlForLog(sourceId)}:${line}`,
        );
      });
      coworkLog(
        'INFO',
        AUTH_WIN_TAG,
        `授权窗已创建（parent=${parentWindow ? '有' : '无'}）· 即将加载 ${describeUrlForLog(authorizeUrl)} · preload=${dingtalkAuthWebPreferences().preload ? '有' : '无'}`,
      );
      // --- 排障埋点结束 ---

      // 抬升本机钉钉客户端的授权确认窗（见 AuthWindowRaiserScope 注释）。授权窗一创建就
      // 启动：确认窗可能在页面加载完成前就被唤起。时长略大于授权超时——真正的停止点
      // 是 settle()，这里只是兜底（settle() 万一没走到，脚本自己也会到期退出）。
      windowRaiser.start(AUTH_TIMEOUT_MS + 30_000);
      if (windowRaiser.active) {
        coworkLog('INFO', AUTH_WIN_TAG, '授权弹窗抬升已启动（A 轨授权窗存活期间）');
      }

      authWindow.on('closed', () => {
        authWindow = null;
        coworkLog('INFO', AUTH_WIN_TAG, `[${elapsed()}] 授权窗已关闭（登录尚未完成）`);
        settle(cancelledError('DingTalk authorization window was closed before login completed.'));
      });

      timeout = setTimeout(() => {
        coworkLog('WARN', AUTH_WIN_TAG, `[${elapsed()}] 授权超时（${AUTH_TIMEOUT_MS / 1000}s）· 最后地址=${describeUrlForLog(wc.isDestroyed() ? '' : wc.getURL())}`);
        settle(cancelledError('DingTalk authorization timed out.'));
      }, AUTH_TIMEOUT_MS);

      // Wait for the OAuth code on the local callback, then exchange.
      callbackServer.waitForCode().then(async code => {
        try {
          // 回调到了之后每一步的耗时都要落盘：从「钉钉跳回本地」到「窗口关上」
          // 中间有换 token、PAT 补充授权、成功页三段，卡在哪段靠时间差看。
          coworkLog('INFO', AUTH_WIN_TAG, `[${elapsed()}] 已拿到授权 code，开始换 token`);
          const tokenStartedAt = Date.now();
          const tokenResp = await postMcpJson(DINGTALK_GET_TOKEN_PATH, {
            clientId,
            authCode: code,
            grantType: 'authorization_code',
          });
          coworkLog(
            'INFO',
            AUTH_WIN_TAG,
            `换 token 返回（${Date.now() - tokenStartedAt}ms）· 有accessToken=${Boolean(trimNonEmpty(tokenResp.accessToken))} · 业务码=${describeTokenResponseError(tokenResp) || '(无)'}`,
          );
          const tokenData = toTokenData(clientId, tokenResp);
          coworkLog(
            'INFO',
            AUTH_WIN_TAG,
            `[${elapsed()}] 登录成功 · corpId=${tokenData.corpId} user=${tokenData.userName ?? tokenData.userId ?? '(未返回)'}`,
          );
          // Supplementary PAT org-permission authorization, INSIDE the same
          // window: after the QR scan confirms identity, if the org requires
          // an extra data-access grant we jump straight to DingTalk's approve
          // page and wait for it — the user never sees a second prompt box.
          // 成败带回给调用方：PAT 未通过时登录仍算成功，但功能缺组织数据
          // 权限——handler 据此提示需要走 dws CLI 补齐（见 [[dingtalk-mcp-layer-split]]）。
          let patGranted = true;
          if (authWindow && !authWindow.isDestroyed()) {
            const patStartedAt = Date.now();
            coworkLog('INFO', AUTH_WIN_TAG, `[${elapsed()}] 开始 PAT 补充授权`);
            patGranted = await runDingtalkPatAuthorization(
              tokenData.accessToken,
              () => !authWindow || authWindow.isDestroyed(),
              async url => {
                if (authWindow && !authWindow.isDestroyed()) {
                  coworkLog('INFO', AUTH_WIN_TAG, `[${elapsed()}] PAT 授权页跳转 · ${describeUrlForLog(url)}`);
                  await authWindow.loadURL(url);
                }
              },
            );
            coworkLog(
              'INFO',
              AUTH_WIN_TAG,
              `[${elapsed()}] PAT 补充授权结束（${Date.now() - patStartedAt}ms）· patGranted=${patGranted}`,
            );
          } else {
            coworkLog('INFO', AUTH_WIN_TAG, `[${elapsed()}] 窗口已不在，跳过 PAT 补充授权`);
          }
          // PAT 结果随 token 持久化：后续「已认证秒回」（不重新扫码）时也能
          // 区分「全权限」与「仅身份、需 CLI 补齐」，让卡片状态与真实能力一致。
          saveDingtalkToken({ ...tokenData, patGranted });
          coworkLog('INFO', AUTH_WIN_TAG, `[${elapsed()}] token 已保存（patGranted=${patGranted}），准备显示成功页`);
          // 扫码/授权完成后停一帧展示成功态再关窗——B 轨 dws 的授权页有明确的
          // 「授权成功」反馈，A 轨之前是收完 code 直接关窗，用户只看到弹窗凭空
          // 消失。这里在同窗内覆写一个成功页，停留约 1 秒再关闭，两种方式观感对齐。
          if (authWindow && !authWindow.isDestroyed()) {
            try {
              await authWindow.loadURL(buildAuthSuccessPageUrl(tokenData.userName, tokenData.corpName));
              coworkLog('INFO', AUTH_WIN_TAG, `[${elapsed()}] 成功页已显示`);
              await new Promise(resolve => setTimeout(resolve, 1200));
            } catch (error) {
              // 窗口已被用户手动关掉/加载失败：不影响登录结果，正常收尾。
              coworkLog('WARN', AUTH_WIN_TAG, `[${elapsed()}] 成功页加载失败（不影响登录结果）：${error instanceof Error ? error.message : String(error)}`);
            }
          }
          coworkLog('INFO', AUTH_WIN_TAG, `[${elapsed()}] 登录流程收尾，关闭授权窗`);
          settle(null, {
            corpId: tokenData.corpId,
            corpName: tokenData.corpName,
            userId: tokenData.userId,
            userName: tokenData.userName,
            expiresAt: tokenData.expiresAt,
            refreshExpiresAt: tokenData.refreshExpiresAt,
            patGranted,
          });
        } catch (error) {
          coworkLog(
            'ERROR',
            AUTH_WIN_TAG,
            `[${elapsed()}] 拿到 code 后的处理失败：${error instanceof Error ? error.message : String(error)}`,
          );
          settle(error instanceof Error ? error : new Error(String(error)));
        }
      }).catch(error => {
        coworkLog('ERROR', AUTH_WIN_TAG, `[${elapsed()}] 等待回调异常：${error instanceof Error ? error.message : String(error)}`);
        settle(error instanceof Error ? error : new Error(String(error)));
      });

      // 首次加载的结果原先被丢弃（只 .catch 不记成功），页面到底加载成没成
      // 无从得知。成功时同样记一条，并带上结束地址——若授权页被服务端换成了
      // 别的地址，这一行就是线索。
      loadAuthUrlWithPlaceholder(authWindow, authorizeUrl, {
        text: '正在打开钉钉扫码授权页…',
        hint: '首次加载需要几秒',
      }).then(
        () => {
          if (wc.isDestroyed()) return;
          coworkLog('INFO', AUTH_WIN_TAG, `[${elapsed()}] 授权页 loadURL 完成 · 当前地址=${describeUrlForLog(wc.getURL())}`);
        },
        (error: unknown) => {
          coworkLog(
            'ERROR',
            AUTH_WIN_TAG,
            `[${elapsed()}] 授权页 loadURL 失败：${error instanceof Error ? error.message : String(error)}`,
          );
          settle(error instanceof Error ? error : new Error(String(error)));
        },
      );
    });
  } catch (error) {
    callbackServer.close();
    // 正常情况下抬升器在 settle() 里已停；这里兜住「进了 Promise 构造函数、启动了
    // 抬升器、之后同步抛错」的情况（stop 幂等，多调无害）。
    windowRaiser.stop();
    if (authWindow && !authWindow.isDestroyed()) authWindow.close();
    throw error;
  }
}

/**
 * Refresh the access token using the stored refresh token. Returns the new
 * access token. Throws if the refresh token is expired/invalid (caller should
 * re-run startDingtalkLogin).
 */
export async function refreshDingtalkToken(): Promise<string> {
  const stored = loadDingtalkToken();
  if (!stored) throw new Error('DingTalk: not logged in.');
  if (!isRefreshTokenValid(stored)) {
    throw new Error('DingTalk: refresh token expired, re-login required.');
  }
  const tokenResp = await postMcpJson(DINGTALK_REFRESH_TOKEN_PATH, {
    clientId: stored.clientId,
    refreshToken: stored.refreshToken,
    grantType: 'refresh_token',
  });
  const accessToken = trimNonEmpty(tokenResp.accessToken);
  if (!accessToken) {
    // 走到这里说明 refresh 请求本身成功（HTTP 200）、服务端却不肯给 access token
    // ——这是服务端对令牌链的明确拒绝，不是网络抖动。必须带上服务端的 code/message，
    // 否则 isDefinitiveTokenFailure 认不出这个形态，探活返回 'unknown'，卡片就会
    // 停在假的「已连接」，而引擎侧每次取 token 都是 401（用户实测：卡片绿色、
    // 对话里连续 12 次工具调用失败自动停止）。
    const serverError = describeTokenResponseError(tokenResp);
    console.warn(`[DingTalk] refresh rejected by server${serverError ? `: ${serverError}` : ' (empty response)'}.`);
    throw tokenRejectedError(
      `DingTalk: refresh returned no access token.${serverError ? ` Server said: ${serverError}` : ''}`,
    );
  }
  const overrides = dingtalkTokenTtlOverrides();
  const expiresInSec = overrides.accessTtlSec
    ?? (typeof tokenResp.expiresIn === 'number' && tokenResp.expiresIn > 0 ? tokenResp.expiresIn : DEFAULT_ACCESS_TOKEN_TTL_SEC);
  const refreshedRefresh = trimNonEmpty(tokenResp.refreshToken) || stored.refreshToken;
  const updated: DingtalkTokenData = {
    ...stored,
    accessToken,
    refreshToken: refreshedRefresh,
    persistentCode: trimNonEmpty(tokenResp.persistentCode) ?? stored.persistentCode,
    corpName: trimNonEmpty(tokenResp.corpName) ?? stored.corpName,
    userId: trimNonEmpty(tokenResp.userId) ?? stored.userId,
    userName: trimNonEmpty(tokenResp.userName) ?? stored.userName,
    expiresAt: Date.now() + expiresInSec * 1000,
    refreshExpiresAt: stored.refreshExpiresAt,
  };
  saveDingtalkToken(updated);
  return accessToken;
}

/**
 * 共享同一个进行中的 refresh：网关会为每个 mcp-gw server 各取一次 token（实测
 * 一次断线是 28~30 路并发），不去重就是同毫秒打 30 个 /oauth2/refreshToken 到钉钉——
 * 既浪费、又可能触发限流，而且多路各自回写 token 会互相覆盖。失败结果同样共享，
 * 调用方一起拿到同一个 rejection。
 */
let inFlightTokenRefresh: Promise<string> | null = null;

/**
 * Return a valid access token, refreshing first if the cached one is near
 * expiry. Throws if the user must re-scan (refresh token expired / no token).
 */
export async function getValidDingtalkAccessToken(): Promise<string> {
  const stored = loadDingtalkToken();
  if (!stored) throw new Error('DingTalk: not logged in.');
  if (isAccessTokenValid(stored)) return stored.accessToken;
  if (inFlightTokenRefresh) return inFlightTokenRefresh;
  inFlightTokenRefresh = refreshDingtalkToken().finally(() => {
    inFlightTokenRefresh = null;
  });
  return inFlightTokenRefresh;
}

/**
 * Best-effort userName fill for the receipt identity.
 *
 * 走过的弯路（0927 实测闭环，别再回头）：OAuth token 交换 /oauth2/getToken 只回
 * corp 字段（日志恒为 user=undefined），于是回执退化成「发送者：<企业名>」；随后改成
 * 打钉钉 OpenAPI `api.dingtalk.com/v1.0/contact/users/me`（header 用
 * `x-acs-dingtalk-access-token`）—— header 名是对的，但**那条路永远走不通**：
 * getToken 换回来的是 mcp-gw 自己的 access token，受众是
 * https://mcp-gw.dingtalk.com/server/**。证据：用刚从本地桥取到的真 token 直打
 * users/me 仍是 400 `InvalidAuthentication 不合法的access_token`，而**同一个 token**
 * 打 mcp-gw 返回 200 + 52 个工具；全量日志里 `identity enriched via users/me` 命中
 * 0 次、失败 4 次（即从未成功过一次）。正解是问 mcp-gw 自己：通讯录 server 的
 * get_current_user_profile 返回 `orgEmployeeModel.orgUserName`（本人姓名）与 userId
 * —— 服务端本来就知道「我」是谁（所有 send_*_as_user 都按当前用户执行）。
 *
 * Runs in the MAIN process (the .mjs gateway can't log — stdout is the MCP protocol
 * channel), called from mcpRuntime's token callback, result persisted into the token store.
 */
/**
 * 失败后的重试冷却。原实现是进程级 once 布尔：第一次失败就整进程放弃，
 * 一旦那一次恰好赶上网络抖动/刚落地的 token，回执就永久退化成企业名
 * （0926 实测：22:06:01 失败一次后，22:59 那轮连请求都没再发过）。
 * 改成冷却窗口：频繁调用的链路上不会每次 tools/call 都打网络，但过一会儿
 * 还能自愈；成功拿到名字后写进 token store，后续走 stored.userName 短路。
 */
let userNameEnrichRetryAt = 0;
const USER_NAME_ENRICH_RETRY_MS = 5 * 60 * 1000;

/** 通讯录 server 的 id（mcp-gw 28 个 server 之一）。id 在 dws.exe 里没有产品标签，
 *  这个值是实测认定的：只有它暴露 get_current_user_profile。 */
const DINGTALK_CONTACT_SERVER_ID =
  'db4b26cb38ea6a8739ad55d1997fa1da608cd36b33a6cf0f77884f70c49382fe';
/** mcp-gw 可能把响应挂成长连接，不加中止会让调用永不 settle。30s 与 gateway 侧一致。 */
const DINGTALK_SELF_PROFILE_TIMEOUT_MS = 30 * 1000;

/**
 * 取「当前登录用户」的姓名 + userId。只取这两项，不落手机号/邮箱（响应里还有
 * orgUserMobile、orgAuthEmail 等，不需要就别存）。
 */
async function fetchDingtalkSelfProfile(
  accessToken: string,
): Promise<{ userName?: string; userId?: string } | undefined> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DINGTALK_SELF_PROFILE_TIMEOUT_MS);
  try {
    const resp = await fetch(`${DINGTALK_MCP_GW_BASE}/${DINGTALK_CONTACT_SERVER_ID}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        // mcp-gw 要求客户端显式接受 application/json，否则直接回
        // -32600 "Not Acceptable: Client must accept application/json"（实测）。
        accept: 'application/json',
        // 两个 header 都带：authorization 是标准 MCP OAuth，x-user-access-token 是
        // mcp-gw 自家约定（同 dingtalkMcpGatewayServer 的 authHeaders）。
        authorization: 'Bearer ' + accessToken,
        'x-user-access-token': accessToken,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'get_current_user_profile', arguments: {} },
      }),
      cache: 'no-store',
      signal: controller.signal,
    });
    const text = await resp.text();
    if (!resp.ok) {
      console.warn(`[DingTalk] get_current_user_profile failed: HTTP ${resp.status} ${text.slice(0, 200)}`);
      return undefined;
    }
    // tools/call 回的是 { result: { content: [{ type:'text', text:'<json>' }] } }，
    // 内层 text 才是通讯录接口自己的 JSON，要解两层。
    const envelope = JSON.parse(text) as {
      error?: unknown;
      result?: { content?: Array<{ type?: string; text?: string }> };
    };
    if (envelope.error) {
      console.warn(`[DingTalk] get_current_user_profile rpc error: ${JSON.stringify(envelope.error).slice(0, 200)}`);
      return undefined;
    }
    const inner = (envelope.result?.content ?? []).map(c => c?.text ?? '').join('');
    const payload = JSON.parse(inner) as {
      result?: Array<{ orgEmployeeModel?: { orgUserName?: string; userId?: string } }>;
    };
    const model = payload.result?.[0]?.orgEmployeeModel;
    return {
      userName: trimNonEmpty(model?.orgUserName),
      userId: trimNonEmpty(model?.userId),
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function ensureDingtalkUserName(accessToken: string): Promise<string | undefined> {
  const stored = loadDingtalkToken();
  if (stored?.userName) return stored.userName;
  if (Date.now() < userNameEnrichRetryAt) return undefined;
  userNameEnrichRetryAt = Date.now() + USER_NAME_ENRICH_RETRY_MS;
  try {
    const identity = await fetchDingtalkSelfProfile(accessToken);
    if (!identity?.userName && !identity?.userId) return undefined;
    const fresh = loadDingtalkToken();
    if (fresh) {
      saveDingtalkToken({
        ...fresh,
        ...(identity.userName ? { userName: identity.userName } : {}),
        ...(identity.userId ? { userId: identity.userId } : {}),
      });
    }
    if (identity.userName) {
      // 成功路径留一条 INFO：这条曾经 0 成功（users/me 时代），出问题时要能一眼看出
      // 是「没拿到」还是「没去拿」。
      console.log(`[DingTalk] identity resolved via get_current_user_profile: userName=${identity.userName}`);
    }
    return identity.userName;
  } catch (error) {
    console.warn('[DingTalk] get_current_user_profile identity fetch error:', error);
    return undefined;
  }
}

export function getDingtalkAuthStatus(): {
  authenticated: boolean;
  corpId?: string;
  corpName?: string;
  userId?: string;
  userName?: string;
  expiresAt?: number;
  refreshExpiresAt?: number;
  /** PAT 组织数据权限是否已拿到；undefined=旧 token 未记录（视为有）。 */
  patGranted?: boolean;
} {
  const stored = loadDingtalkToken();
  if (!stored) return { authenticated: false };
  return {
    authenticated: isRefreshTokenValid(stored),
    corpId: stored.corpId,
    corpName: stored.corpName,
    userId: stored.userId,
    userName: stored.userName,
    expiresAt: stored.expiresAt,
    refreshExpiresAt: stored.refreshExpiresAt,
    patGranted: stored.patGranted,
  };
}

export type DingtalkProbeResult = 'connected' | 'revoked' | 'unknown' | 'none';

// 探活结果短缓存（主进程单例）：多窗口的 MCP 页各自 15s 轮询，全落到同一主
// 进程，缓存把对钉钉 /oauth2/refreshToken 的重复 POST 压到 60s 一次（auth 端点
// 不该被频繁刷）；「revoked」是必须立刻上报的事实，不缓存。
const PROBE_CACHE_MS = 60_000;
let probeCache: { at: number; result: DingtalkProbeResult } | null = null;
// 并发守卫：同一次探活未结束时再来调用就沿用同一个 Promise，防双写 token 竞态。
let inFlightProbe: Promise<DingtalkProbeResult> | null = null;

/**
 * 服务端探活：真实调一次 /oauth2/refreshToken，确认钉钉侧是否仍接受我们的令牌。
 *
 * 本地 `getDingtalkAuthStatus().authenticated` 只看 refreshExpiresAt 时钟（30d），
 * 客户在钉钉移动端登出 / 管理员回收授权时本地完全无感——卡片就会停在假的
 * 「已链接」。只有服务端握手能看穿（见 [[dingtalk-mcp-layer-split]]）。
 *
 * 返回四态：
 *  - 'connected'：服务端接受了 refresh，令牌链仍有效（顺带把 access token 续新
 *    并存回本地，refresh 的 30d 时钟不被延长）。
 *  - 'revoked'： 服务端明确拒收（401 / invalid_grant 等）——调用方应清本地 token，
 *    把 MCP 卡片翻回「连接」让用户能重新扫码。
 *  - 'unknown'： 网络错误 / 超时 / 5xx，无法判定——保守视为仍连接，别误登出。
 *  - 'none'：    本地没有 token 或 refresh 已过期，无需探测。
 */
export async function probeDingtalkServerAuth(): Promise<DingtalkProbeResult> {
  if (inFlightProbe) return inFlightProbe;
  const stored = loadDingtalkToken();
  if (!stored || !isRefreshTokenValid(stored)) return 'none';
  if (probeCache && Date.now() - probeCache.at < PROBE_CACHE_MS) return probeCache.result;
  inFlightProbe = (async (): Promise<DingtalkProbeResult> => {
    try {
      await refreshDingtalkToken();
      probeCache = { at: Date.now(), result: 'connected' };
      return 'connected';
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const result: DingtalkProbeResult = isDefinitiveTokenFailure(error) ? 'revoked' : 'unknown';
      if (result === 'revoked') {
        console.warn('[DingTalk] server rejected our token (revoked?), marking disconnected:', msg);
      } else {
        console.warn('[DingTalk] server probe indeterminate (network/5xx), keeping link:', msg);
      }
      // 撤销是确定事实，不缓存——下一次轮询立即再审确认。
      probeCache = result === 'revoked' ? null : { at: Date.now(), result };
      return result;
    } finally {
      inFlightProbe = null;
    }
  })();
  return inFlightProbe;
}

export async function dingtalkLogout(): Promise<void> {
  const stored = loadDingtalkToken();
  if (stored) {
    // Best-effort revoke; do not block logout on a failing network call.
    try {
      await postMcpJson(DINGTALK_REVOKE_TOKEN_PATH, {
        clientId: stored.clientId,
        refreshToken: stored.refreshToken,
      });
    } catch (error) {
      console.warn('[DingTalk] revoke failed (continuing with local clear):', error);
    }
  }
  clearDingtalkToken();
}

/**
 * List published DingTalk MCP server URLs for the given mcpIds, by calling the
 * mcp-meta tool `get_mcp_server_url` (the same call dws' `mcp url get` makes).
 * Returns a map of mcpId -> self-authenticating Streamable HTTP URL (credentials
 * embedded in the URL path, no Bearer header needed).
 */
export async function getDingtalkMcpServerUrls(
  mcpIds: string[],
): Promise<Record<string, string>> {
  if (mcpIds.length === 0) return {};
  const accessToken = await getValidDingtalkAccessToken();
  const result: Record<string, string> = {};
  // Call the mcp-meta service's get_mcp_server_url tool for each id.
  // dws does this as a JSON-RPC tool call; the HTTP shape is a single POST.
  await Promise.all(
    mcpIds.map(async mcpId => {
      try {
        const resp = await fetch(`${DINGTALK_MCP_BASE}/rpc`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json',
            authorization: `Bearer ${accessToken}`,
            'x-user-access-token': accessToken,
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: mcpId,
            method: 'tools/call',
            params: {
              name: 'get_mcp_server_url',
              arguments: { mcpId },
            },
          }),
          cache: 'no-store',
        });
        const data = await resp.json() as { result?: { content?: Array<{ text?: string }> }; error?: unknown };
        const text = data?.result?.content?.[0]?.text;
        if (text) {
          const parsed = JSON.parse(text) as { mcpURL?: string };
          const url = trimNonEmpty(parsed.mcpURL);
          if (url) result[mcpId] = url;
        }
      } catch (error) {
        console.warn(`[DingTalk] get_mcp_server_url failed for ${mcpId}:`, error);
      }
    }),
  );
  return result;
}
