'use strict';
/**
 * Step 2 真机验证（IPC 直达版）：不赌 UI 的引擎 phase 窗口赛跑，
 * 从 CDP console 直接调 window.electron.cowork.direct.start IPC，
 * 验证 main 侧 DirectStart handler 的 classify + route 全链路。
 *
 * 前置：dev app 以 COWORK_DIRECT_ROUTE_TIER=1 ELECTRON_REMOTE_DEBUGGING_PORT=9223 启动
 * （引擎 running 也没关系——direct.start handler 不依赖引擎 phase）。
 * 用法：CDP_PORT=9223 node scripts/perf/cr-tier2-direct-ipc.cjs "消息"
 */
const http = require('http');
const WebSocket = require('ws');

const CDP_PORT = Number(process.env.CDP_PORT || 9223);
const MESSAGE = process.argv[2] || '这个 bug 只在并发的时候出现，帮我排查一下思路：多个线程同时写同一个 map，偶尔会丢数据';
const SESSION_ID = process.env.CR_SESSION_ID || 'temp-cr-verify-ipc-1';

function getJson(path) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port: CDP_PORT, path, timeout: 4000 },
      res => {
        let s = '';
        res.on('data', d => (s += d));
        res.on('end', () => { try { resolve(JSON.parse(s)); } catch { resolve(null); } });
      },
    );
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  console.log(`[driver] 等 CDP 页面（端口 ${CDP_PORT}）…`);
  let page = null;
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const targets = await getJson('/json');
    page = targets?.find(t => t.type === 'page' && !t.url.startsWith('devtools://'));
    if (page) break;
    await sleep(500);
  }
  if (!page) { console.error('!! CDP 页面未出现'); process.exit(1); }
  console.log(`[driver] page: ${page.url}`);

  const ws = new WebSocket(page.webSocketDebuggerUrl, { maxPayload: 64 * 1024 * 1024 });
  let id = 0;
  const pending = new Map();
  ws.on('message', raw => {
    const m = JSON.parse(raw);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  });
  const send = (method, params = {}, timeoutMs = 30_000) =>
    new Promise((resolve, reject) => {
      const mid = ++id;
      const timer = setTimeout(() => {
        pending.delete(mid);
        reject(new Error(`CDP ${method} timeout after ${timeoutMs}ms`));
      }, timeoutMs);
      pending.set(mid, m => {
        clearTimeout(timer);
        pending.delete(mid);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      });
      ws.send(JSON.stringify({ id: mid, method, params }));
    });
  await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
  await send('Runtime.enable');

  // 直调 IPC：不带 modelOverride（让路由分支有生效条件）
  console.log('[driver] 直调 direct.start IPC …');
  const startExpr = `(async () => {
    const r = await window.electron.cowork.direct.start({
      sessionId: ${JSON.stringify(SESSION_ID)},
      prompt: ${JSON.stringify(MESSAGE)},
      agentId: 'main',
    });
    return JSON.stringify(r);
  })()`;
  const t0 = Date.now();
  const r = await send('Runtime.evaluate', {
    expression: startExpr, awaitPromise: true, returnByValue: true,
  }, 40_000);
  console.log(`[driver] direct.start 返回（${Date.now() - t0}ms）: ${r?.result?.value}`);

  // 等流跑完再查状态
  await sleep(20_000);
  const statusExpr = `(async () => JSON.stringify(await window.electron.cowork.direct.status()))()`;
  try {
    const s = await send('Runtime.evaluate', {
      expression: statusExpr, awaitPromise: true, returnByValue: true,
    }, 15_000);
    console.log(`[driver] direct.status: ${s?.result?.value}`);
  } catch (e) {
    console.log(`[driver] direct.status 查询失败: ${e.message}`);
  }
  ws.close();
  console.log('[driver] 完成。请查主进程日志 [CoworkDirect] classify / route / start 行。');
})().catch(e => { console.error('driver error:', e.message); process.exit(1); });
