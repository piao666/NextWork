'use strict';
/**
 * office-e2e.cjs — Office 技能打包产物端到端验证驱动（CDP）。
 *
 * 四个任务，每个都验「脚本能在打包产物里跑通」，不是验「模型答得好不好」：
 *   1. xlsx   → 验 openpyxl 可 import 且能产出合规表
 *   2. docx   → 验 S3 链路（convert.mjs → apply-signature → assert_layout）
 *   3. pptx   → 验 pptxgenjs 可 require 且 qa_deck 通过
 *   4. pdf    → 验 pymupdf 可 import 且能读出文本
 *
 * 用法：
 *   node office-e2e.cjs probe                    # 只探测页面结构，不发消息
 *   node office-e2e.cjs send <1|2|3|4|all>       # 发指定任务
 *   node office-e2e.cjs collect                  # 收集产物 + 落盘清单
 *   node office-e2e.cjs report                   # 汇总验收结论
 *
 * 前置：应用以 ELECTRON_REMOTE_DEBUGGING_PORT=9222 启动。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');

const CDP_PORT = Number(process.env.CDP_PORT || 9222);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- 四任务
// 设计原则：每条 prompt 都要求「把校验结果写进回复」，这样验收不必只靠看文件，
// 还能从对话文本里读到脚本是否真的跑过（避免模型「我做好了」但没跑门禁）。
const TASKS = {
  1: {
    name: 'xlsx（openpyxl）',
    skill: 'xlsx',
    waitMs: 180_000,
    prompt: [
      '请用 xlsx 技能做一份销售分析表，保存为 sales.xlsx，放在当前工作目录。',
      '要求：三个产品（A/B/C）的单价、数量、金额，金额列必须是公式而不是写死的值。',
      '表头微软雅黑 11pt 加粗，关闭网格线，冻结首行，隔行浅灰底纹。',
      '做完后必须运行版式门禁并把你实际看到的输出贴给我：',
      'python "$SKILLS_ROOT/office-base/assert_sheet_layout.py" sales.xlsx',
      '如果门禁报错，修到通过为止；把最终的「结果: PASS」那行原样贴出来。',
    ].join(''),
  },
  2: {
    name: 'docx（S3 链路）',
    skill: 'docx',
    waitMs: 240_000,
    prompt: [
      '请用 docx 技能生成一份正式的服务协议，文件名 agreement.docx，放当前工作目录。',
      '内容不需要长，一页即可，但必须走完整的排版链路（S1 内容 → S2 版式 → S3 转 docx），',
      '不要自己写 Python 脚本直接拼 docx。',
      '页脚要有页码。做完后必须跑版式门禁并把输出贴给我：',
      'python "$SKILLS_ROOT/office-base/assert_layout.py" agreement.docx --signature general-doc',
      '把「总计 N：PASS x / FAIL y」那行原样贴出来，FAIL 必须为 0。',
    ].join(''),
  },
  3: {
    name: 'pptx（pptxgenjs）',
    skill: 'pptx',
    waitMs: 240_000,
    prompt: [
      '请用 pptx 技能做一份 3 页的季度汇报 PPT，文件名 report.pptx，放当前工作目录。',
      '每页要有真实的视觉元素（数字卡或图表），不要纯文字页。至少用 3 个不同的强调色。',
      '做完后必须跑 qa_deck 并把结果贴给我：',
      'python "$SKILLS_ROOT/pptx/scripts/qa_deck.py" report.pptx',
      '把「结果: PASS  error=0」那行原样贴出来。如果有 error，修到 0 为止。',
    ].join(''),
  },
  4: {
    name: 'pdf（pymupdf）',
    skill: 'pdf',
    waitMs: 150_000,
    prompt: [
      '请用 pdf 技能读取当前工作目录下的 sample.pdf（如果不存在，先用 reportlab 生成一份两页的测试 PDF 并命名 sample.pdf，内容写「PDF 读取测试 第1页/第2页」）。',
      '然后抽取出全部文本，把每页的文本内容分别列给我。',
      '同时告诉我你用的是哪个库（pymupdf 还是 pdfplumber）、版本号是多少。',
      '最后运行 PDF 门禁并贴出输出：',
      'python "$SKILLS_ROOT/office-base/validate.py" sample.pdf',
    ].join(''),
  },
};

// ---------------------------------------------------------------- CDP 基础
function getJson(p) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: CDP_PORT, path: p, timeout: 4000 }, (res) => {
      let s = '';
      res.on('data', (d) => (s += d));
      res.on('end', () => { try { resolve(JSON.parse(s)); } catch { resolve(null); } });
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
}

async function connect() {
  const targets = await getJson('/json');
  if (!targets) throw new Error(`CDP 端口 ${CDP_PORT} 连不上（应用是否带 ELECTRON_REMOTE_DEBUGGING_PORT=9222 启动？）`);
  const page = targets.find((t) => t.type === 'page' && !t.url.startsWith('devtools://'));
  if (!page) throw new Error('没有可用的 page target');
  const ws = new WebSocket(page.webSocketDebuggerUrl, { maxPayload: 64 * 1024 * 1024 });
  let id = 0;
  const pending = new Map();
  ws.on('message', (raw) => {
    const m = JSON.parse(raw);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  });
  const send = (method, params = {}, timeoutMs = 30_000) => new Promise((resolve, reject) => {
    const mid = ++id;
    const timer = setTimeout(() => {
      pending.delete(mid);
      reject(new Error(`CDP ${method} timeout ${timeoutMs}ms`));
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
  const evalJs = async (expr, awaitPromise = false) => {
    const r = await send('Runtime.evaluate', {
      expression: expr, returnByValue: true, awaitPromise,
    });
    if (r.exceptionDetails) {
      throw new Error('页面 JS 异常: ' + (r.exceptionDetails.text || '') +
        ' ' + (r.exceptionDetails.exception?.description || ''));
    }
    return r.result?.value;
  };
  return { ws, send, evalJs, url: page.url };
}

// ---------------------------------------------------------------- probe
async function cmdProbe() {
  const { ws, evalJs, url } = await connect();
  console.log(`[probe] page: ${url}`);

  const info = await evalJs(`(() => {
    const vis = el => el && el.offsetParent !== null && el.getClientRects().length > 0;
    const tas = [...document.querySelectorAll('textarea')].filter(vis);
    const ces = [...document.querySelectorAll('[contenteditable="true"]')].filter(vis);
    const btns = [...document.querySelectorAll('button')]
      .filter(vis)
      .map(b => ({
        label: (b.getAttribute('aria-label') || '').slice(0, 40),
        text: (b.textContent || '').trim().slice(0, 24),
        testid: b.getAttribute('data-testid') || '',
      }))
      .filter(b => b.label || b.text);
    return {
      url: location.href,
      textareas: tas.map(t => ({ ph: (t.placeholder||'').slice(0,50), cls: t.className.slice(0,70) })),
      contenteditables: ces.map(c => ({ cls: c.className.slice(0,70), testid: c.getAttribute('data-testid')||'' })),
      buttonCount: btns.length,
      buttons: btns.slice(0, 40),
      skillBtn: (() => {
        const b = [...document.querySelectorAll('button')].find(x => (x.getAttribute('aria-label')||'').includes('技能'));
        return b ? 'found' : 'not_found';
      })(),
      newTaskBtn: !!document.querySelector('[data-onboarding-target="new-task"]'),
      bodyLen: document.body.innerText.length,
    };
  })()`);
  console.log(JSON.stringify(info, null, 2));
  ws.close();
}

// ---------------------------------------------------------------- send
async function sendOne(conn, key) {
  const t = TASKS[key];
  if (!t) throw new Error(`未知任务 ${key}`);
  const { evalJs } = conn;

  console.log(`\n${'='.repeat(70)}\n[任务 ${key}] ${t.name}\n${'='.repeat(70)}`);

  // 1) 新会话（避免上一轮上下文干扰，也避免手选模型的门控）
  try {
    const r = await evalJs(`(() => {
      const btn = document.querySelector('[data-onboarding-target="new-task"]');
      if (!btn) return 'no_button';
      btn.click(); return 'clicked';
    })()`);
    console.log(`[${key}] 新建会话: ${r}`);
    await sleep(2500);
  } catch (e) {
    console.log(`[${key}] 新建会话失败（继续）: ${e.message}`);
  }

  // 2) 填 prompt —— 本客户端输入框是 contentEditable（不是 textarea，2026-12-07 实测）
  const filled = await evalJs(`(() => {
    const vis = el => el && el.offsetParent !== null && el.getClientRects().length > 0;
    // 优先 contentEditable（当前版本实际渲染的是这个），回退 textarea（旧版本）
    const ces = [...document.querySelectorAll('[contenteditable="true"]')].filter(vis);
    const tas = [...document.querySelectorAll('textarea')].filter(vis);
    const el = ces[ces.length - 1] || tas[tas.length - 1];
    if (!el) return 'no_input';
    el.focus();
    if (el.tagName === 'TEXTAREA') {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(el, ${JSON.stringify(t.prompt)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      // contentEditable：走 execCommand 让它触发 React 的 beforeinput/input
      document.execCommand('selectAll', false, null);
      document.execCommand('delete', false, null);
      document.execCommand('insertText', false, ${JSON.stringify(t.prompt)});
      if (!(el.innerText || '').trim()) { el.innerHTML = ''; el.textContent = ${JSON.stringify(t.prompt)}; }
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return 'filled:' + (el.innerText || el.value || '').length;
  })()`);
  console.log(`[${key}] 填充: ${filled}`);
  if (String(filled).startsWith('no_input')) {
    throw new Error('找不到可见输入框，请先跑 probe 看页面结构');
  }
  await sleep(800);

  // 3) 派发 Enter，并确认消息进入会话
  const snippet = t.prompt.slice(0, 14);
  let confirmed = false;
  for (let attempt = 1; attempt <= 3 && !confirmed; attempt++) {
    await evalJs(`(() => {
      const vis = el => el && el.offsetParent !== null && el.getClientRects().length > 0;
      const ces = [...document.querySelectorAll('[contenteditable="true"]')].filter(vis);
      const tas = [...document.querySelectorAll('textarea')].filter(vis);
      const el = ces[ces.length - 1] || tas[tas.length - 1];
      if (!el) return 'no_input';
      el.focus();
      const e = new KeyboardEvent('keydown', {
        key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true,
      });
      Object.defineProperty(e, 'isComposing', { get: () => false });
      el.dispatchEvent(e);
      return 'enter_dispatched';
    })()`);
    const ddl = Date.now() + 12_000;
    while (Date.now() < ddl) {
      await sleep(1500);
      const body = await evalJs('document.body.innerText.slice(0, 8000)');
      if (body && body.split(snippet).length >= 2) { confirmed = true; break; }
    }
    console.log(`[${key}] 第${attempt}次派发，确认=${confirmed}`);
  }
  if (!confirmed) throw new Error('消息未进入会话（可能未登录或被拦截）');

  // 4) 等模型跑完：轮询「停止按钮消失 + 文本长度稳定」
  console.log(`[${key}] 等待执行完成（上限 ${t.waitMs / 1000}s）…`);
  const deadline = Date.now() + t.waitMs;
  let lastLen = 0, stableCount = 0;
  while (Date.now() < deadline) {
    await sleep(6000);
    let st;
    try {
      st = await evalJs(`(() => {
        const vis = el => el && el.offsetParent !== null && el.getClientRects().length > 0;
        // 生成中通常有「停止」按钮或 spinner
        const stopping = [...document.querySelectorAll('button')].some(b => {
          const s = (b.getAttribute('aria-label')||'') + (b.textContent||'');
          return vis(b) && /停止|Stop|Cancel/i.test(s);
        });
        return { len: document.body.innerText.length, stopping };
      })()`);
    } catch { continue; }
    const grew = st.len !== lastLen;
    lastLen = st.len;
    stableCount = (!st.stopping && !grew) ? stableCount + 1 : 0;
    process.stdout.write(`\r[${key}] len=${st.len} stopping=${st.stopping} stable=${stableCount}   `);
    if (stableCount >= 3) { console.log(`\n[${key}] 判定完成`); break; }
  }
  const text = await evalJs('document.body.innerText.slice(-6000)');
  return { key, name: t.name, tail: text };
}

async function cmdSend(which) {
  const conn = await connect();
  const keys = which === 'all' ? ['1', '2', '3', '4'] : [String(which)];
  const out = [];
  for (const k of keys) {
    try {
      out.push(await sendOne(conn, k));
    } catch (e) {
      out.push({ key: k, name: TASKS[k].name, error: e.message });
      console.error(`[${k}] 失败: ${e.message}`);
    }
  }
  conn.ws.close();
  const dir = path.join(__dirname, 'office-e2e-out');
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `send-${Date.now()}.json`);
  fs.writeFileSync(f, JSON.stringify(out, null, 2), 'utf8');
  console.log(`\n[结果] 已写入 ${f}`);
  for (const r of out) {
    console.log(`  ${r.key}. ${r.name}: ${r.error ? 'FAIL ' + r.error : '已提交'}`);
  }
}

// ---------------------------------------------------------------- main
(async () => {
  const cmd = process.argv[2];
  if (cmd === 'probe') return cmdProbe();
  if (cmd === 'send') return cmdSend(process.argv[3] || '1');
  console.error('用法: node office-e2e.cjs probe | send <1|2|3|4|all>');
  process.exit(1);
})().catch((e) => { console.error('driver error:', e.message); process.exit(1); });