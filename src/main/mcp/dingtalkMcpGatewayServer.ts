import { app } from 'electron';
import fs from 'fs';
import path from 'path';

import { resolvePackageRoot } from '../computerUse/computerUseMcpServer';
import type { ResolvedMcpServer } from '../libs/openclawConfigSync';
import { findSystemNodePath } from '../libs/resolveStdioCommand';
import { isRefreshTokenValid, loadDingtalkToken } from './dingtalkTokenStore';

/**
 * Local stdio MCP server that bridges DingTalk's mcp-gw gateway into MCP tools.
 *
 * Layer B of the DingTalk integration — B2-local (customer-ready) route,
 * replacing B2-dws. Unlike B2-dws (which shelled the `dws` CLI and relied on
 * the customer running `dws auth login` on their own machine), B2-local uses
 * KoniKoni's OWN Layer-A scan token to call `mcp-gw.dingtalk.com` directly:
 *   - customer machine needs NO dws install, NO per-customer DingTalk app,
 *   - reuses the public AppKey `dingmbw5n9ktkkbbjv3g` (same as dws),
 *   - a fresh access token is fetched from the main process on every tools/call
 *     via the McpBridgeServer `/dingtalk/token` callback (refresh-aware), so the
 *     gateway never sends a stale 2h-expired Bearer to mcp-gw.
 *
 * Tool surface = generic RPC bridge (perf-safe): ONE `dingtalk_call(server,
 * tool, args)` tool (+ `dingtalk_list_servers` discovery + on-demand
 * `dingtalk_get_tool_schema`). This keeps the injected tool-schema footprint at
 * +3 tools instead of +50~130 (which would bloat the engine context per the
 * architecture doc's P0 root cause).
 *
 * The 28 mcp-gw hex server ids are baked (extracted from dws.exe) so
 * `dingtalk_list_servers` can enumerate them; product→hex + tool names are
 * discovered at runtime via `tools/list` (the ids carry no product labels in the
 * binary, so they cannot be statically mapped — see build-test ground truth).
 *
 * Mirrors the computer-use / dingtalk-dws built-in server pattern: the script is
 * an ES module written to userData/mcp-bridge/bin/ and spawned with
 * `command=node args=[scriptPath]`; SDK + zod are located via env-supplied roots.
 */

export const DingtalkMcpGatewayServerName = 'dingtalk-mcp-gateway';

export const DingtalkMcpGatewayEnv = {
  /** Absolute path to the @modelcontextprotocol/sdk package root. */
  SdkRoot: 'LOBSTER_DINGTALK_MCP_SDK_ROOT',
  /** Absolute path to the zod package root. */
  ZodRoot: 'LOBSTER_DINGTALK_ZOD_ROOT',
  /** http://127.0.0.1:<port>/dingtalk/token — main-process callback returning a fresh access token. */
  TokenCallbackUrl: 'LOBSTER_DINGTALK_TOKEN_CALLBACK_URL',
  /** Shared bridge secret (same name as computer-use; accepted by McpBridgeServer central auth). */
  BridgeSecret: 'LOBSTER_MCP_BRIDGE_SECRET',
  /**
   * Absolute path of the gateway's append-only debug log. The .mjs has no usable
   * output channel of its own — stdout IS the MCP protocol channel, and stderr
   * is not persisted in a packaged GUI app — so a customer-side field report
   * used to be undebuggable without a terminal on the machine. Absent or empty
   * disables logging entirely. See dbg() in the script.
   */
  LogPath: 'LOBSTER_DINGTALK_MCP_LOG_PATH',
} as const;

const SERVER_SCRIPT_NAME = 'dingtalk-mcp-gateway-server.mjs';

function isFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/**
 * Write the stdio MCP server script to userData and return its absolute path.
 * Re-writes only when the content changed (full-string `!==` check, so app
 * updates pick up the new script without touching an unchanged file).
 */
export function ensureDingtalkMcpGatewayServerScript(): string {
  const scriptDir = path.join(app.getPath('userData'), 'mcp-bridge', 'bin');
  fs.mkdirSync(scriptDir, { recursive: true });
  const scriptPath = path.join(scriptDir, SERVER_SCRIPT_NAME);
  const existing = isFile(scriptPath) ? fs.readFileSync(scriptPath, 'utf8') : '';
  if (existing !== DINGTALK_MCP_GATEWAY_SCRIPT) {
    fs.writeFileSync(scriptPath, DINGTALK_MCP_GATEWAY_SCRIPT, 'utf8');
  }
  return scriptPath;
}

/**
 * The gateway's debug-log env, or {} when it cannot be computed.
 *
 * Deliberately isolated in its own try/catch and deliberately spreadable:
 * logging is an observability add-on. Failing to compute userData must degrade
 * to "no log file" and NEVER abort server resolution — resolve returning null
 * (let alone throwing) removes the DingTalk tools from the engine's config
 * entirely, which is far worse than a missing log.
 */
function dingtalkGatewayLogEnv(): Record<string, string> {
  try {
    return {
      [DingtalkMcpGatewayEnv.LogPath]: path.join(
        app.getPath('userData'), 'mcp-bridge', 'logs', 'dingtalk-mcp-gateway.log',
      ),
    };
  } catch {
    return {};
  }
}

type ResolveDingtalkMcpGatewayServerOptions = {
  electronNodePath: string;
  dingtalkTokenCallbackUrl: string;
  bridgeSecret: string;
};

/**
 * Build the resolved stdio server descriptor for the DingTalk mcp-gw bridge.
 * Returns null when DingTalk is not "connected" (Layer A scan not done / refresh
 * token expired) or when the MCP SDK / zod can't be located — in both cases the
 * server is simply absent from OpenClaw's config rather than erroring.
 *
 * Sync: the token is fetched at RUNTIME by the .mjs (via the callback URL),
 * not here, so resolve needs no await.
 */
export function resolveDingtalkMcpGatewayServer(
  options: ResolveDingtalkMcpGatewayServerOptions,
): ResolvedMcpServer | null {
  // 脚本落盘与 token 状态无关：无条件先把最新桥脚本写进 userData（幂等，
  // 内容不变不写盘）。否则 A 轨 token 失效期间 app 更新的脚本永远落不了盘
  // ——旧代码退出清 token 后闸门关死，拉了新代码脚本也不重写，客户机只能
  // 等重新扫码才追上。把写盘挪到闸门前面消掉这个窗口。
  const scriptPath = ensureDingtalkMcpGatewayServerScript();

  // Gate on Layer A scan: the user-facing "connected" state. If the refresh
  // token has expired the server is absent; the renderer's "连接钉钉" affordance
  // is what re-establishes it. (A near-expiry ACCESS token is fine — the .mjs
  // fetches a fresh one, with refresh, on every call.)
  const stored = loadDingtalkToken();
  if (!stored || !isRefreshTokenValid(stored)) {
    return null;
  }

  const sdkRoot = resolvePackageRoot('@modelcontextprotocol/sdk');
  const zodRoot = resolvePackageRoot('zod');
  if (!sdkRoot || !zodRoot) {
    console.warn('[DingTalk] skipped mcp-gateway server: MCP SDK or zod not found');
    return null;
  }

  const systemNodePath = app.isPackaged ? null : findSystemNodePath();
  const command = systemNodePath || options.electronNodePath;
  const env: Record<string, string> = {
    [DingtalkMcpGatewayEnv.SdkRoot]: sdkRoot,
    [DingtalkMcpGatewayEnv.ZodRoot]: zodRoot,
    [DingtalkMcpGatewayEnv.TokenCallbackUrl]: options.dingtalkTokenCallbackUrl,
    [DingtalkMcpGatewayEnv.BridgeSecret]: options.bridgeSecret,
    // Logs live beside the script itself (userData/mcp-bridge/), so one path
    // below the app's data dir holds everything a collector needs. The logs/
    // dir is created lazily by the script, never here — and the whole thing is
    // optional (see dingtalkGatewayLogEnv): no path, no logging, no impact.
    ...dingtalkGatewayLogEnv(),
  };
  if (!systemNodePath) {
    env.ELECTRON_RUN_AS_NODE = '1';
  }

  return {
    name: DingtalkMcpGatewayServerName,
    transportType: 'stdio',
    command,
    args: [scriptPath],
    env,
  };
}

/**
 * The stdio MCP server script. A self-contained ES module that:
 *   - locates @modelcontextprotocol/sdk + zod via env-supplied roots (no cwd dep),
 *   - exposes `dingtalk_call` (forward a tools/call to mcp-gw /server/<id>),
 *     `dingtalk_list_servers` (enumerate the 28 baked server ids via tools/list),
 *     and `dingtalk_get_tool_schema` (on-demand inputSchema for ONE tool),
 *   - fetches a FRESH access token from the main-process callback on every call
 *     (refresh-aware; surfaces a re-scan prompt when the refresh token is dead),
 *   - speaks bare JSON-RPC over HTTP first, falling back to a proper MCP
 *     initialize handshake (cached per server) if mcp-gw demands a session.
 *
 * The MCP SDK is used only for the stdio SERVER side (McpServer +
 * StdioServerTransport + zod inputSchema); mcp-gw calls are plain fetch.
 */
