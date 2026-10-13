const { DatabaseSync } = require('node:sqlite');
const f = process.env.APPDATA + '/NextWorkDev/openclaw-8.1/state/agents/main/agent/openclaw-agent.sqlite';
const db = new DatabaseSync(f, { readOnly: true });
const rows = db.prepare("SELECT seq, event_json, created_at FROM transcript_events WHERE session_id LIKE ? ORDER BY seq ASC").all('1377d556%');
for (const r of rows) {
  const j = JSON.parse(r.event_json);
  const m = j.message || {};
  const c = m.content;
  const text = typeof c === 'string' ? c : (Array.isArray(c) ? c.map(x => x.type === 'text' ? x.text : (x.type === 'thinking' ? '[think]' : '[' + (x.type||'') + ']')).join('') : '');
  console.log('seq=' + r.seq, new Date(r.created_at).toISOString().slice(11,19), j.type, 'role=' + (m.role||''), '|', JSON.stringify(String(text).slice(0, 500)));
}
