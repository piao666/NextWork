'use strict';
/**
 * 全功能遍历驱动（阶段 1）：CDP 进入「技能与连接器」页，
 * 切换一个技能开关，观察引擎是否重启/重连/报错。
 * 用法：CDP_PORT=9223 node scripts/perf/cr-fn-skill-toggle.cjs
 */
const http = require('http');
const WebSocket = require('ws');

const CDP_PORT = Number(process.env.CDP_PORT || 9223);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function getJson(path) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port: CDP_PORT, path, timeout: 4000 },
      (res) => {
        let s = '';
        res.on('data', (d) => (s += d));
        res.on('end', () => { try { resolve(JSON.parse(s)); } catch { resolve(null); } });
      },
    );
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
}

(async () => {
  console.log(`[driver] 连 CDP（端口 ${CDP_PORT}）…`);
  let page = null;
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const targets = await getJson('/json');
    page = targets?.find((t) => t.type === 'page' && !t.url.startsWith('devtools://'));
    if (page) break;
    await sleep(500);
  }
  if (!page) { console.error('!! CDP 页面未出现'); process.exit(1); }

  const ws = new WebSocket(page.webSocketDebuggerUrl, { maxPayload: 64 * 1024 * 1024 });
  let id = 0;
  const pending = new Map();
  ws.on('message', (raw) => {
    const m = JSON.parse(raw);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  });
  const send = (method, params = {}, timeoutMs = 20_000) =>
    new Promise((resolve, reject) => {
      const mid = ++id;
      const timer = setTimeout(() => {
        pending.delete(mid);
        reject(new Error(`CDP ${method} timeout after ${timeoutMs}ms`));
      }, timeoutMs);
      pending.set(mid, (m) => {
        clearTimeout(timer);
        pending.delete(mid);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      });
      ws.send(JSON.stringify({ id: mid, method, params }));
    });
  await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
  await send('Runtime.enable');

  const evalIn = async (expr, ms = 20_000) => {
    const r = await send('Runtime.evaluate', {
      expression: expr, awaitPromise: true, returnByValue: true,
    }, ms);
    return r?.result?.value;
  };

  // 1. 点侧边栏「技能与连接器」
  console.log('[driver] 点击侧边栏「技能与连接器」…');
  let step = await evalIn(`(async () => {
    const els = [...document.querySelectorAll('div,span,button,a')]
      .filter(e => (e.textContent || '').trim() === '技能与连接器' && e.children.length === 0);
    if (!els.length) return 'entry-notfound';
    (els[0].closest('button,[role="button"]') || els[0]).click();
    await new Promise(r => setTimeout(r, 4000));
    return 'clicked:' + document.title + ':' + location.hash;
  })()`);
  console.log(`[driver] 导航结果: ${step}`);
  if (String(step).startsWith('entry-notfound')) { ws.close(); process.exit(1); }

  // 2. 看技能列表长什么样（找开关类元素）
  const listInfo = await evalIn(`(() => {
    const switches = [...document.querySelectorAll('[class*="switch" i],[class*="toggle" i],[role="switch"]')];
    const names = [...document.querySelectorAll('div,span')]
      .filter(e => e.children.length === 0 && (e.textContent || '').trim().length > 1)
      .map(e => e.textContent.trim()).slice(0, 60);
    return JSON.stringify({ switchCount: switches.length, sampleNames: names });
  })()`);
  console.log(`[driver] 页面概览: ${listInfo}`);

  ws.close();
  console.log('[driver] 阶段 1 完成（导航+盘点）。切换动作另跑阶段 2。');
})().catch((e) => { console.error('driver error:', e.message); process.exit(1); });
