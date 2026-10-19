const { DatabaseSync } = require('node:sqlite');
const f = process.env.APPDATA + '/NextWorkDev/openclaw-8.1/state/agents/main/agent/openclaw-agent.sqlite';
const db = new DatabaseSync(f, { readOnly: true });
console.log('--- 用过 qwen3.7-max 的 session ---');
const rows = db.prepare("SELECT session_id, event_json, created_at FROM transcript_events WHERE event_json LIKE ? ORDER BY created_at DESC LIMIT 8").all('%qwen3.7-max%');
for (const r of rows) {
  const j = JSON.parse(r.event_json);
  console.log(new Date(r.created_at).toISOString(), r.session_id.slice(0,8), j.type, JSON.stringify(j.modelId || j.data?.modelId || '').slice(0,40));
}
console.log('\n--- 所有出现过的 model 快照 ---');
const m = db.prepare("SELECT event_json FROM transcript_events WHERE event_json LIKE '%model-snapshot%'").all();
const cnt = {};
for (const r of m) { try { const j = JSON.parse(r.event_json); const id = j.data?.modelId; if (id) cnt[id] = (cnt[id]||0)+1; } catch {} }
console.log(cnt);
