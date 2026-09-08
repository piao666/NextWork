'use strict';
const Database = require('better-sqlite3');
const db = new Database('C:/Users/cy599/AppData/Roaming/LobsterAI/openclaw/state/state/openclaw.sqlite', { readonly: true });
const row = db.prepare(`SELECT state_key, updated_at_ms, value_json FROM config_machine_state WHERE state_key='plugins.installedIndex'`).get();
console.log('updated_at_ms:', new Date(row.updated_at_ms).toISOString());
const idx = JSON.parse(row.value_json);
console.log('top keys:', Object.keys(idx));
console.log('index keys:', Object.keys(idx.index));
const recs = idx.index.installRecords || idx.installRecords || null;
if (recs) {
  console.log('installRecords:');
  for (const k of Object.keys(recs)) {
    const s = JSON.stringify(recs[k]);
    if (/deepseek/i.test(s) || true) console.log('  [' + k + ']', s.slice(0, 160));
  }
} else {
  console.log('no installRecords field');
}
console.log('done');