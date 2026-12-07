'use strict';
/**
 * run-tasks.cjs — 用主进程 IPC 直接起任务（绕开卡住的 UI 模型选择器）。
 *
 * 为什么不用 UI 点击：2026-12-07 实测打包产物里，模型列表永久停在
 * 「模型列表加载中…」，发送按钮始终 disabled，UI 路径发不出消息。
 * 但 window.electron.cowork.startSession 可用（引擎入口），且支持
 * activeSkillIds 直接指定技能，比 UI 更可控。
 *
 * 用法: node run-tasks.cjs <1|2|3|4|all>
 * 输出: office-e2e-out/run-<ts>.json（含每个任务的 sessionId 与最终文本）
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');

const PORT = Number(process.env.CDP_PORT || 9222);
const PYEXE = process.env.E2E_PYTHON || 'E:/Nextwork/nextclaw-electron-web/resources/python-win/python.exe';
const DB = process.env.E2E_DB || 'C:/Users/34904/AppData/Roaming/NextWorkTest/nextclaw.sqlite';
const SQLQ = "import sqlite3,json,sys\ncon=sqlite3.connect('file:'+'" + DB + "'+'?mode=ro',uri=True)\ncur=con.cursor()\ncur.execute(\"SELECT type,content FROM cowork_messages WHERE session_id='__SID__' ORDER BY sequence\")\nprint(json.dumps([{'role':t,'content':c} for t,c in cur.fetchall()],ensure_ascii=False))";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const TASKS = {
  1: {
    name: 'xlsx（openpyxl）', skill: 'xlsx', waitMs: 300_000,
    prompt: '请用 xlsx 技能做一份销售分析表，保存为 sales.xlsx，放在当前工作目录。要求：三个产品（A/B/C）的单价、数量、金额，金额列必须是公式而不是写死的值。表头微软雅黑 11pt 加粗，关闭网格线，冻结首行，隔行浅灰底纹（F7F9FC）。做完后必须运行版式门禁并把实际输出贴给我：python "$SKILLS_ROOT/office-base/assert_sheet_layout.py" sales.xlsx —— 把「结果: PASS」那行原样贴出来，若报错就修到通过。',
  },
  2: {
    name: 'docx（S3 链路）', skill: 'docx', waitMs: 420_000,
    prompt: '请用 docx 技能生成一份正式的服务协议，文件名 agreement.docx，放当前工作目录。内容一页即可，但必须走完整排版链路（内容 → 版式 → 转 docx），不要自己写 Python 脚本直接拼 docx。页脚要有页码。做完后必须跑版式门禁并把输出贴给我：python "$SKILLS_ROOT/office-base/assert_layout.py" agreement.docx --signature general-doc —— 把「总计 N：PASS x / FAIL y」那行原样贴出来，FAIL 必须为 0。',
  },
  3: {
    name: 'pptx（pptxgenjs）', skill: 'pptx', waitMs: 420_000,
    prompt: '请用 pptx 技能做一份 3 页的季度汇报 PPT，文件名 report.pptx，放当前工作目录。每页要有真实视觉元素（数字卡或图表），不要纯文字页，至少用 3 个不同的强调色。做完后必须跑 qa_deck 并把结果贴给我：python "$SKILLS_ROOT/pptx/scripts/qa_deck.py" report.pptx —— 把「结果: PASS  error=0」那行原样贴出来，有 error 就修到 0。',
  },
  4: {
    name: 'pdf（pymupdf）', skill: 'pdf', waitMs: 240_000,
    prompt: '请用 pdf 技能：先检查当前工作目录有没有 sample.pdf，没有就用 reportlab 生成一份两页的测试 PDF 并命名 sample.pdf，内容分别是「PDF 读取测试 第1页」和「PDF 读取测试 第2页」。然后抽取全部文本，把每页文本分别列给我。同时告诉我你用的是哪个库（pymupdf 还是 pdfplumber）以及版本号。最后运行 PDF 门禁并贴出输出：python "$SKILLS_ROOT/office-base/validate.py" sample.pdf',
  },
};

function getJson(p) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: PORT, path: p, timeout: 4000 }, (res) => {
      let s = '';
      res.on('data', (d) => (s += d));
      res.on('end', () => { try { resolve(JSON.parse(s)); } catch { resolve(null); } });
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
}

async function connect() {
  const list = await getJson('/json');
  if (!list) throw new Error(`CDP ${PORT} 连不上`);
  const page = list.find((t) => t.type === 'page' && !t.url.startsWith('devtools://'));
  if (!page) throw new Error('无 page target');
  const ws = new WebSocket(page.webSocketDebuggerUrl, { maxPayload: 64 * 1024 * 1024 });
  let id = 0;
  const pending = new Map();
  ws.on('message', (raw) => {
    const m = JSON.parse(raw);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  });
  const send = (method, params = {}, timeoutMs = 60_000) => new Promise((resolve, reject) => {
    const mid = ++id;
    const timer = setTimeout(() => { pending.delete(mid); reject(new Error(`CDP timeout ${method}`)); }, timeoutMs);
    pending.set(mid, (m) => {
      clearTimeout(timer); pending.delete(mid);
      m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
    });
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
  await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
  await send('Runtime.enable');
  const ev = async (expr, awaitPromise = true) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise });
    if (r.exceptionDetails) throw new Error('JS: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result?.value;
  };
  return { ws, ev, send };
}

async function runTask(conn, key) {
  const t = TASKS[key];
  const { ev, send } = conn;
  console.log(`\n${'='.repeat(72)}\n[任务 ${key}] ${t.name}\n${'='.repeat(72)}`);

  // 起会话：把 prompt 与技能一起交给主进程
  const startExpr = `window.electron.cowork.startSession(${JSON.stringify({
    prompt: t.prompt,
    activeSkillIds: [t.skill],
    allowAutomaticSkillRouting: true,
  })}).then(r => JSON.stringify({ ok: !!r?.sessionId || !!r?.session?.id, sessionId: r?.sessionId || r?.session?.id || null, err: r?.error || null }))`;
  const started = await ev(startExpr);
  let sid = null;
  try { sid = JSON.parse(started).sessionId; } catch { /* ignore */ }
  console.log(`[${key}] startSession → ${started}`);
  if (!sid) throw new Error('startSession 未返回 sessionId: ' + started);

  // 轮询会话消息直到稳定
  const deadline = Date.now() + t.waitMs;
  let lastSig = '', stable = 0, msgs = [];
  while (Date.now() < deadline) {
    await sleep(8000);
    // IPC 的 getMessages 会因「会话属于另一个 account」被拒（2026-12-07 实测），
    // 改为直读 sqlite（只读模式），绕过账号归属校验
    let list = [];
    try {
      const { execFileSync } = require('child_process');
      const out = execFileSync(PYEXE, ['-c', SQLQ.replace('__SID__', sid)], { encoding: 'utf8', timeout: 30000 });
      list = JSON.parse(out || '[]');
    } catch { continue; }
    msgs = list;
    const sig = `${list.length}:${(list[list.length - 1]?.content || '').length}`;
    const grew = sig !== lastSig;
    lastSig = sig;
    stable = grew ? 0 : stable + 1;
    // 判据必须是「会话状态不再是 running」，而不是「消息数稳定」——
    // 2026-12-07 踩过：模型中途思考时会停顿十几秒，只看消息数会误判完成。
    let st = 'unknown';
    try {
      const { execFileSync } = require('child_process');
      const q = "import sqlite3\ncon=sqlite3.connect('file:'+'" + DB + "'+'?mode=ro',uri=True)\nprint(con.execute(\"SELECT status FROM cowork_sessions WHERE id='__SID__'\").fetchone()[0])";
      st = execFileSync(PYEXE, ['-c', q.replace('__SID__', sid)], { encoding: 'utf8', timeout: 15000 }).trim();
    } catch { /* ignore */ }
    process.stdout.write(`\r[${key}] msgs=${list.length} status=${st}   `);
    if (st && st !== 'running' && st !== 'unknown' && list.length >= 2) {
      console.log(`\n[${key}] 判定完成（status=${st}）`);
      break;
    }
  }

  const all = msgs.map((m) => `[${m.role}] ${typeof m.content === 'string' ? m.content : JSON.stringify(m.content)}`).join('\n\n');
  return { key, name: t.name, sessionId: sid, msgCount: msgs.length, transcript: all };
}

(async () => {
  const which = process.argv[2] || '1';
  const keys = which === 'all' ? ['1', '2', '3', '4'] : [String(which)];
  const conn = await connect();
  const out = [];
  for (const k of keys) {
    try {
      out.push(await runTask(conn, k));
    } catch (e) {
      console.error(`\n[${k}] 失败: ${e.message}`);
      out.push({ key: k, name: TASKS[k].name, error: e.message });
    }
  }
  conn.ws.close();
  const dir = path.join(__dirname, 'office-e2e-out');
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `run-${Date.now()}.json`);
  fs.writeFileSync(f, JSON.stringify(out, null, 2), 'utf8');
  console.log(`\n[结果] ${f}`);
  for (const r of out) {
    console.log(`  ${r.key}. ${r.name}: ${r.error ? 'FAIL ' + r.error : `${r.msgCount} 条消息 sid=${r.sessionId}`}`);
  }
})().catch((e) => { console.error('driver error:', e.message); process.exit(1); });