'use strict';
/**
 * Step 1 真机验证驱动：连 dev app 的 CDP，在引擎冷启动窗口（textarea 一出现）
 * 自动发一条纯文本消息，触发 tier-1 direct 链路。主进程日志里应出现
 * `[CoworkDirect] classify #N ... result=category/complexity took=...ms`。
 *
 * 前置：dev app 以 COWORK_DIRECT_CLASSIFY=1 ELECTRON_REMOTE_DEBUGGING_PORT=9222 启动。
 * 用法：node scripts/perf/cr-tier1-cdp-send.cjs "消息内容"
 */
const http = require('http');
const WebSocket = require('ws');

const CDP_PORT = Number(process.env.CDP_PORT || 9222);
const SKILL_QUERY = (process.env.CR_SKILL_QUERY || '').trim();
const RESPONSE_WAIT_MS = Number(process.env.CR_WAIT_MS || 25_000);
const MESSAGE = process.argv[2] || '帮我把这段产品文案润色一下：我们的软件很快，功能很多，界面好看，大家快来用。';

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
    // DevTools HTTP 端口积压时会"接受连接但永不响应"（2026-09-12 实测）
    // — 4s 超时兜底，别让页面探测挂死。
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForPage(deadlineMs) {
  const deadline = Date.now() + deadlineMs;
  while (Date.now() < deadline) {
    const targets = await getJson('/json');
    const page = targets?.find(t => t.type === 'page' && !t.url.startsWith('devtools://'));
    if (page) return page;
    await sleep(500);
  }
  return null;
}

