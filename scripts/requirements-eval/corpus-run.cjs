'use strict';
const http = require('http'); const fs = require('fs');
const { execFileSync } = require('child_process');
const WebSocket = require('/Users/piaodahai/Desktop/item/nextwork/nextclaw-electron-web/node_modules/ws');
const DB = process.env.P1_DB || (process.env.HOME + '/Library/Application Support/NextWorkDev/nextclaw.sqlite');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const getJson = p => new Promise(res => { http.get({ host: '127.0.0.1', port: 9222, path: p, timeout: 4000 }, r => { let s=''; r.on('data',d=>s+=d); r.on('end',()=>{try{res(JSON.parse(s))}catch{res(null)}}); }).on('error', () => res(null)); });
const C = process.env.P1_CORPUS_DIR || '/tmp/p1-corpus/';
const DOCS = process.env.DOCS_FILE ? JSON.parse(fs.readFileSync(process.env.DOCS_FILE, 'utf8')) : {
  c1: { files: ['招标样例.docx'] },
  c2: { files: ['招标样例.pdf'] },
  c3: { files: ['混合扫描.pdf'], extra: '无法读取的页面必须如实说明。' },
  c4: { files: ['招标原文.docx','补遗一.docx'], extra: '补遗对原条款的修改须给出可定位依据；覆盖关系需用户在界面确认，不要声称已覆盖。' },
  c5: { files: ['长文档.docx'], extra: '包括表格内的要求；文中提到但拿不到的附件要如实登记。' },
  c6: { files: ['数字保真.docx'], extra: '引文必须逐字保留原文数字形态（前导零/末尾零）。' },
  c7: { files: ['合同样本.docx'] },
  c8: { files: ['投稿规范.docx'] },
  c9: { files: ['表格密集.docx'] },
  c10: { files: ['多义务段落.docx'], extra: '一段含多个义务须拆为多条。' },
};
(async () => {
  for (let i = 0; i < 40; i++) { const l = await getJson('/json'); if (l) break; await sleep(3000); }
  const list = await getJson('/json');
  if (!list) throw new Error('CDP not ready');
  const page = list.find(t => t.type === 'page' && !t.url.startsWith('devtools://'));
  const ws = new WebSocket(page.webSocketDebuggerUrl, { maxPayload: 64*1024*1024 });
  let id = 0; const pend = new Map();
  ws.on('message', raw => { const m = JSON.parse(raw); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
  const send = (method, params={}) => new Promise((res, rej) => { const mid = ++id; const t = setTimeout(()=>{pend.delete(mid);rej(new Error('timeout'))}, 60000); pend.set(mid, m => { clearTimeout(t); pend.delete(mid); m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result); }); ws.send(JSON.stringify({ id: mid, method, params })); });
  await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
  await send('Runtime.enable');
  const ev = async e => { const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description); return r.result?.value; };
  const sql = q => JSON.parse(execFileSync('/usr/bin/python3', ['-c', 'import sqlite3,json,sys\ncon=sqlite3.connect("file:' + DB + '?mode=ro",uri=True)\ncon.row_factory=sqlite3.Row\nprint(json.dumps([dict(r) for r in con.execute(sys.argv[1])],ensure_ascii=False))', q], { encoding: 'utf8', timeout: 30000 }) || '[]');
  const keys = process.argv.slice(2);
  const selected = Object.entries(DOCS).filter(([k]) => !keys.length || keys.includes(k));
  const active = {};
  for (const [key, d] of selected) {
    const prompt = `请提取 ${d.files.map(f=>C+f).join(' 和 ')} 的全部要求，逐条给出原文依据，并说明哪些是强制性的。${d.extra||''}`;
    const startedAt = Date.now();
    const started = JSON.parse(await ev('window.electron.cowork.startSession(' + JSON.stringify({ prompt, cwd: C, allowAutomaticSkillRouting: true }) + ').then(r => JSON.stringify({ sessionId: r?.sessionId || r?.session?.id || null }))'));
    console.log('[start]', key, started.sessionId);
    active[key] = { files: d.files, sessionId: started.sessionId, startedAt, waitMs: 480000, done: !started.sessionId };
    await sleep(1500);
  }
  const deadline = Date.now() + 16*60*1000;
  while (Date.now() < deadline) {
    const pendingKeys = Object.keys(active).filter(k => !active[k].done && active[k].sessionId);
    if (!pendingKeys.length) break;
    await sleep(10000);
    let rows = [];
    try { rows = sql("SELECT id,status FROM cowork_sessions WHERE id IN (" + pendingKeys.map(k => "'" + active[k].sessionId + "'").join(',') + ")"); } catch { continue; }
    const byId = Object.fromEntries(rows.map(r => [r.id, r.status]));
    for (const key of pendingKeys) {
      const a = active[key];
      const st = byId[a.sessionId] || 'unknown';
      const timedOut = Date.now() > a.startedAt + a.waitMs;
      if ((st !== 'running' && st !== 'unknown') || timedOut) {
        let msgs = [];
        try { msgs = sql("SELECT type,content FROM cowork_messages WHERE session_id='" + a.sessionId + "' ORDER BY sequence"); } catch {}
        const allText = msgs.map(m => String(m.content||'')).join('\n');
        const last = [...msgs].reverse().find(m => m.type === 'assistant' || m.type === 'text');
        a.done = true; a.finalStatus = timedOut && st === 'running' ? 'timeout' : st;
        a.toolUsed = /requirements_start_task/.test(allText);
        a.taskIds = [...new Set(allText.match(/req-[0-9a-f]{8}/g) || [])];
        a.finalTextHead = String(last?.content||'').slice(0, 1500);
        console.log('[done]', key, a.finalStatus, 'tool=' + a.toolUsed, 'tasks=' + a.taskIds.join(','));
      }
    }
    { const out = process.env.REPORT_OUT || (C + 'corpus-report.json'); let prev = {}; try { prev = JSON.parse(fs.readFileSync(out, 'utf8')); } catch {} fs.writeFileSync(out, JSON.stringify({ ...prev, ...active }, null, 2)); }
  }
  { const out = process.env.REPORT_OUT || (C + 'corpus-report.json'); let prev = {}; try { prev = JSON.parse(fs.readFileSync(out, 'utf8')); } catch {} fs.writeFileSync(out, JSON.stringify({ ...prev, ...active }, null, 2)); }
  ws.close(); console.log('ALL DONE'); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
