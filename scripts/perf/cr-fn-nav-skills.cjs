'use strict';
// 截图 + 正确点击入口 + 进技能页盘点
const http = require('http');
const fs = require('fs');
const WebSocket = require('ws');
const CDP_PORT = Number(process.env.CDP_PORT || 9223);
const OUT = process.env.OUT || '/d/tmp/cr-fn-shot-1.png';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
    return r?.result?.value;
  };

  // 正确点法：直接找包含该文本的 BUTTON（外层），pointer 事件 + click
  console.log('[driver] 点击「技能与连接器」BUTTON…');
  const nav = await evalIn(`(async () => {
    const btn = [...document.querySelectorAll('button')]
      .find(e => (e.textContent || '').trim() === '技能与连接器');
    if (!btn) return 'btn-notfound';
    btn.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    btn.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
    btn.click();
    await new Promise(r => setTimeout(r, 5000));
    return 'clicked:' + location.pathname + location.hash;
  })()`, 30000);
  console.log(`[driver] 导航: ${nav}`);

  await sleep(2000);
  const shot = await send('Page.captureScreenshot', { format: 'png' }, 30000);
  fs.writeFileSync(OUT, Buffer.from(shot.data, 'base64'));
  console.log(`[driver] 截图已存 ${OUT}`);

  // 盘点技能页
  const info = await evalIn(`(() => {
    const texts = [...document.querySelectorAll('div,span,button')]
      .filter(e => e.children.length === 0 && (e.textContent || '').trim().length > 1)
      .map(e => e.textContent.trim());
    const switches = [...document.querySelectorAll('[role="switch"],[class*="switch" i]')];
    return JSON.stringify({ textSample: texts.slice(0, 80), switchCount: switches.length });
  })()`);
  console.log(`[driver] 页面盘点: ${info}`);
  ws.close();
})().catch((e) => { console.error('err:', e.message); process.exit(1); });
