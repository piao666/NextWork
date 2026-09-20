'use strict';
/**
 * 样式调试会话的真机核验工具（CDP）。
 *
 * 前置：dev 实例以 ELECTRON_REMOTE_DEBUGGING_PORT=9222 启动。
 * 用法：
 *   node scripts/perf/style-debug-verify.cjs open            点开/关掉「样式调试」悬浮开关
 *   node scripts/perf/style-debug-verify.cjs report          假会话概览：轮数、关键词命中、折叠组
 *   node scripts/perf/style-debug-verify.cjs state executed  切到某档底部状态并 dump 底部区域
 *   node scripts/perf/style-debug-verify.cjs diff            diff 配色核验（表格底色 / 正文字色）
 *   node scripts/perf/style-debug-verify.cjs wait            等页面就绪（轮询直到有内容）
 */
const http = require('http');
const WebSocket = require('ws');

const CDP_PORT = process.env.CDP_PORT || 9222;
const action = process.argv[2] || 'report';
const arg = process.argv[3] || '';

const getJson = path => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port: CDP_PORT, path }, res => {
    let body = '';
    res.on('data', chunk => (body += chunk));
    res.on('end', () => resolve(JSON.parse(body)));
  }).on('error', reject);
});

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function connect() {
  const targets = await getJson('/json');
  const page = targets.find(t => t.type === 'page' && !t.url.startsWith('devtools://'));
  if (!page) throw new Error('no page target');
  const ws = new WebSocket(page.webSocketDebuggerUrl, { maxPayload: 64 * 1024 * 1024 });
  await new Promise(resolve => ws.on('open', resolve));

  let seq = 0;
  const pending = new Map();
  const logs = [];
  ws.on('message', raw => {
    const message = JSON.parse(raw);
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
      return;
    }
    if (message.method === 'Runtime.consoleAPICalled' || message.method === 'Log.entryAdded') {
      logs.push(message);
    }
  });

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, m => (m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result)));
    ws.send(JSON.stringify({ id, method, params }));
  });

  await send('Runtime.enable');
  await send('Log.enable');

  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails) {
      throw new Error(`evaluate failed: ${JSON.stringify(result.exceptionDetails).slice(0, 400)}`);
    }
    return result.result ? result.result.value : undefined;
  };

  return { ws, send, evaluate, logs };
}

const CLICK_TOGGLE = `(() => {
  const buttons = [...document.querySelectorAll('button')];
  const toggle = buttons.find(b => (b.textContent || '').trim().startsWith('样式调试'));
  if (!toggle) return 'toggle-not-found';
  toggle.click();
  return (toggle.textContent || '').trim();
})()`;

const REPORT = `(() => {
  const blocks = document.querySelectorAll('[data-export-role="assistant-block"]');
  const text = document.body.innerText;
  const keywords = ['TTFError', 'gen_mooncake_pdf.py', '月饼', '已压缩', 'proposed_plan', 'kv-mooncake', '提案.md',
    '素材核对', 'Unified', 'Split', '生成中', '执行中', '引擎准备中', '已完成', '企业AI工作台'];
  const hits = {};
  for (const word of keywords) hits[word] = text.includes(word);
  const foldHeaders = [...document.querySelectorAll('button')]
    .map(b => (b.textContent || '').replace(/\\s+/g, ' ').trim())
    .filter(t => /^\\+\\d+/.test(t) || /创建|编辑|修改|运行|执行/.test(t) && t.length < 80)
    .slice(0, 12);
  return JSON.stringify({
    toggleText: [...document.querySelectorAll('button')]
      .map(b => (b.textContent || '').trim())
      .find(t => t.startsWith('样式调试')) || '',
    turnBlocks: blocks.length,
    textLength: text.length,
    keywords: hits,
    foldHeaders,
    textHead: text.slice(0, 300),
  }, null, 1);
})()`;

const STATE_BUTTON_LABELS = {
  generating: '生成中',
  executing: '执行中',
  preparing: '引擎准备中',
  completed: '已完成',
};

