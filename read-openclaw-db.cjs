'use strict';
const Database = require('better-sqlite3');
const dbPath = process.argv[2];
const db = new Database(dbPath, { readonly: true });
const tabs = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
console.log('DB:', dbPath);
console.log('tables:', tabs.join(', '));
for (const t of tabs) {
  if (/plugin|install|extension/i.test(t)) {
    try {
      const count = db.prepare(`SELECT COUNT(*) c FROM "${t}"`).get().c;
      console.log(`\n[${t}] rows=${count}`);
      const cols = db.prepare(`PRAGMA table_info("${t}")`).all().map(c => c.name);
      console.log('  cols:', cols.join(', '));
      const rows = db.prepare(`SELECT * FROM "${t}" LIMIT 50`).all();
      for (const r of rows) {
        const s = JSON.stringify(r);
        console.log('  ', s.slice(0, 500));
      }
    } catch (e) { console.log(`  ERR ${e.message}`); }
  }
}