'use strict';
// 技能页：找已安装技能卡片的启用开关并盘点页面
const http = require('http');
const fs = require('fs');
const WebSocket = require('ws');
const CDP_PORT = Number(process.env.CDP_PORT || 9223);
const OUT = process.env.OUT || 'D:/tmp/cr-skills-page.png';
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
  await send('Page.enable');
  const evalIn = async (expr, ms = 20000) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, ms);
    if (r?.exceptionDetails) return 'EXC:' + JSON.stringify(r.exceptionDetails.exception?.description || r.exceptionDetails.text).slice(0, 200);
    return r?.result?.value;
  };
  try { const shot = await send('Page.captureScreenshot', { format: 'png' }, 15000);
  fs.writeFileSync(OUT, Buffer.from(shot.data, 'base64'));
  console.log('[shot]', OUT); } catch (e) { console.log('[shot] FAIL', e.message); }
  // 盘点：所有含"已安装"或 switch 的元素
  const info = await evalIn(`(() => {
    const texts = [...document.querySelectorAll('div,span,button')]
      .filter(e => e.children.length === 0 && (e.textContent || '').trim() === '已安装')
      .map(e => {
        let path = []; let n = e;
        for (let i = 0; i < 5 && n; i++) { path.push(n.tagName + (n.className && typeof n.className === 'string' ? '|' + String(n.className).slice(0, 60) : '')); n = n.parentElement; }
        return path.join(' < ');
      });
    return JSON.stringify({ installedCount: texts.length, samples: texts.slice(0, 5) });
  })()`);
  console.log('[info]', info);
  const btnInfo = await evalIn(`(() => {
    const btns = [...document.querySelectorAll('button')].map(b => (b.textContent || '').trim()).filter(Boolean);
    const uniq = [...new Set(btns)].slice(0, 30);
    return JSON.stringify(uniq);
  })()`);
  console.log('[buttons]', btnInfo);
  ws.close();
})().catch((e) => { console.error('err:', e.message); process.exit(1); });