async function main() {
  const { ws, send, evaluate, logs } = await connect();

  if (action === 'open') {
    console.log(await evaluate(CLICK_TOGGLE));
    // 假会话是 8 轮全量渲染（diff 表格 + 长输出预览 + 产物卡片），首帧会超过 1.2s，
    // 固定等待会把「已经渲染完」误判成没渲染 —— 轮询到开关状态与内容一致为止。
    for (let i = 0; i < 24; i += 1) {
      const info = JSON.parse(await evaluate(`(() => JSON.stringify({
        blocks: document.querySelectorAll('[data-export-role="assistant-block"]').length,
        toggle: [...document.querySelectorAll('button')]
          .map(b => (b.textContent || '').trim())
          .find(t => t.startsWith('样式调试')) || '',
      }))()`));
      if (info.toggle.includes('开') === (info.blocks > 0)) break;
      await sleep(300);
    }
    console.log(await evaluate(REPORT));
    ws.close();
    return;
  }

  if (action === 'wait') {
    for (let i = 0; i < 90; i += 1) {
      const value = await evaluate(`(() => {
        const root = document.getElementById('root');
        return JSON.stringify({
          readyState: document.readyState,
          rootTextLen: root ? root.innerText.length : -1,
          buttons: document.querySelectorAll('button').length,
        });
      })()`);
      const info = JSON.parse(value);
      if (info.rootTextLen > 40 && info.buttons > 5) {
        console.log('ready:', value);
        ws.close();
        return;
      }
      await sleep(2000);
    }
    console.log('timeout waiting for renderer');
    ws.close();
    process.exit(3);
  }

  if (action === 'report') {
    console.log(await evaluate(REPORT));
    ws.close();
    return;
  }

  if (action === 'state') {
    const label = STATE_BUTTON_LABELS[arg] || arg;
    const clicked = await evaluate(`(() => {
      const target = [...document.querySelectorAll('button')]
        .find(b => (b.textContent || '').trim() === ${JSON.stringify(label)});
      if (!target) return 'state-button-not-found';
      target.click();
      return 'clicked:' + ${JSON.stringify(label)};
    })()`);
    console.log(clicked);
    await sleep(1200);
    const bottom = await evaluate(`(() => {
      const blocks = [...document.querySelectorAll('[data-export-role="assistant-block"]')];
      const last = blocks[blocks.length - 1];
      const text = last ? last.innerText : document.body.innerText;
      return JSON.stringify({
        blockCount: blocks.length,
        lastBlockTail: text.slice(-600),
        hasTypingDots: !!document.querySelector('[data-testid="typing-dots"], .typing-dots'),
        animatedDots: document.querySelectorAll('.animate-bounce').length,
        activityRows: document.querySelectorAll('[data-activity-stage], [data-testid="activity-timeline"] > *').length,
      }, null, 1);
    })()`);
    console.log(bottom);
    ws.close();
    return;
  }

  if (action === 'diff') {
    const value = await evaluate(`(() => {
      const hosts = [...document.querySelectorAll('div')].filter(el =>
        /rounded-lg/.test(el.className) && /overflow-hidden/.test(el.className) && /border/.test(el.className));
      const rows = [...document.querySelectorAll('table tr')].map(tr => {
        const cells = [...tr.children];
        const bg = getComputedStyle(tr).backgroundColor;
        const bodyCell = cells[cells.length - 1];
        return {
          bg,
          textColor: bodyCell ? getComputedStyle(bodyCell).color : null,
          marker: cells[2] ? (cells[2].textContent || '').trim() : '',
          sample: bodyCell ? (bodyCell.textContent || '').slice(0, 40) : '',
        };
      });
      const unique = [];
      for (const row of rows) {
        const key = row.bg + '|' + row.textColor + '|' + row.marker;
        if (!unique.some(item => item.bg === row.bg && item.textColor === row.textColor && item.marker === row.marker)) {
          unique.push(row);
        }
      }
      return JSON.stringify({ diffHostCount: hosts.length, rowSample: unique.slice(0, 8) }, null, 1);
    })()`);
    console.log(value);
    console.log('console errors:', logs.filter(l => (l.params?.type === 'error')).length);
    ws.close();
    return;
  }

  if (action === 'focus') {
    // 窗口在后台时 Chromium 会节流 IntersectionObserver —— 懒渲染的轮次不触发。
    await send('Page.bringToFront');
    await sleep(800);
    console.log(await evaluate(`JSON.stringify({visibility: document.visibilityState, hasFocus: document.hasFocus()})`));
    ws.close();
    return;
  }

  if (action === 'activate') {
    // 窗口未显示时 Chromium 会节流 IntersectionObserver（懒渲染不触发）：
    // 强制页面进入 active 生命周期 + 焦点模拟，绕开渲染节流。
    try {
      await send('Page.setWebLifecycleState', { state: 'active' });
    } catch (error) {
      console.log('setWebLifecycleState failed:', error.message);
    }
    try {
      await send('Emulation.setFocusEmulationEnabled', { enabled: true });
    } catch (error) {
      console.log('setFocusEmulationEnabled failed:', error.message);
    }
    await sleep(1500);
    console.log(await evaluate(`JSON.stringify({
      visibility: document.visibilityState,
      hasFocus: document.hasFocus(),
      blocks: document.querySelectorAll('[data-export-role="assistant-block"]').length,
    })`));
    ws.close();
    return;
  }

  if (action === 'eval') {
    console.log(await evaluate(arg));
    ws.close();
    return;
  }

  if (action === 'errors') {
    const errors = logs
      .filter(l => l.method === 'Log.entryAdded'
        ? l.params?.entry?.level === 'error'
        : l.params?.type === 'error')
      .map(l => (l.params?.entry?.text || (l.params?.args || []).map(a => a.value ?? a.description ?? '').join(' ')))
      .slice(0, 15);
    console.log(JSON.stringify(errors, null, 1));
    ws.close();
    return;
  }

  console.log('unknown action:', action);
  ws.close();
  process.exit(2);
}

main().catch(error => {
  console.error('verify error:', error.message);
  process.exit(1);
});