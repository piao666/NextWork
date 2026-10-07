'use strict';
// CDP 表达式求值：echo "<js表达式>" | node scripts/perf/cdp-eval.cjs
// 连 Electron --remote-debugging-port=9222 的 page target，跑一段 JS 并回显结果。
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
  let expr = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) expr += chunk;
  expr = expr.trim();
  if (!expr) {
    console.error('用法: echo "<js表达式>" | node scripts/perf/cdp-eval.cjs');
    process.exit(1);
  }

  const targets = await getJson('/json');
  const page = targets.find(t => t.type === 'page' && !t.url.startsWith('devtools://'));
  if (!page) {
    console.error('(no page target)');
    process.exit(2);
  }

  const ws = new WebSocket(page.webSocketDebuggerUrl, { maxPayload: 64 * 1024 * 1024 });
  let id = 0;
  const pending = new Map();
  ws.on('message', raw => {
    const m = JSON.parse(raw);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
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

  const r = await send('Runtime.evaluate', {
    expression: expr,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
  });
  if (r.exceptionDetails) {
    console.error('EXCEPTION:', JSON.stringify(r.exceptionDetails, null, 1));
    ws.close();
    process.exit(3);
  }
  const value = r.result ? r.result.value : undefined;
  console.log(typeof value === 'string' ? value : JSON.stringify(value, null, 1));
  ws.close();
})().catch(e => {
  console.error('CDP error:', e.message);
  process.exit(1);
});