'use strict';
// CDP 快照：连 Electron --remote-debugging-port=9222，dump 当前 page 的 DOM/React/console 状态
const http = require('http');
const WebSocket = require('ws');

const CDP_PORT = process.env.CDP_PORT || 9222;

function getJson(path) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: CDP_PORT, path }, res => {
      let s = '';
      res.on('data', d => (s += d));
      res.on('end', () => resolve(JSON.parse(s)));
    }).on('error', reject);
  });
}

(async () => {
  const targets = await getJson('/json');
  console.log('== targets ==');
  for (const t of targets) {
    console.log(`- ${t.type} | ${t.title} | ${t.url}`.slice(0, 160));
  }
  const page = targets.find(t => t.type === 'page' && !t.url.startsWith('devtools://'));
  if (!page) {
    console.log('(no user page target)');
    process.exit(2);
  }
  const ws = new WebSocket(page.webSocketDebuggerUrl, { maxPayload: 64 * 1024 * 1024 });
  let id = 0;
  const pending = new Map();
  const messages = [];
  ws.on('message', raw => {
    const m = JSON.parse(raw);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    } else if (m.method) {
      messages.push(m);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const mid = ++id;
      pending.set(mid, m => (m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result)));
      ws.send(JSON.stringify({ id: mid, method, params }));
    });
  await new Promise(r => ws.on('open', r));

  await send('Runtime.enable');
  await send('Log.enable');
  await send('Page.enable');

  const expr = `(() => {
    const q = s => document.querySelector(s);
    const rootEl = document.getElementById('root');
    const splash = q('.splash');
    const body = document.body;
    const info = {
      title: document.title,
      readyState: document.readyState,
      url: location.href,
      bodyChildCount: body ? body.childElementCount : -1,
      hasRoot: !!rootEl,
      rootChildCount: rootEl ? rootEl.childElementCount : -1,
      rootHtmlLen: rootEl ? rootEl.innerHTML.length : -1,
      rootText: rootEl ? rootEl.innerText.slice(0, 300) : '',
      splashPresent: !!splash,
      splashClass: splash ? splash.className : null,
      appMountFailure: !!q('.app-mount-error'),
      hasReactRoot: !!(rootEl && rootEl._reactRootContainer),
      bg: body ? getComputedStyle(body).backgroundColor : '',
    };
    return JSON.stringify(info, null, 1);
  })()`;
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  console.log('== page snapshot ==');
  console.log(r.result && r.result.result ? r.result.result.value : JSON.stringify(r));
  ws.close();
})().catch(e => {
  console.error('CDP error:', e.message);
  process.exit(1);
});