'use strict';
// DOM 侦察：找「技能与连接器」入口的真实可点击结构
const http = require('http');
const WebSocket = require('ws');
const CDP_PORT = Number(process.env.CDP_PORT || 9223);

const getJson = (path) => new Promise((resolve) => {
  const req = http.get({ host: '127.0.0.1', port: CDP_PORT, path, timeout: 4000 }, (res) => {
    let s = '';
    res.on('data', (d) => (s += d));
    res.on('end', () => { try { resolve(JSON.parse(s)); } catch { resolve(null); } });
  });
  req.on('timeout', () => { req.destroy(); resolve(null); });
  req.on('error', () => resolve(null));
});

(async () => {
  const targets = await getJson('/json');
  const page = targets?.find((t) => t.type === 'page' && !t.url.startsWith('devtools://'));
  if (!page) { console.error('no page'); process.exit(1); }
  const ws = new WebSocket(page.webSocketDebuggerUrl, { maxPayload: 64 * 1024 * 1024 });
  let id = 0;
  const pend = new Map();
  ws.on('message', (raw) => {
    const m = JSON.parse(raw);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  });
  const send = (method, params = {}, ms = 20000) =>
    new Promise((res, rej) => {
      const mid = ++id;
      const t = setTimeout(() => { pend.delete(mid); rej(new Error('timeout ' + method)); }, ms);
      pend.set(mid, (m) => { clearTimeout(t); pend.delete(mid); m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result); });
      ws.send(JSON.stringify({ id: mid, method, params }));
    });
  await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
  await send('Runtime.enable');
  const r = await send('Runtime.evaluate', {
    expression: `(() => {
      const hits = [...document.querySelectorAll('*')]
        .filter(e => (e.textContent || '').trim() === '技能与连接器');
      return JSON.stringify(hits.slice(0, 5).map(e => {
        const chain = [];
        let n = e;
        for (let i = 0; i < 4 && n; i++) {
          chain.push({ tag: n.tagName, cls: String(n.className).slice(0, 80), role: n.getAttribute?.('role'), cursor: getComputedStyle(n).cursor });
          n = n.parentElement;
        }
        return chain;
      }));
    })()`,
    returnByValue: true,
  });
  console.log(r?.result?.value);
  ws.close();
})().catch((e) => { console.error('err:', e.message); process.exit(1); });
