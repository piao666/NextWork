'use strict';
// 进「技能与连接器」页，dump HTML-PPT 技能卡片的完整 DOM 结构找开关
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
  const evalIn = async (expr, ms = 20000) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, ms);
    return r?.result?.value;
  };
  // 进技能页（如果还未在）：找侧边栏「技能与连接器」
  const nav = await evalIn(`(async () => {
    const btn = [...document.querySelectorAll('button')]
      .find(e => (e.textContent || '').trim() === '技能与连接器');
    if (!btn) return 'maybe-already';
    btn.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    btn.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
    btn.click();
    await new Promise(r => setTimeout(r, 4000));
    return 'clicked';
  })()`, 30000);
  console.log('[nav]', nav);
  // dump HTML-PPT 卡片的祖先 DOM
  const dump = await evalIn(`(() => {
    const hits = [...document.querySelectorAll('*')]
      .filter(e => (e.textContent || '').trim().startsWith('HTML-PPT'));
    if (!hits.length) return 'htmlppt-notfound';
    // 找包含「安装/已安装/启用」开关的最近卡片祖先
    const card = hits[0].closest('div');
    // 向上爬找到包含 switch 语义元素的卡片
    const findCard = (el) => {
      let n = el;
      for (let i = 0; i < 10 && n; i++) {
        const inner = [...n.querySelectorAll('[role="switch"],button,[class*="switch" i],input[type=checkbox]')];
        if (inner.length) return { cardTag: n.tagName, cardCls: String(n.className).slice(0,120), inner: inner.map(x => ({ tag: x.tagName, role: x.getAttribute('role'), cls: String(x.className).slice(0,80), text: (x.textContent||'').trim().slice(0,30) })) };
        n = n.parentElement;
      }
      return null;
    };
    const c = findCard(hits[0]);
    return JSON.stringify(c || 'no-switch-in-ancestors');
  })()`, 20000);
  console.log('[dump]', dump);
  ws.close();
})().catch((e) => { console.error('err:', e.message); process.exit(1); });