(async () => {
  console.log(`[driver] 等 CDP 页面（端口 ${CDP_PORT}）…`);
  const page = await waitForPage(90_000);
  if (!page) { console.error('!! CDP 页面未出现（app 是否带 ELECTRON_REMOTE_DEBUGGING_PORT 启动？）'); process.exit(1); }
  console.log(`[driver] page: ${page.url}`);

  const ws = new WebSocket(page.webSocketDebuggerUrl, { maxPayload: 64 * 1024 * 1024 });
  let id = 0;
  const pending = new Map();
  ws.on('message', raw => {
    const m = JSON.parse(raw);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  });
  const send = (method, params = {}, timeoutMs = 20_000) =>
    new Promise((resolve, reject) => {
      const mid = ++id;
      // DevTools 侧长任务/挂起会让 evaluate 永不返回 — 没有超时的话整个
      // 驱动卡死且 CDP HTTP 端口跟着积压（2026-09-12 实测）。超时即放弃本次调用。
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

  // 等 React 挂载出 prompt textarea（冷启窗口内出现即发）
  console.log('[driver] 等 prompt textarea 出现（React 挂载）…');
  const textareaExpr = `(() => {
    const tas = Array.from(document.querySelectorAll('textarea'));
    const visible = tas.filter(t => t.offsetParent !== null && !t.disabled && t.getClientRects().length > 0);
    return visible.length ? visible.map(t => ({ placeholder: t.placeholder, cls: t.className.slice(0, 60) })) : null;
  })()`;
  let textareas = null;
  const taDeadline = Date.now() + 90_000;
  while (Date.now() < taDeadline) {
    let r = null;
    try {
      r = await send('Runtime.evaluate', { expression: textareaExpr, returnByValue: true });
    } catch {
      // DevTools 长任务会偶发超时 — 继续轮询而不是整个退出
    }
    if (r?.result?.value && r.result.value.length) { textareas = r.result.value; break; }
    await sleep(400);
  }
  if (!textareas) { console.error('!! 90s 内未见可见 textarea'); ws.close(); process.exit(1); }
  console.log(`[driver] textarea 就绪: ${JSON.stringify(textareas)}`);

  // 给登录态/config 恢复留 2s，避免 submit 被静默拦截
  await sleep(2000);

  // 可选：先点"新建任务"（无 modelOverride 的全新会话）——Step 3 引擎侧
  // 路由验证用（有手选模型的老会话会被"手选让位"门控挡掉路由）。
  if (process.env.CR_NEW_CHAT === '1') {
    try {
      const r = await send('Runtime.evaluate', {
        expression: `(() => {
          const btn = document.querySelector('[data-onboarding-target="new-task"]');
          if (!btn) return 'no_button';
          btn.click();
          return 'clicked';
        })()`,
        returnByValue: true,
      });
      console.log(`[driver] 新建会话: ${r?.result?.value}`);
      await sleep(2500);
    } catch (e) {
      console.log(`[driver] 新建会话点击失败: ${e.message}（继续用当前会话）`);
    }
  }

  // 发消息：native setter 塞值（让 React onChange 感知）→ 派发 Enter。
  // 发完轮询消息是否真进了会话视图；没进则重派（最多 3 次）。
  if (SKILL_QUERY) {
    const selectSkillExpr = `(async () => {
      const skillButton = [...document.querySelectorAll('button')]
        .find(button => (button.getAttribute('aria-label') || '').includes('\u6280\u80fd'));
      if (!skillButton) return 'no_skill_button';
      skillButton.click();
      await new Promise(resolve => setTimeout(resolve, 500));
      const popover = document.querySelector('[data-skill-popover]');
      const input = popover?.querySelector('input[type="text"]');
      if (!popover || !input) return 'no_skill_popover';
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, ${JSON.stringify(SKILL_QUERY)});
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(resolve => setTimeout(resolve, 500));
      const query = ${JSON.stringify(SKILL_QUERY.toLowerCase())};
      const item = [...popover.querySelectorAll('button')]
        .find(button => (button.textContent || '').trim().toLowerCase().includes(query));
      if (!item) return 'skill_not_found';
      item.click();
      await new Promise(resolve => setTimeout(resolve, 300));
      return 'selected:' + (item.textContent || '').trim().slice(0, 80);
    })()`;
    const selected = await send('Runtime.evaluate', {
      expression: selectSkillExpr,
      awaitPromise: true,
      returnByValue: true,
    });
    console.log(`[driver] skill: ${selected?.result?.value}`);
  }

  const sendExpr = `(() => {
    const tas = Array.from(document.querySelectorAll('textarea'))
      .filter(t => t.offsetParent !== null && !t.disabled && t.getClientRects().length > 0);
    const ta = tas[tas.length - 1];
    if (!ta) return 'no_textarea';
    if (!ta.value) {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, ${JSON.stringify(MESSAGE)});
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    }
    ta.focus();
    const enter = new KeyboardEvent('keydown', {
      key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true,
    });
    Object.defineProperty(enter, 'isComposing', { get: () => false });
    ta.dispatchEvent(enter);
    return 'sent:' + ta.value.slice(0, 30);
  })()`;
  const bodyTextExpr = `document.body.innerText.slice(0, 4000)`;
  const t0 = Date.now();
  let confirmed = false;
  for (let attempt = 1; attempt <= 3 && !confirmed; attempt++) {
    let r = null;
    try {
      r = await send('Runtime.evaluate', { expression: sendExpr, returnByValue: true });
    } catch (e) {
      console.log(`[driver] 第${attempt}次派发 evaluate 失败: ${e.message}`);
    }
    console.log(`[driver] 消息派发(第${attempt}次) at +${Date.now() - t0}ms → ${r?.result?.value || '(evaluate 失败)'}`);
    // 轮询 12s：消息文本出现在 body 且页面脱离纯首页（出现会话视图特征）
    const pollDeadline = Date.now() + 12_000;
    while (Date.now() < pollDeadline) {
      await sleep(1500);
      try {
        const r2 = await send('Runtime.evaluate', { expression: bodyTextExpr, returnByValue: true });
        const body = r2?.result?.value || '';
        const snippet = MESSAGE.slice(0, 12);
        if (body.includes(snippet) && body.split(snippet).length >= 2) { confirmed = true; break; }
      } catch {
        // DevTools 偶发超时，继续下一轮
      }
    }
    if (!confirmed) console.log(`[driver] 第${attempt}次派发后 12s 内未见消息进入会话，重试…`);
  }
  console.log(`[driver] 发送确认=${confirmed}`);

  // 等响应渲染（direct 流式回复开始），给分类+模型 25s
  await sleep(RESPONSE_WAIT_MS);
  const resultExpr = `(() => {
    const root = document.getElementById('root');
    return root ? root.innerText.slice(0, 600) : '';
  })()`;
  const r2 = await send('Runtime.evaluate', { expression: resultExpr, returnByValue: true });
  console.log('[driver] 页面文本（前 600 字）:\n' + (r2?.result?.value || '(空)'));
  ws.close();
  console.log('[driver] 完成。请查主进程日志 [CoworkDirect] classify / start / firstResponse 行。');
})().catch(e => { console.error('driver error:', e.message); process.exit(1); });
