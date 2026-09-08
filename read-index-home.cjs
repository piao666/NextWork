'use strict';
const Database = require('better-sqlite3');
const db = new Database('C:/Users/cy599/.openclaw/state/openclaw.sqlite', { readonly: true });
const row = db.prepare(`SELECT state_key FROM config_machine_state`).all();
console.log('config_machine_state keys:', JSON.stringify(row.map(r => r.state_key)));
const idxRow = db.prepare(`SELECT value_json FROM config_machine_state WHERE state_key='plugins.installedIndex'`).get();
if (idxRow) {
  const idx = JSON.parse(idxRow.value_json);
  const plugins = idx.index ? (idx.index.plugins || {}) : {};
  console.log('plugins count:', Object.keys(plugins).length);
  for (const k of Object.keys(plugins)) {
    const s = JSON.stringify(plugins[k]);
    console.log('[' + k + ']', s.slice(0, 200));
  }
} else {
  console.log('no installedIndex row');
}
console.log('done');