const DINGTALK_MCP_GATEWAY_SCRIPT = String.raw`import process from 'node:process';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

function requireEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) { throw new Error(name + ' is required'); }
  return value;
}
function moduleUrl(...parts) { return pathToFileURL(path.join(...parts)).href; }

// ---- Debug log ------------------------------------------------------------
// Why a FILE and not console: stdout carries the MCP protocol, and stderr does
// not survive into a packaged GUI app's persisted logs — so every previous
// field report about this gateway ("it keeps retrying / it says sent but the
// user got nothing") arrived with no evidence of what mcp-gw actually returned.
// DBG_PATH is injected by the main process as
// <userData>/mcp-bridge/logs/dingtalk-mcp-gateway.log; when unset, every dbg()
// is a no-op and the gateway behaves exactly as before.
// Best-effort by construction: logging must never break a tool call, so every
// fs call is guarded and failures are swallowed. Rotates once past
// DBG_MAX_BYTES — the retry loops this exists to diagnose must not fill a disk.
const DBG_PATH = (process.env.LOBSTER_DINGTALK_MCP_LOG_PATH || '').trim();
const DBG_MAX_BYTES = 8 * 1024 * 1024;
const DBG_MAX_CHARS = 20000;
let dbgDirReady = false;
let dbgOff = false;

function dbg(scope, payload) {
  // Two independent zero-cost escape hatches. Either no path was injected at
  // all (DBG_PATH empty — the main process only fails to inject it if it could
  // not compute userData), or a write already failed once (dbgOff). Both mean
  // this function does NOTHING for the rest of the process: logging is an
  // add-on and must stay invisible — never a startup gate, never a per-call
  // cost, never a reason a tool call or the server load is delayed.
  if (!DBG_PATH || dbgOff) return;
  try {
    if (!dbgDirReady) {
      fs.mkdirSync(path.dirname(DBG_PATH), { recursive: true });
      dbgDirReady = true;
    }
    let text;
    if (typeof payload === 'string') text = payload;
    else {
      try { text = JSON.stringify(payload); } catch (e) { text = String(payload); }
    }
    if (text === undefined || text === null) text = String(payload);
    if (text.length > DBG_MAX_CHARS) {
      text = text.slice(0, DBG_MAX_CHARS) + '...<+' + (text.length - DBG_MAX_CHARS) + ' chars>';
    }
    try {
      if (fs.statSync(DBG_PATH).size > DBG_MAX_BYTES) fs.renameSync(DBG_PATH, DBG_PATH + '.1');
    } catch (e) { /* 首次写入没有文件可 stat，属正常 */ }
    fs.appendFileSync(DBG_PATH, new Date().toISOString() + ' [' + scope + '] ' + text + '\n', 'utf8');
  } catch (e) {
    // Trip the breaker instead of throwing again on every later call: a
    // read-only dir, a full disk or a vanished path must cost one failed write
    // for the whole process, not one per tool call.
    dbgOff = true;
  }
}

const sdkRoot = requireEnv('LOBSTER_DINGTALK_MCP_SDK_ROOT');
const zodRoot = requireEnv('LOBSTER_DINGTALK_ZOD_ROOT');
const tokenCallbackUrl = requireEnv('LOBSTER_DINGTALK_TOKEN_CALLBACK_URL');
const bridgeSecret = requireEnv('LOBSTER_MCP_BRIDGE_SECRET');

const { McpServer } = await import(moduleUrl(sdkRoot, 'dist', 'esm', 'server', 'mcp.js'));
const { StdioServerTransport } = await import(moduleUrl(sdkRoot, 'dist', 'esm', 'server', 'stdio.js'));
const { z } = await import(moduleUrl(zodRoot, 'index.js'));

const MCP_GW_BASE = 'https://mcp-gw.dingtalk.com/server';

// 28 hex server ids extracted from dws.exe (byte blob @ 17217003–17224339) +
// 2 named-path servers (ai-search, doc-comment). The ids carry NO product
// labels in the binary, so product→hex is resolved at runtime via tools/list.
const SERVER_IDS = [
  '89833ea5debf30c260a07ffcb5127ffa3bf0c830cd76babadb293d9861485d44',
  'f69b54ada16c57b603c0e5e1c36f464ba73dcee28d64bb701ff2682c259c0cff',
  'e48ff8134b3e4ff6fe3a9cbae8b440869083f0213bd8879c91b080e703162e02',
  'd48b09ddafc89bf921b777ff428f8fc88b14805ccdd9680e02b7be318e7ed4b4',
  '1db49ea94ffe74c25a7079a68b4df6629c79130fb9095d1b499f507015d847a9',
  '5f0d121611f14e878f7d42c3e32bf6c4a790d433066adae38c062a657c397047',
  'bb2984ee6b10c1560b4fe943ca620f646bed31f215c551a53abf040b52591a95',
  '72c8e63fa17cae0ea5bf507e2594d56c7b286122a747a9a28d4c30ac430cc774',
  '6108af5ad4a429685416e98148a1d25b52ab88ffb680b12a7b3782c25b1a1150',
  '4717d5cbb92ecdebd89c174e4331dc17207208a97622e2004cac49c0fbedc9d1',
  '3cb83d4ac411227c44c1abde4e4bfbae0ea2a172b83a78a33ffc3821d0d1be47',
  '0a1609437385696b77fc4771c3ddaf5656b487f809966c0cc8d4755e7b1d3b74',
  'db4b26cb38ea6a8739ad55d1997fa1da608cd36b33a6cf0f77884f70c49382fe',
  '47ec90fc0db1e68d84fdd2280129c219873b51e81a23adf9fe7fa29ee9b579b3',
  '404106cbb828de22de78bd390e7af4b2b24ec0cdc5088440ce10a41614fa328d',
  '91e17caf44f6ca1ed9c6ce614221a518ac93300ece63ca8d7e9b133f912e0607',
  '536f3b329ee774322b14361c666d6e9471e5bbb281b91ded8ca033b3ce7189af',
  '377efb1093f09206cea6ccd030880d274668fb2e7a4b1bb7b96996a4fe7bb619',
  '2494acfc37317871865c9c715664792200a52a89aeab58fee61cfc7262463c39',
  '450eede6b54d83e030140e66ec77c98a2e89a0869ef4db481f8217a98a42f821',
  '57fb66889659c56df8f0a1838026b9004d8f4257fbef54fd04a028426253a033',
  '81395b96cfd92fd40858094064c1ed2f7f36eca3d7229d22aae426f74261a286',
  '1e798e16a79e82eb7933050fbd58ed3ba8934170efb7c92565e39a1fb1c888e1',
  '8faff71bdfc3cb5437894ada5305b48214eb56408ca31e378f4be2773ba4500c',
  'abc3c880fb90f04b52d1426aaf093766e5fc9ec38411688cbb74df42a584d374',
  '01d5a7b815babb03626bf3e505bad4c1e36ecf66876eaf6a7a466d9d5ccc9900',
  'f7340bef5170f3baf97815989fc2bff68f4c293be82b2106c5d3e9cbbb14a17f',
  '0f51140eddcd913106c5821a4d0cd577b2d1a0b6cb452dd0e51ab41facf3a83c',
  'ai-search',
  'doc-comment',
];

let rpcId = 0;
// Per-server transport mode, learned on first call: 'bare' (single-shot JSON-RPC)
// or 'handshake' (initialize → session → call). Cached so only the first call
// per server pays the probe cost.
const modeCache = new Map();
// Per-server MCP session id (handshake mode only), reused across calls.
const sessionCache = new Map();

function authHeaders(token) {
  return {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    authorization: 'Bearer ' + token,
    'x-user-access-token': token,
  };
}

// Every outbound fetch against mcp-gw (or the local token callback) MUST be
// timeout-bounded. mcp-gw can legitimately hold a tools/call response or frame
// it as a long-lived SSE stream; without an abort the stdio tool call never
// settles, and the engine sees a hung tool → agent keeps retrying on a call
// that can never return ("repeated tries, no result" report). 30s is generous
// for a single tool call yet short enough that a dead server degrades to an
// explicit error instead of an infinite hang.
const FETCH_TIMEOUT_MS = 30_000;

function fetchWithTimeout(url, options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('DingTalk request timed out after ' + FETCH_TIMEOUT_MS + 'ms')), FETCH_TIMEOUT_MS);
  const nested = options && options.signal;
  if (nested) {
    if (nested.aborted) { controller.abort(nested.reason); }
    else { nested.addEventListener('abort', () => controller.abort(nested.reason), { once: true }); }
  }
  return fetch(url, Object.assign(Object.assign({}, options), { signal: controller.signal })).finally(() => clearTimeout(timer));
}

// Identity of the token owner (non-secret), refreshed whenever the token is
// fetched. Lets list_servers/dingtalk_call label the ACCOUNT the bridge acts
// as — a user/org mismatch then shows up as "sent as 曹旭阳" instead of an
// opaque "会话已断开" that gets misread as a connectivity/maintenance issue.
let currentIdentity = null;

// Receipt label for the acting account: "userName（corpName）". The old inline
// join ALWAYS appended a closing 「）」 whenever corpName existed, so a token
// whose userName never got enriched (users/me returning no nick — see
// ensureDingtalkUserName) rendered as 「卓世科技（海南）股份有限公司）」 with a
// stray closing paren. User-reported: it showed up verbatim in the send receipt
// (the model copies the 「发送者：」 line as instructed).
function identityLabel() {
  if (!currentIdentity) return null;
  const userName = currentIdentity.userName;
  const corpName = currentIdentity.corpName;
  if (!userName && !corpName) return null;
  if (!userName) return corpName;
  if (!corpName) return userName;
  // 企业名自带括号时不再套一层：曹旭阳（卓世科技（海南）股份有限公司）读起来就是
  // 「多个括号」（用户 0926 报的原话），改用间隔号拼接。userName 为空时上面的分支只
  // 回 corpName —— 补全链路是主进程 ensureDingtalkUserName（get_current_user_profile）。
  // 注意：本文件整段 gateway 代码是一个模板字符串，注释里绝不能出现反引号。
  return /[（(]/.test(corpName) ? userName + ' · ' + corpName : userName + '（' + corpName + '）';
}

async function fetchFreshToken() {
  const r = await fetchWithTimeout(tokenCallbackUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-mcp-bridge-secret': bridgeSecret },
    body: '{}',
  });
  if (!r.ok) {
    throw new Error('DingTalk token unavailable (HTTP ' + r.status + '). 请在 KoniKoni「MCP 市场」重新扫码连接钉钉。');
  }
  const j = await r.json();
  if (!j.accessToken) {
    throw new Error('DingTalk token empty — 请重新扫码连接钉钉。');
  }
  // userName (if empty) is enriched by the MAIN process inside the /dingtalk/token
  // callback — see mcpRuntime.onDingtalkToken + ensureDingtalkUserName. The .mjs
  // cannot log (stdout is the MCP protocol channel), so a bridge-side fetch was
  // undebuggable; identity now flows in through j.userName.
  currentIdentity = {
    userName: j.userName || null,
    corpName: j.corpName || null,
    corpId: j.corpId || null,
  };
  return j.accessToken;
}

async function parseJsonRpc(res) {
  const ct = res.headers.get('content-type') || '';
  const text = await res.text();
  if (ct.includes('event-stream')) {
    // SSE stream: merge all "data:" JSON payloads, return the last (tools/call
    // result) — mcp-gw may frame the response as text/event-stream.
    let last = null;
    for (const line of text.split('\n')) {
      const m = line.match(/^\s*data:\s*(.*)$/);
      if (m && m[1].trim()) {
        try { last = JSON.parse(m[1]); } catch (_) { /* keep prev */ }
      }
    }
    return last || { _raw: text.slice(0, 500) };
  }
  try { return JSON.parse(text); } catch (_) { return { _raw: text.slice(0, 500) }; }
}

function isResultMsg(msg) { return !!msg && msg.result !== undefined && !msg.error; }
function isInitRequired(msg, status) {
  if (!msg) return false;
  if (msg.error && /initial|session|handshake/i.test(JSON.stringify(msg.error))) return true;
  if (status === 400 || status === 405) return true;
  return false;
}

async function barePost(server, token, method, params) {
  const res = await fetchWithTimeout(MCP_GW_BASE + '/' + server, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
  });
  return { status: res.status, msg: await parseJsonRpc(res), session: res.headers.get('mcp-session-id') };
}

async function handshakeCall(server, token, method, params, reinit) {
  let session = sessionCache.get(server);
  if (!session || reinit) {
    const initRes = await fetchWithTimeout(MCP_GW_BASE + '/' + server, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method: 'initialize', params: {
        protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'dingtalk-mcp-gateway', version: '1.0.0' },
      } }),
    });
    session = initRes.headers.get('mcp-session-id') || undefined;
    if (session) {
      sessionCache.set(server, session);
      // initialized notification (fire-and-forget; ignore response).
      try {
        await fetchWithTimeout(MCP_GW_BASE + '/' + server, {
          method: 'POST',
          headers: { ...authHeaders(token), 'mcp-session-id': session },
          body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
        });
      } catch (_) { /* best-effort */ }
    }
  }
  const headers = { ...authHeaders(token) };
  if (session) headers['mcp-session-id'] = session;
  const res = await fetchWithTimeout(MCP_GW_BASE + '/' + server, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
  });
  const msg = await parseJsonRpc(res);
  // Retry once on session-expiry-looking errors (don't loop).
  if (!reinit && session && (res.status === 400 || res.status === 404 || (msg && msg.error && /session|initial/i.test(JSON.stringify(msg.error))))) {
    sessionCache.delete(server);
    return handshakeCall(server, token, method, params, true);
  }
  return { status: res.status, msg, session };
}

/**
 * Dispatch a JSON-RPC method to a mcp-gw server. Tries bare single-shot POST
 * first (cheap; mirrors the proven marketplace /rpc pattern); if mcp-gw demands
 * an initialize handshake, falls back to (cached) session-mode and remembers
 * the mode for subsequent calls.
 */
async function mcpRpc(server, method, params) {
  const token = await fetchFreshToken();
  const mode = modeCache.get(server);
  if (mode === 'handshake') {
    return handshakeCall(server, token, method, params, false);
  }
  const bare = await barePost(server, token, method, params);
  if (isResultMsg(bare.msg)) {
    modeCache.set(server, 'bare');
    return bare;
  }
  // Bare didn't yield a result — mcp-gw likely needs an initialize handshake.
  modeCache.set(server, 'handshake');
  return handshakeCall(server, token, method, params, false);
}

function textResult(text, isError) {
  return { content: [{ type: 'text', text }], isError: isError || undefined };
}

// DingTalk marks messages sent through these chat tools with a "通过AI发送"
// badge when the (optional, non-required) clawType arg is present — the same
// marker WorkBuddy messages carry. The engine-side prompt tells the model to
// pass clawType, but models routinely drop optional args (verified in session
// history: zero clawType values ever sent), so the bridge injects it
// unconditionally. Prompt rule stays as documentation; this is the guarantee.
const AI_BADGE_TOOLS = new Set([
  'send_direct_message_as_user',
  'send_message_as_user',
  'send_personal_message',
]);

function injectAiBadgeArg(tool, args) {
  if (!AI_BADGE_TOOLS.has(tool || '')) return args || {};
  // Force the value instead of only filling it when absent: session history
  // shows the model inventing other values ("openClaw"), and the old
  // fill-when-missing logic passed them straight through — the badge then
  // renders wrong (or not at all) while the receipt claims 「已带角标」.
  // clawType is a product constant, not a model decision.
  return Object.assign({}, args || {}, { clawType: 'ai' });
}

// send_personal_message 的 content 必须是 JSON 字符串，不是纯文本。
//
// 2026-09-29 亲测（同一群、同一工具、同一 token）：content 传 '这是测试的' 必得
// PARAM_ERROR: text消息content JSON解析失败；传 '{"content":"这是测试的"}' 必成功
// （返回 success:true + openTaskId 发送凭据）。而钉钉自己的 inputSchema 里
// content 只写「消息内容」四个字、msgType 连枚举都没有——模型看不到任何格式约束，
// 按字面理解传纯文本是唯一合理的选择。
//
// 这是**兜底**，不是全量修复：绝大多数会话本来就传对格式（只有个别模型一直传
// 纯文本，才会退化成 2026-09-29 那种 82 个 msgType 的穷举）。所以触发条件写得
// 很窄，能 JSON.parse 的一律原样放行——正常调用、以及正文本身恰好是合法 JSON 的
// 情况都不受影响，只有明确是纯文本时才包一层，不依赖模型读不读文档。
//
// 只对 text 做。markdown / actionCard 等其他 msgType 的 content 格式没有实测依据，
// 不猜（见 normalizeSendArgs 的调用点：宁可不修，也不改错别人的可用路径）。
function normalizeSendArgs(tool, args) {
  if ((tool || '') !== 'send_personal_message') return args;
  const out = Object.assign({}, args || {});
  // msgType 缺省按 text 处理——钉钉的默认值就是它，缺省 + 纯文本同样解析失败。
  const msgType = String(out.msgType || 'text').toLowerCase();
  if (msgType !== 'text') return args;
  const content = out.content;
  if (typeof content !== 'string' || content === '') return args;
  const trimmed = content.trim();
  // 不以 { 或 [ 开头的一律当纯文本（含 '123'、'true' 这类 JSON.parse 也能过的
  // 标量——它们在这里必须被包起来，否则钉钉会按裸 JSON 标量去解析）。
  if (trimmed.charAt(0) === '{' || trimmed.charAt(0) === '[') {
    try {
      JSON.parse(trimmed);
      return args;
    } catch (e) { /* 看着像 JSON 却解析不了，按下面的纯文本处理 */ }
  }
  out.content = JSON.stringify({ content: content });
  return out;
}

// Send-tool success payloads carry transport bookkeeping (errcode/errorCode/
// requestId…) that the engine copies verbatim into user receipts ("发送状态：
// 成功（errorCode 0）"). DingTalk APIs spell it inconsistently (errcode vs
// errorCode) and mcp-gw often nests the JSON inside content[].text as a
// STRING, so a top-level key delete missed it (user-verified: "errorCode 0"
// survived the shallow strip). This walks objects/arrays recursively, deletes
// every bookkeeping-key variant, and re-parses JSON-looking strings so fields
// embedded in content text get cleaned too. Applied to send tools only —
// other tools may legitimately chain ids.
//
// openTaskId belongs to the same bookkeeping family: mcp-gw returns
// {success:true, result:{openTaskId:"s/1vg…"}} for chat sends (an async
// delivery handle, not something a user can act on), and the model copied it
// straight into the receipt as 「状态：发送成功（openTaskId: s/1vg…）」 —
// user-reported verbatim. Same rule applies: strip it, never hand it over.
//
// 2026-09-29 修正：簿记字段其实是两族，剥法必须分开。旧实现把两族合成一个
// 正则无条件剥，靠的是「业务失败一定先走上面的 error 分支、根本到不了这里」这个
// 假设——而该假设在「失败被嵌进 content[].text 字符串」时不成立（见
// businessBodyOf 注释里 2026-09-29 的事故），于是 errorCode/errorMsg 被清逻辑
// 自己删光，模型只拿到一个无原因的 success:false。现在：
//   - 纯簿记族（requestId / trace_id / openTaskId）：无论成败都剥。
//   - 失败原因族（errcode / errorCode / errorMsg）：只在**成功态**剥（成功回执里
//     的「发送状态：成功（errorCode 0）」正是这条规则的由来）；一旦这一层是失败
//     态，它就是唯一可行动的信息，必须原样交给模型。
const TECH_FIELD_RE = /^(request_?id|trace_?id|open_?task_?id)$/i;
const REASON_FIELD_RE = /^(errcode|errorCode|error_code|err_msg|errorMsg)$/i;

// 错误码判定：null / undefined / 0 / "0" / 空串都算「没有错误码」。本文件两处
// 判定共用——stripTechFields 的失败态识别、businessFailureOf 的业务失败判定。
//
// null 这一个值曾把「成功」判成「失败」两次：mcp-gw 的成功回执固定带
// errorCode: null + errorMsg: null，而 v !== undefined && v !== 0 对 null 恒真。
// 后果一：stripTechFields 认定这层是失败态，把 errorCode: null 原样交给模型
// （回执里冒出「errorCode: null」）。后果二更狠：businessFailureOf 直接把成功
// 漏判成失败，回给模型「钉钉返回失败：{...success:true...}」——详见其上方注释。
function hasErrorCode(v) {
  if (v === undefined || v === null) return false;
  const s = String(v).trim();
  return s !== '' && s !== '0';
}

function stripTechFields(value) {
  if (Array.isArray(value)) return value.map(function (v) { return stripTechFields(v); });
  if (value && typeof value === 'object') {
    // failed 决定失败原因族（errcode/errorCode/errorMsg）剥不剥：成功态剥掉
    // （回执里那句「发送状态：成功（errorCode 0）」就是从这儿漏出去的），失败态
    // 必须原样留给模型——它是唯一可行动的信息。
    // 判码值只能走 hasErrorCode：成功回执带的是 errorCode: null，用
    // 「!== undefined && !== 0」会把成功判成失败态，于是 errorCode: null
    // 反被当成「失败原因」留在回执里。
    const failed = value.success === false
      || hasErrorCode(value.errcode)
      || hasErrorCode(value.errorCode);
    const out = {};
    for (const k of Object.keys(value)) {
      if (TECH_FIELD_RE.test(k)) continue;
      if (REASON_FIELD_RE.test(k) && !failed) continue;
      out[k] = stripTechFields(value[k]);
    }
    return out;
  }
  if (typeof value === 'string') {
    const t = value.trim();
    if ((t.indexOf('{') === 0 || t.indexOf('[') === 0) && t.length > 2) {
      try { return JSON.stringify(stripTechFields(JSON.parse(value))); } catch (_) { return value; }
    }
  }
  return value;
}

// 2026-11-16 实测事故（56b96c77 会话）：考勤查询里模型把 userCheckTime 毫秒
// 时间戳**心算**成本地时间，全周 5 天系统性偏早 20-59 分钟（09:23 算成 09:03、
// 19:41 算成 18:42），「下班超 20 点」阈值比较也因心算漏数 3 天、误把 20:00:31
// 判成跨天——钉钉 API 原始数据全对（用户体感「我都是 9 点 20 多打卡」与原始
// 时间戳完全吻合），坏的只是模型换算这一步。与其靠提示词约束模型「必须 exec
// 脚本换算」（模型仍可能偷懒心算，1110 心算聚合漏数、1116 心算换算偏移是同
// 一病灶两副面孔），不如桥上固化换算：成功路径上递归扫描返回体，对毫秒时间
// 戳键（*Time，值域 1e12~2e12 即 2001-2033 年的 13 位毫秒值）追加 <key>Local
// 字段，模型只抄不算。时区固定 Asia/Shanghai（+8）：考勤返回的 timeZoneId 即
// 如此，且这批企业考勤组固定上海时区。纯增量附加，不改原值、不删原键；字符串
// 形式的数字同样处理（穿透方式与 stripTechFields 同款）。
const MS_TIMESTAMP_MIN = 1e12;
const MS_TIMESTAMP_MAX = 2e12;
const TIMESTAMP_KEY_RE = /time$/i;

function formatShanghaiTime(ms) {
  // 手算 UTC+8 而不用本地时区：桥跑在用户机器上，宿主时区不可假设。
  const d = new Date(ms + 8 * 3600 * 1000);
  const pad = function (n) { return (n < 10 ? '0' : '') + n; };
  return pad(d.getUTCMonth() + 1) + '/' + pad(d.getUTCDate()) + ' '
    + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes());
}

function annotateTimestampFields(value) {
  if (Array.isArray(value)) return value.map(function (v) { return annotateTimestampFields(v); });
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value)) {
      const v = annotateTimestampFields(value[k]);
      out[k] = v;
      if (TIMESTAMP_KEY_RE.test(k)) {
        const n = typeof v === 'number' ? v
          : (typeof v === 'string' && /^\d{13}$/.test(v) ? Number(v) : NaN);
        if (n >= MS_TIMESTAMP_MIN && n < MS_TIMESTAMP_MAX) {
          out[k + 'Local'] = formatShanghaiTime(n) + ' (Asia/Shanghai)';
        }
      }
    }
    return out;
  }
  if (typeof value === 'string') {
    const t = value.trim();
    if ((t.indexOf('{') === 0 || t.indexOf('[') === 0) && t.length > 2) {
      try { return JSON.stringify(annotateTimestampFields(JSON.parse(t))); } catch (_) { return value; }
    }
  }
  return value;
}

// Receipt member-count line for GROUP sends. The prompt template requires
// 「- 群成员数：N人」 with a real number, but when the engine reuses a
// conversation id from session history it never re-searches the group — no
// member data exists in context, so the line vanishes entirely (user-verified).
// Fix at the bridge: after a successful group send, look up the count on the
// SAME chat server and append the ready-made line to the tool result, so the
// model only has to copy it. get_conversation_info's parameter name is read
// from its live inputSchema (never guessed); get_group_members is the fallback
// (count field first, then array length). All best-effort — a failed lookup
// yields「未知」, never an invented number.
const MEMBER_COUNT_RE = /"(?:ownerMemberCount|memberCount|member_count|owner_member_count)"\s*:\s*(\d+)/;

async function groupMemberCountLine(serverId, conversationId) {
  try {
    const list = await mcpRpc(serverId, 'tools/list', {});
    const tools = (list.msg && list.msg.result && list.msg.result.tools) || [];
    const cidKeyOf = function (t) {
      const props = (t.inputSchema && t.inputSchema.properties) || {};
      return Object.keys(props).find(function (k) { return /conversation|conv|group/i.test(k); });
    };
    const info = tools.find(function (t) { return t.name === 'get_conversation_info'; });
    if (info) {
      const cidKey = cidKeyOf(info);
      if (cidKey) {
        const r = await mcpRpc(serverId, 'tools/call', {
          name: 'get_conversation_info',
          arguments: { [cidKey]: conversationId },
        });
        const raw = r.msg && r.msg.result;
        if (raw) {
          const m = JSON.stringify(raw).match(MEMBER_COUNT_RE);
          if (m) return '- 群成员数：' + Number(m[1]) + '人';
        }
      }
    }
    const members = tools.find(function (t) { return t.name === 'get_group_members'; });
    if (members) {
      const cidKey = cidKeyOf(members);
      if (cidKey) {
        const r = await mcpRpc(serverId, 'tools/call', {
          name: 'get_group_members',
          arguments: { [cidKey]: conversationId },
        });
        const raw = r.msg && r.msg.result;
        if (raw) {
          const m = JSON.stringify(raw).match(MEMBER_COUNT_RE);
          if (m) return '- 群成员数：' + Number(m[1]) + '人';
          const ids = JSON.stringify(raw).match(/"(?:userId|memberId|unionId)"\s*:/g);
          if (ids && ids.length > 0) return '- 群成员数：' + ids.length + '人';
        }
      }
    }
  } catch (_) { /* best-effort — fall through to 未知 */ }
  return '- 群成员数：未知（本次未取到群成员数据）';
}

// Organization-level "CLI data access not enabled" error, returned by mcp-gw
// whenever the user's DingTalk org hasn't switched on CLI data access. It can
// appear in isolate error codes or nested message strings, so match the racy
// variants. When hit, alternate the exact admin-enable steps instead of the
// raw machine error the engine would otherwise relay to the user.
const CLI_ORG_NOT_AUTHORIZED_PATTERNS = [
  /CLI_ORG_NOT_AUTHORIZED/i,
  /尚未开启 CLI/i,
  /未开启CLI/i,
  /CLI [Aa]ccess/i,
  /CLI 数据访问权限/i,
];
const CLI_ORG_GUIDANCE =
  '当前钉钉组织未开启 CLI 数据访问权限，写操作（建文档/日报/待办等）被拒绝。' +
  '解除方法：请贵司钉钉管理员登录 open-dev.dingtalk.com →「更多」→「基本信息」→「CLI 访问管理」→ 点「开启」，开启后该组织所有成员立即生效，无需逐人配置。' +
  '如果你尚未加入任何钉钉企业组织，日报/日志是企业内产品，请先由企业管理员把你加入组织后再试。';

function annotateOrgNotAuthorized(raw) {
  if (typeof raw !== 'string') return raw;
  if (CLI_ORG_NOT_AUTHORIZED_PATTERNS.some(re => re.test(raw))) {
    return raw + '\n\n' + CLI_ORG_GUIDANCE;
  }
  return raw;
}

// mcp-gw 把业务体放在两种位置：要么平铺在 JSON-RPC result 上，要么（发消息这类
// 工具实测如此）序列化成字符串塞进 result.content[].text。成败判定必须穿透到这一
// 层——只在顶层看 success/errorCode 的话，「失败被嵌进 content 文本」时会整条漏判。
// 2026-09-29 实测事故：send_personal_message 连续失败 165 次、4 分 39 秒，每次返回
// 的都是 {"result":{},"success":false,"arguments":[]}——top-level 没有 success，
// 判失败的分支看不见它，于是走了成功路径；stripTechFields 又把 content 文本里的
// errorCode/errorMsg 一并删掉，模型只拿到一个没有原因的 success:false，只好穷举
// msgType（从 text 一路编到 markdownV59，82 个值），而按 args 全等判重的闸门因为
// 「每次 msgType 都不同」一次都没拦住。真正的失败原因（errorMsg）从头到尾没露过面。
// 返回 null 表示这个 result 里没有可用的业务体（纯文本内容），调用方按原逻辑处理。
function businessBodyOf(result) {
  if (!result || typeof result !== 'object') return null;
  if (!Array.isArray(result.content)) return result;
  const merged = {};
  let found = false;
  for (const c of result.content) {
    if (!c) continue;
    if (c.type === 'json' && c.json && typeof c.json === 'object' && !Array.isArray(c.json)) {
      Object.assign(merged, c.json);
      found = true;
      continue;
    }
    if (c.type === 'text' && typeof c.text === 'string') {
      const t = c.text.trim();
      if ((t.indexOf('{') === 0 || t.indexOf('[') === 0) && t.length > 2) {
        try {
          const parsed = JSON.parse(t);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            Object.assign(merged, parsed);
            found = true;
          }
        } catch (_) { /* 不是 JSON 就是普通文本，不是业务体 */ }
      }
    }
  }
  return found ? merged : null;
}

// 业务失败判定：顶层平铺和 content 文本里的 JSON 两种形态一视同仁（见
// businessBodyOf 注释）。返回失败体本身，调用方从里面取 errorMsg 给模型看。
//
// success 是权威信号，必须先认它。mcp-gw 的成功回执固定长成
// {"success":true,"result":{"openTaskId":"..."},"errorCode":null,"errorMsg":null}
// ——errorCode/errorMsg 一律是 **null**（码值判定见 hasErrorCode）。旧写法把
// null 当成「有错误码」，于是**成功被判成失败**：2026-09-29 13:58 实测
// send_personal_message 已经返回 openTaskId（消息确实发出去了），verdict 却是
// isFailure:true，reply 回给模型一句「钉钉返回失败：{...success:true...}」——
// 模型永远不知道自己发成功了，只好换 content 格式一遍遍重试，收尾时
// committedAssistantText 为空、零交付。这一支永远不要退回「看 errorCode 是否存在」。
function businessFailureOf(result) {
  const biz = businessBodyOf(result);
  if (!biz) return null;
  if (biz.success === true) {
    // 成功回执里再出现明确非零的错误码才翻案（实测没见过，留一条窄路）。
    return hasErrorCode(biz.errcode) || hasErrorCode(biz.errorCode) ? biz : null;
  }
  if (biz.success === false) return biz;
  if (hasErrorCode(biz.errcode) || hasErrorCode(biz.errorCode)) return biz;
  if (biz.errorMsg && !/^(o?k|success)$/i.test(String(biz.errorMsg).trim())) return biz;
  return null;
}

function summarizeContent(result) {
  // MCP tools/call result: { content: [{type:'text',text}|{type:'json',json}]... }
  if (!result || !Array.isArray(result.content)) {
    return JSON.stringify(result, null, 2);
  }
  return result.content.map(function (c) {
    if (c.type === 'text') return c.text;
    if (c.type === 'json') return JSON.stringify(c.json, null, 2);
    return JSON.stringify(c);
  }).join('\n');
}

const server = new McpServer({ name: 'dingtalk-mcp-gateway', version: '1.0.0' });

// 高价值工具名：暴露这些工具的 server 排到列表最前，防止返回被上下文截断时
// 恰恰看不到日常最常用的发消息/找人/待办能力（todo/contact 在 28 个 server 里排尾）。
const PRIORITY_TOOLS = [
  'send_direct_message_as_user', 'send_message_as_user', 'send_personal_message',
  'search_groups_by_keyword', 'search_messages_by_keyword',
  // enterprise_person_search 是 ai-search server 上真正的「按姓名/部门/职位/工号/
  // 手机号找人」工具，返回 result[].openDingTalkId —— 也就是发私聊要填的
  // receiverOpenDingTalkId 的唯一来路（已实测 tools/list + tools/call 双向验证）。
  // 这里原先是 search_user_by_key_word / search_contact_by_key_word /
  // search_user_by_mobile 三个名字，mcp-gw 上都不存在，于是「找人」这一档的优先
  // 排序从未生效、ai-search 也从未被排到前面；注释原本就写着要保「找人」，
  // 补上真名才兑现。旧名保留无害（仅做字符串比较）。
  'enterprise_person_search',
  'search_user_by_key_word', 'search_contact_by_key_word', 'search_user_by_mobile',
  'get_user_todos_in_current_org', 'create_personal_todo', 'get_my_todo_list',
];

// ── 跨 server 工具名纠正 ───────────────────────────────────────────────────
// 同一套能力在 28 个 server 上存在多份重名/近名副本：搜群在发消息那个 server
// (0a16…) 上叫 search_groups_by_keyword，在另一个 server (450e…) 上叫
// search_groups；搜消息同理（search_messages_by_keyword ↔ search_messages）。
// server 在目录里只以 hex id 出现、不带任何产品标签，于是模型会把 A server 的
// 工具名拿去调 B server。
// 2026-09-28 实测事故：模型用 search_messages 调 0a16… → 裸 TOOL_NOT_FOUND，
// 错误里没有任何「真名是什么 / 这个名字在哪儿存在」的线索，模型遂换关键词盲试
// 9 次，整轮 70 秒，最后回复「没找到这个群」。失败即纠正一次，就能省掉整段瞎试。
const serverToolsCache = new Map();
const SERVER_TOOLS_TTL_MS = 10 * 60 * 1000;

// 工具清单缓存：既给下面的纠正逻辑用，也让 dingtalk_list_servers 的重复调用不再
// 每次重打 30 个 server（那 30 个并发 HTTPS 就是目录查询里的固定开销）。
async function toolsOfServer(id) {
  const hit = serverToolsCache.get(id);
  if (hit && Date.now() - hit.at < SERVER_TOOLS_TTL_MS) return hit.tools;
  const r = await mcpRpc(id, 'tools/list', {});
  const tools = r.msg && r.msg.result && Array.isArray(r.msg.result.tools)
    ? r.msg.result.tools.map(function (t) {
        return { name: t.name, description: t.description || '' };
      })
    : [];
  // 探测失败（空数组）不缓存：否则一次网络抖动会把「这个 server 没有工具」钉死
  // 十分钟，纠正逻辑反而指错路。
  if (tools.length > 0) serverToolsCache.set(id, { at: Date.now(), tools: tools });
  return tools;
}

function stemOf(name) {
  return String(name || '').split('_').slice(0, 2).join('_');
}

// 给定 (server, tool) 的 TOOL_NOT_FOUND，返回一段给模型看的纠正提示；无线索时
// 返回空串（调用方退回原来的裸错误）。
async function explainToolNotFound(srv, tool) {
  const wanted = String(tool || '');
  if (!wanted) return '';
  const ids = [srv].concat(SERVER_IDS.filter(function (id) { return id !== srv; }));
  const probes = await Promise.all(ids.map(function (id) {
    return toolsOfServer(id).then(
      function (tools) { return { id: id, names: tools.map(function (t) { return t.name; }) }; },
      function () { return { id: id, names: [] }; },
    );
  }));
  const mine = probes.filter(function (p) { return p.id === srv; })[0];
  const ownNames = mine ? mine.names : [];
  const lines = [];

  // 情形一：名字本身是对的，只是挂在了别的 server 上。
  const exact = probes.filter(function (p) {
    return p.id !== srv && p.names.indexOf(wanted) !== -1;
  });
  if (exact.length > 0) {
    lines.push('工具 ' + wanted + ' 不在你指定的 server 上，但在这些 server 上存在：'
      + exact.map(function (p) { return p.id; }).join('、')
      + '。若你要的本就是这份能力，换用上面的 server 重调一次。');
  }

  // 情形二：server 是对的，名字是别的 server 上那份的写法。
  if (ownNames.length > 0) {
    const stem = stemOf(wanted);
    const near = ownNames.filter(function (n) {
      return n !== wanted && (n.indexOf(stem) === 0 || stem.indexOf(stemOf(n)) === 0);
    });
    if (near.length > 0) {
      lines.push('你指定的这个 server 上没有 ' + wanted + '，但有一组名字相近的工具：'
        + near.slice(0, 10).join(' / ')
        + '。你要的能力很可能就在其中——server 保持不变，只换工具名重调一次。');
    }
  }

  if (lines.length === 0) return '';
  lines.push('不要把同一个错误调用换关键词反复重试；按上面的 server+tool 改一次，或者如实告诉用户这个能力当前不可用。');
  return lines.join('\n');
}

// ── 参数名不匹配纠正 + 重复调用闸门 ──────────────────────────────────────────
// 参数名传错同样伪装成「失败 + 空」：search_groups_by_keyword 的 schema 要
// {OpenSearchRequest:{query}}，传 {keyword} 时 mcp-gw **不报缺必填**，直接回
// {"result":{"value":[]},"success":false}——和「真的查无此群」长得完全一样。
// 2026-09-28 实测事故：模型照提示词的示例参数名连试 33 次、空转 98 秒；换成
// 真参数名当场命中。所以失败且结果为空时，必须取 schema 对一遍 args 的键名，
// 把「参数名不对」这点破——否则模型无从自我纠正。
const toolSchemaCache = new Map();

async function schemaOfTool(srv, tool) {
  const key = srv + '|' + tool;
  const hit = toolSchemaCache.get(key);
  if (hit && Date.now() - hit.at < SERVER_TOOLS_TTL_MS) return hit.schema;
  const r = await mcpRpc(srv, 'tools/list', {});
  const list = r.msg && r.msg.result && Array.isArray(r.msg.result.tools) ? r.msg.result.tools : [];
  const found = list.filter(function (t) { return t.name === tool; })[0];
  const schema = found && found.inputSchema ? found.inputSchema : null;
  if (schema) toolSchemaCache.set(key, { at: Date.now(), schema: schema });
  return schema;
}

function describeSchemaShape(schema) {
  const props = schema && schema.properties && typeof schema.properties === 'object'
    ? Object.keys(schema.properties) : [];
  const required = Array.isArray(schema && schema.required) ? schema.required : [];
  return props.map(function (k) {
    const sub = schema.properties[k];
    if (sub && sub.type === 'object' && sub.properties) {
      const inner = Object.keys(sub.properties);
      const innerReq = Array.isArray(sub.required) ? sub.required : [];
      return k + ' = {' + inner.map(function (n) {
        return n + (innerReq.indexOf(n) !== -1 ? '(必填)' : '');
      }).join(', ') + '}';
    }
    return k + (required.indexOf(k) !== -1 ? '(必填)' : '');
  }).join('；');
}

async function explainArgMismatch(srv, tool, args) {
  const schema = await schemaOfTool(srv, tool).catch(function () { return null; });
  const props = schema && schema.properties && typeof schema.properties === 'object'
    ? Object.keys(schema.properties) : [];
  if (props.length === 0) return '';
  const required = Array.isArray(schema.required) ? schema.required : [];
  const given = args && typeof args === 'object' && !Array.isArray(args) ? Object.keys(args) : [];
  const unknown = given.filter(function (k) { return props.indexOf(k) === -1; });
  const missing = required.filter(function (k) { return given.indexOf(k) === -1; });
  if (unknown.length === 0 && missing.length === 0) return '';
  const parts = [];
  if (missing.length > 0) parts.push('缺少必填参数 ' + missing.join('、') + '。');
  if (unknown.length > 0) parts.push('你传的 ' + unknown.join('、') + ' 不在这个工具的参数列表里。');
  return '**你这次调用的参数名和工具要求对不上**——钉钉对错误的参数名不报错，只会回一个空结果冒充「查无数据」。'
    + parts.join('')
    + ' 这个工具要求 args 形如：' + describeSchemaShape(schema)
    + '。请按上面的形状改一次参数名后重调（一律以 schema 为准，不要照抄提示词或技能文档里的示例参数名）。';
}

// content 的格式错是钉钉 schema 不写、模型只能靠试的坑（见 normalizeSendArgs
// 注释），所以失败文案必须把正确格式直说——否则模型拿到的仍然是
// PARAM_ERROR 加一句它自己看不懂的「content JSON解析失败」，手上可改的只有
// msgType，于是接着穷举。2026-09-29 实测的那 165 次调用就是这么来的。
//
// 和 normalizeSendArgs 的分工：那个负责让 text 一次就发出去（静默兜底），
// 这个负责在兜底没接住时（别的 msgType、或将来钉钉改了规则）把话说清楚。
// 兜底是窄口的，所以这一支必须存在——它才是真正掐断死循环的那道。
function explainContentFormat(errText) {
  const text = String(errText || '');
  if (!/content/i.test(text) || !/JSON/i.test(text)) return '';
  if (!/解析失败|parse|invalid|unexpected/i.test(text)) return '';
  return '**这是 content 的格式问题，不是 msgType 的问题——换 msgType 再试一次也不会有区别。**'
    + '钉钉要求 content 字段本身是一段 JSON 字符串（不是纯文本）。msgType=text 时，'
    + 'content 要传 JSON.stringify 之后的结果，形如 {"content":"你要发的正文"}，'
    + '也就是 content 的**值**是字符串 \'{"content":"正文"}\' 这一整段。'
    + '请只改 content 这一项，然后重调一次；不要再构造新的 msgType。';
}

// 同一个 (server, tool, args) 完全不变的重复调用，结果必然一样。加这道闸门是
// 因为模型会把「失败/空」读成「再试一次就会好」——2026-09-28 实测同一调用重复
// 33 次、98 秒。第 3 次起直接打断，逼它换做法或如实收尾。对发送类工具同样有效
// （同参数重复发消息本来就会重复送达）。
const recentCallLog = new Map();
const DUP_WINDOW_MS = 90 * 1000;
const DUP_LIMIT = 3;

function duplicateCallGate(srv, tool, args) {
  const key = srv + '|' + tool + '|' + JSON.stringify(args || {});
  const now = Date.now();
  const prev = recentCallLog.get(key);
  const rec = prev && now - prev.firstAt < DUP_WINDOW_MS ? prev : { count: 0, firstAt: now };
  rec.count += 1;
  recentCallLog.set(key, rec);
  if (rec.count < DUP_LIMIT) return '';
  return '你已经用**完全相同的参数**调用过 ' + tool + ' ' + (rec.count - 1) + ' 次，钉钉每次返回的都是同一个结果，第 '
    + rec.count + ' 次也一样。**重复同一次调用不会改变结果。**请立刻换做法：'
    + '改用别的工具（例如列群/列会话类工具取全量列表）、'
    + '或先 dingtalk_get_tool_schema 核对参数名、'
    + '或直接如实告诉用户你没找到——**不要再重复这个调用**。';
}

// duplicateCallGate 只认「一字不改的重放」，而弱模型的重试方式是**每轮改一个
// 字段再试**，于是那道闸门对真正的重试模式完全无效。2026-09-29 实测：同一个
// send_personal_message 把 msgType 从 text 换到 actionCard、再编出 markdownV2…
// markdownV59，82 个值、165 次调用、4 分 39 秒，duplicateCallGate 命中 0 次。
// 所以补一道按 (server, tool) 的失败连击闸门：不看参数是否相同，只看这条路**连续
// 失败**了多少次。成功一次就清零——说明这条路通了，计数没有意义。
// 阈值 6 而不是 2：提示词允许「同一工具换参数最多试 2 次」，6 次已远超正常试探
// 范围，命中即为穷举。打断时不给任何可继续尝试的话头，逼模型收尾。
const failureStreak = new Map();
const FAIL_STREAK_LIMIT = 6;

function noteToolFailure(srv, tool) {
  const key = srv + '|' + tool;
  const now = Date.now();
  const rec = failureStreak.get(key);
  if (!rec || now - rec.firstAt > DUP_WINDOW_MS) failureStreak.set(key, { count: 1, firstAt: now });
  else rec.count += 1;
}

function noteToolSuccess(srv, tool) {
  failureStreak.delete(srv + '|' + tool);
}

function failureStreakGate(srv, tool) {
  const key = srv + '|' + tool;
  const rec = failureStreak.get(key);
  if (!rec) return '';
  if (Date.now() - rec.firstAt > DUP_WINDOW_MS) {
    failureStreak.delete(key);
    return '';
  }
  if (rec.count < FAIL_STREAK_LIMIT) return '';
  return tool + ' 在最近 ' + Math.round((Date.now() - rec.firstAt) / 1000) + ' 秒里连续失败了 '
    + rec.count + ' 次，每次返回的失败原因都一样，再调一次也不会不同。**停下来。**'
    + '不要再换参数、换消息类型、换关键词试探——先读上面返回里的 errorMsg 判断这是参数问题、权限问题还是目标 ID 问题，'
    + '然后要么按那一句话改一次，要么直接把失败和失败原因告诉用户。'
    + '拿不到 errorMsg 时不要猜（尤其不要猜 msgType 之类的枚举值），如实说这次调用失败了。';
}

server.registerTool('dingtalk_list_servers', {
  description: 'Find which DingTalk mcp-gw server exposes the capability you need. PREFER passing query (keyword like 考勤/attendance/todo/日程/发消息/找人): you then get ONLY the matching servers and tools with FULL descriptions. LOOKING FOR A PERSON BY NAME (to DM them or check their profile/position/job number/phone)? Stop hunting: it is enterprise_person_search on server ai-search, and its result carries the openDingTalkId that send_personal_message needs as receiverOpenDingTalkId. Searching 通讯录 / 联系人 / contact will NOT match it — that tool is named person_search and described as 企业内找人 — so an empty result there does not mean the capability is missing. Without query it enumerates all 28 servers (name + truncated description) — large, so use it only when you genuinely have no keyword yet. If a query returns nothing, the capability is NOT in the gateway: do NOT retry other keywords or re-list, tell the user plainly instead. Then call dingtalk_get_tool_schema(server, tool) for the inputSchema BEFORE constructing args. Cached for the process lifetime.',
  inputSchema: {
    query: z.string().optional().describe('Optional keyword, Chinese or English (e.g. 考勤, attendance, todo, 日程, 发消息, 找人, 姓名, 联系人). Case-insensitive substring match over tool names and descriptions. Note: to find a person by name use 找人/姓名 (server ai-search, tool enterprise_person_search) — 通讯录/联系人/contact match only directory-ADMIN tools like tag and join-request management, never the person search. Omit only when you have no keyword to try.'),
  },
}, async ({ query }) => {
  // Probe all servers IN PARALLEL (28 concurrent HTTPS calls ≈ 1–3s) rather
  // than sequentially — the first discovery is the only time this cost is paid,
  // and the result is implicit in modeCache/sessionCache for subsequent calls.
  // Every call is timeout-bounded (fetchWithTimeout), so a dead/hung server
  // degrades to an error entry after ≤30s instead of hanging the whole list.
  //
  // Returns name+description ONLY — not inputSchema. Earlier we passed inputSchema
  // through here too, but 28 servers × full schemas bloated the result to thousands
  // of lines, which overflowed the agent's context so it only saw the first few
  // servers and wrongly concluded capabilities (e.g. "no send-message tool") were
  // absent. inputSchema is now fetched on demand via dingtalk_get_tool_schema.
  // Descriptions are NOT sliced here: the keyword path returns filtered results,
  // so truncating would only hide information the model just asked for. The
  // full-catalogue path below slices to 120 chars per tool instead — even
  // compact, ~700 tools × long Chinese descriptions overflow the tool-result cap.
  // Servers exposing PRIORITY_TOOLS are reordered to the front (stable sort) so a
  // result still shows the daily-use tools first.
  // toolsOfServer caches each server's tool list for 10 minutes, so repeat calls
  // in the same turn (and the correction path in dingtalk_call) skip the 30
  // concurrent HTTPS round-trips entirely.
  const results = await Promise.all(SERVER_IDS.map(async (id) => {
    try {
      const tools = await toolsOfServer(id);
      return { server: id, mode: modeCache.get(id) || null, tools };
    } catch (e) {
      const err = e instanceof Error ? e.message : String(e);
      return { server: id, error: annotateOrgNotAuthorized(err) };
    }
  }));
  const ok = (s) => Array.isArray(s && s.tools);
  const selfLabel = identityLabel();
  const who = selfLabel ? '当前钉钉账号：' + selfLabel + '。' : '（未取到账号身份）';
  // Lead with the operating identity: every send/message tool executes AS this
  // account, so the agent (and the user reading the receipt) must know who it is
  // BEFORE acting. Receipts must quote this label verbatim.
  const keyword = typeof query === 'string' ? query.trim().toLowerCase() : '';
  if (keyword) {
    // Keyword path: only the matching tools, with their full descriptions.
    const hits = results
      .filter(ok)
      .map(function (s) {
        const tools = s.tools.filter(function (t) {
          return (t.name + ' ' + (t.description || '')).toLowerCase().indexOf(keyword) !== -1;
        });
        return { server: s.server, mode: s.mode, tools: tools };
      })
      .filter(function (s) { return s.tools.length > 0; });
    // An empty keyword result is the single most useful answer available here: it
    // is how the model learns the capability does not exist. Without it the agent
    // kept re-listing the whole catalogue hunting for a tool that was never there
    // (2026-09-27 attendance incident: 447s of looping before the stall watchdog).
    if (hits.length === 0) {
      return textResult(who + '\n\n没有匹配「' + keyword + '」的钉钉工具。' +
        '这说明该能力不在钉钉 MCP 网关里（也可能是对应 server 暂时不可达）。' +
        '不要换关键词反复调用本工具，也不要再列全量清单——直接如实告诉用户这个能力当前不可用，' +
        '并说明网关覆盖的是消息、通讯录、待办、日程、文档等已开放能力。');
    }
    return textResult(who + '\n\n' + JSON.stringify(hits, null, 2));
  }
  const priority = results
    .filter(ok)
    .filter(function (s) { return s.tools.some(function (t) { return PRIORITY_TOOLS.indexOf(t.name) !== -1; }); });
  const rest = results.filter(function (s) { return priority.indexOf(s) === -1; });
  const trimmed = priority.concat(rest).map(function (s) {
    if (!Array.isArray(s.tools)) return s;
    return {
      server: s.server,
      mode: s.mode,
      tools: s.tools.map(function (t) {
        return { name: t.name, description: (t.description || '').slice(0, 120) };
      }),
    };
  });
  return textResult(who + '\n\n' + JSON.stringify(trimmed, null, 2));
});

server.registerTool('dingtalk_get_tool_schema', {
  description: 'Get the inputSchema (exact param names, types, required fields) for ONE DingTalk MCP tool, fetched on demand so the catalog stays compact. After dingtalk_list_servers, call this with the chosen server id + tool name BEFORE constructing args — never guess parameter names. Returns {name, description, inputSchema}.',
  inputSchema: {
    server: z.string().min(1).describe('mcp-gw server id (hex or named) — from dingtalk_list_servers'),
    tool: z.string().min(1).describe('MCP tool name (snake_case), e.g. send_direct_message_as_user / create_personal_todo'),
  },
}, async ({ server: srv, tool }) => {
  if (!srv || !tool) {
    return textResult('server and tool are required', true);
  }
  try {
    const r = await mcpRpc(srv, 'tools/list', {});
    const msg = r.msg;
    if (msg && msg.error) {
      return textResult(annotateOrgNotAuthorized('mcp-gw error: ' + JSON.stringify(msg.error)), true);
    }
    const tools = msg && msg.result && Array.isArray(msg.result.tools) ? msg.result.tools : [];
    const found = tools.find(function (t) { return t.name === tool; });
    if (!found) {
      return textResult('tool "' + tool + '" not found on server ' + srv + '. Available: ' + tools.map(function (t) { return t.name; }).join(', '), true);
    }
    return textResult(JSON.stringify({ name: found.name, description: found.description || '', inputSchema: found.inputSchema || null }, null, 2));
  } catch (e) {
    return textResult(annotateOrgNotAuthorized('dingtalk_get_tool_schema failed: ' + (e instanceof Error ? e.message : String(e))), true);
  }
});

// NOTE: registerTool() throws synchronously on a duplicate tool name (MCP SDK
// registerTool: "Tool <name> is already registered"). A second registration of
// any tool here aborts module evaluation BEFORE server.connect() at the end of
// this script, so the stdio child dies at startup and the engine reports
// "MCP error -32000: Connection closed" with zero DingTalk bridge tools
// registered — while the connector page still shows the account as connected
// (that status chain only covers auth + config injection, never the MCP
// handshake). Keep exactly one registration per tool name.
server.registerTool('dingtalk_call', {
  description: 'Call a DingTalk mcp-gw MCP tool by server id + tool name. Use dingtalk_list_servers first to find the server id, then dingtalk_get_tool_schema to get the inputSchema, construct args strictly per schema, then call this. Examples: list todos -> dingtalk_call("todo-server-id","get_user_todos_in_current_org",{}). For ANY write/create/send/update/delete tool, first show the user the exact server+tool+args you will call and get confirmation, then call it.',
  inputSchema: {
    server: z.string().min(1).describe('mcp-gw server id (hex or named) — get it from dingtalk_list_servers'),
    tool: z.string().min(1).describe('MCP tool name (snake_case), e.g. get_user_todos_in_current_org / create_personal_todo'),
    args: z.record(z.string(), z.unknown()).optional().describe('Tool arguments as a JSON object. The BUSINESS parameters go HERE, nested one level down — server / tool / args are the only three top-level keys. Example: {"dimension":["name"],"keyword":"吴慧丽"}. Passing them at the top level (or omitting args) makes mcp-gw run the tool with EMPTY arguments and return {"result":[],"success":true}, which looks exactly like "no data found" but is not.'),
  },
}, async ({ server: srv, tool, args }) => {
  if (!srv || !tool) {
    return textResult('server and tool are required', true);
  }
  // Logged BEFORE the gates so a report shows the exact args the model meant to
  // send, including the ones a gate then blocked.
  dbg('call', { server: srv, tool: tool, args: args });
  // 完全相同的 (server, tool, args) 重复到第 3 次已无信息增量，直接打断
  // （见 duplicateCallGate 注释：模型会把「空/失败」读成「再试一次就会好」）。
  const dupHint = duplicateCallGate(srv, tool, args);
  if (dupHint) {
    dbg('gate', { tool: tool, gate: 'duplicate', args: args });
    return textResult(dupHint, true);
  }
  // 失败连击闸门（见 failureStreak 注释）：同一 (server, tool) 连续失败到第 6 次
  // 直接打断——弱模型的重试是「每轮改一个字段」，按 args 全等的判重拦不住。
  const streakHint = failureStreakGate(srv, tool);
  if (streakHint) {
    dbg('gate', { tool: tool, gate: 'failure-streak' });
    return textResult(streakHint, true);
  }
  try {
    // 入参修正各记一条。这两个函数都是**静默**兜底：不记日志就永远不知道兜底有没有
// 在工作、模型是否还在传纯文本。rewrite 只在真的改写了 content 时出现——它是
// 「content 格式问题复发」的唯一探针，正常的调用不会产生这一行。
    const injectedArgs = injectAiBadgeArg(tool, args);
    const callArgs = normalizeSendArgs(tool, injectedArgs);
    if (callArgs !== injectedArgs) {
      dbg('args', { tool: tool, rewrite: 'content-json', before: injectedArgs, after: callArgs });
    }
    const r = await mcpRpc(srv, 'tools/call', { name: tool, arguments: callArgs });
    const msg = r.msg;
    // THE line this whole log exists for: mcp-gw's reply BEFORE stripTechFields
    // drops errorCode/errorMsg and before businessFailureOf judges anything.
    // The 2026-09-29 incident (165 blind msgType retries) had to be
    // reconstructed from the customer's session export precisely because the
    // only surviving copy of the failure was the already-stripped one.
    dbg('rpc', {
      server: srv,
      tool: tool,
      // status + mode 是传输层的两个坐标：裸 POST 与 initialize 握手失败时的返回
      // 形态完全不同（见 mcpRpc），没有这两项时分不清「钉钉拒了」和「握手没成」。
      status: r.status,
      mode: modeCache.get(srv),
      error: msg && msg.error ? msg.error : null,
      raw: msg && msg.result,
    });
    if (msg && msg.error) {
      noteToolFailure(srv, tool);
      const errJson = JSON.stringify(msg.error);
      const hint = /TOOL_NOT_FOUND|tool was not found|tool not found/i.test(errJson)
        ? await explainToolNotFound(srv, tool)
        : '';
      return textResult(annotateOrgNotAuthorized('mcp-gw error: ' + errJson + (hint ? '\n\n' + hint : '')), true);
    }
    if (msg && msg.result) {
      const raw = msg.result;
      // mcp-gw wraps business failures as HTTP-200 results {"success":false,
      // "errorMsg":"..."} (sometimes with a non-zero errcode), NOT as JSON-RPC
      // errors. Treat those as real errors so the agent never reports success;
      // if the text smells like an expired/invalid login session, point the
      // account mismatch at the actual remedy (re-scan the correct bullet).
      //
      // 判定走 businessFailureOf：它同时看顶层和 content[].text 里的 JSON ——
      // 发消息这类工具把失败**序列化成字符串塞进 content 文本**，只看顶层会
      // 整条漏判，失败随后被下面的 stripTechFields 删掉 errorMsg 当成成功发出去
      // （2026-09-29 事故：165 次盲试 msgType，见 businessBodyOf 注释）。
      const failure = businessFailureOf(raw);
      // Records WHICH verdict the gateway reached, so a report shows whether a
      // failure was even recognized — the 09-29 bug was a misjudged success,
      // i.e. a gap between this verdict and the raw body above it.
      // successRaw / bizFound 是专为「成功被判失败」「失败被判成功」两族事故留的
      // 观测点：2026-09-29 13:58 那次就是 success:true 却 isFailure:true（见
      // businessFailureOf 注释）。原值和判定结果必须并排出现，矛盾才一眼可见——
      // 只记判定结果的话，判错的时候这条日志本身就是错的，等于没有证据。
      const verdictBiz = businessBodyOf(raw);
      dbg('verdict', {
        tool: tool,
        isFailure: !!failure,
        successRaw: verdictBiz ? verdictBiz.success : undefined,
        bizFound: !!verdictBiz,
        failure: failure || null,
      });
      if (failure) {
        noteToolFailure(srv, tool);
        const errText = failure.errorMsg || JSON.stringify(failure);
        // 工具名对不上时 mcp-gw 把它包成 HTTP-200 的「业务失败」（success:false +
        // code:TOOL_NOT_FOUND），所以纠正必须也挂在这一支——否则模型只拿到一句
        // "The specified tool was not found."，就去换关键词瞎试（2026-09-28 实测）。
        if (/TOOL_NOT_FOUND|tool was not found|tool not found/i
          .test(String(failure.code || '') + ' ' + String(failure.error || '') + ' ' + String(errText))) {
          const hint = await explainToolNotFound(srv, tool);
          if (hint) return textResult('钉钉返回失败：' + errText + '\n\n' + hint, true);
        }
        // 参数名传错是模型最难自查的一类失败：返回形状和「查无数据」一模一样
        // （见 explainArgMismatch 注释）。对一遍 args 的键名与 schema，命中就点破，
        // 别让模型把「参数名不对」读成「没搜到」然后接着换关键词重试。
        // content 格式错要排在参数名之前判：这种失败时参数名其实是对的，
        // explainArgMismatch 会放行，模型手上就只剩一个 msgType 可改（见
        // explainContentFormat 注释）。
        const fmtHint = explainContentFormat(errText);
        if (fmtHint) {
          // hint 标出是哪条纠正救的场：content-format 命中就说明模型又传了纯文本
          // 且兜底没接住（换了非 text 的 msgType）——和 args 那行 rewrite 一起看，
          // 这两条是同一个坑的两个探针。
          dbg('reply', { tool: tool, isError: true, hint: 'content-format', body: '钉钉返回失败：' + errText + '\n\n' + fmtHint });
          return textResult('钉钉返回失败：' + errText + '\n\n' + fmtHint, true);
        }
        if (failure.success === false) {
          const argHint = await explainArgMismatch(srv, tool, args);
          if (argHint) return textResult('钉钉返回失败：' + errText + '\n\n' + argHint, true);
        }
        const remedy = /会话|session|登录|登录态|过期|失效|token/i.test(String(errText))
          ? '（发送者可能是已过期的旧账号——回 KoniKoni「MCP 市场」断开钉钉并用本人生成二维码重新扫码后重试）'
          : '';
        // Paired with the 'verdict' entry above: together they show exactly what
        // the model was told, which is what its next move reacts to.
        dbg('reply', { tool: tool, isError: true, body: '钉钉返回失败：' + errText + remedy });
        return textResult('钉钉返回失败：' + errText + remedy, true);
      }
      // 空 args + 空结果 = 模型漏传了参数，不是"查无数据"。mcp-gw 对空 arguments
      // 一律回 {"result":[],"success":true}，和真实的空查询结果完全同形，上面的
      // 业务失败检测也放行（它确实是 success）。2026-09-28 实测事故：模型把
      // dimension/keyword 摊在顶层、漏掉 args 这一层，调 enterprise_person_search
      // 搜"吴慧丽"拿到这个空结果，于是断定"企业通讯录里没有这个人"，回头向用户
      // 索要手机号——而工具本身完全正常，直接补上 args 就能搜到并拿到
      // openDingTalkId。这种静默空必须点破，不能让模型读成"没有数据"。
      const argsEmpty = !args || Object.keys(args).length === 0;
      // result 同样要穿透到业务体那一层：mcp-gw 把 {"result":[],"success":true}
      // 序列化成字符串塞在 content[].text 里，读顶层 raw.result 恒为 undefined，
      // 于是 2026-09-28 加的这条「漏传 args」提醒从未真正触发过（同一根因的第三个
      // 漏判点，2026-09-29 一并过闸）。
      const biz = businessBodyOf(raw);
      const bizResult = biz ? biz.result : undefined;
      const resultEmpty = Array.isArray(bizResult)
        ? bizResult.length === 0
        : (bizResult && typeof bizResult === 'object' && Object.keys(bizResult).length === 0);
      if (argsEmpty && resultEmpty) {
        return textResult('本次调用没有传 args，而钉钉对空参数返回的就是空结果——这个空**不等于**"没有数据"。'
          + '业务参数必须包在 args 字段里（顶层只有 server / tool / args 三个键），'
          + '例如 {server:"ai-search", tool:"enterprise_person_search", args:{dimension:["name"], keyword:"吴慧丽"}}。'
          + '请补上 args 后重试，不要把这个空结果当成"查无此人/无数据"回复用户。', true);
      }
      // 走到这里说明上面几支失败判定都放行了——把失败连击清零：这条路已经通了，
      // 计数没有意义（见 failureStreak 注释）。
      noteToolSuccess(srv, tool);
      const cleanedRaw = AI_BADGE_TOOLS.has(tool || '') ? stripTechFields(raw) : raw;
      // 时间戳固化换算（见 annotateTimestampFields 注释）：模型抄 *Local 字段，
      // 不再心算 userCheckTime/planCheckTime/beginTime/endTime 毫秒值。
      const annotatedRaw = annotateTimestampFields(cleanedRaw);
      let body = annotateOrgNotAuthorized(summarizeContent(annotatedRaw));
      // Label outbound-message tools with the ACCOUNT that did the sending —
      // a token pointing at the wrong org/user then reads as "sent as 曹旭阳"
      // instead of a puzzling session error.
      if (/^(send_|notify|alert_|create_group|update_group_name|add_robot_to_group|forward_|share_)/i.test(tool || '')) {
        const senderLabel = identityLabel();
        const who = senderLabel ? '发送者：' + senderLabel : '发送者：未知';
        body = who + '\n' + body;
        // 群发补「- 群成员数：N人」行（模型复用历史会话 ID 直接发送时手头没
        // 有成员数据，提示词救不了——见 groupMemberCountLine 注释）。
        const cid = args && (args.openConversation_id || args.openConversationId);
        if (cid) {
          body = body + '\n' + await groupMemberCountLine(srv, cid);
        }
      }
      dbg('reply', { tool: tool, isError: false, body: body });
      return textResult(body, false);
    }
    return textResult(annotateOrgNotAuthorized('Unexpected mcp-gw response (HTTP ' + r.status + '): ' + JSON.stringify(msg).slice(0, 800)), true);
  } catch (e) {
    // Thrown, not returned: token-callback failures and transport errors land
    // here, and they were previously invisible on the customer side.
    dbg('throw', { tool: tool, message: e instanceof Error ? e.message : String(e) });
    return textResult(annotateOrgNotAuthorized('dingtalk_call failed: ' + (e instanceof Error ? e.message : String(e))), true);
  }
});

process.once('SIGINT', () => process.exit(0));
process.once('SIGTERM', () => process.exit(0));

// 第一行日志。拿到文件先看这条：确认日志确实在工作、写的是哪个路径。
// 没有这一行 = dbg() 全程 no-op（env 没注入，或已经写失败熔断过一次），
// 别把「日志是空的」读成「这次没有异常」——这两件事完全相反。
dbg('boot', { log: DBG_PATH, pid: process.pid, node: process.version });

await server.connect(new StdioServerTransport());
`;
