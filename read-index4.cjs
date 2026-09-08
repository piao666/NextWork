'use strict';
const Database = require('better-sqlite3');
const db = new Database('C:/Users/cy599/AppData/Roaming/LobsterAI/openclaw/state/state/openclaw.sqlite', { readonly: true });
const row = db.prepare(`SELECT value_json FROM config_machine_state WHERE state_key='plugins.installedIndex'`).get();
const idx = JSON.parse(row.value_json);
const recs = idx.index.installRecords || {};
const keys = Object.keys(recs);
console.log('installRecords count:', keys.length);
for (const k of keys) {
  console.log('[' + k + ']', JSON.stringify(recs[k]).slice(0, 250));
}
const plugins = idx.index.plugins || {};
const pk = Object.keys(plugins);
console.log('plugins map count:', pk.length);
for (const k of pk) console.log('  P[' + k + '] enabled=' + plugins[k].enabled + ' origin=' + plugins[k].origin);
console.log('diagnostics:', JSON.stringify(idx.index.diagnostics || null));
console.log('done');