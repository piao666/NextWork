// 开发调试专用：重置 newElectron1 dev 环境（%APPDATA%/NextWorkDev）的新手指引状态。
// 只删除 NextWorkDev/nextclaw.sqlite 的 kv 表中三行，绝不触碰 NextClaw（老项目 newElectron 的数据）。
// 用法（在项目根目录）：node scripts/dev-reset-onboarding.mjs
import Database from 'better-sqlite3';
import path from 'path';

const dbPath = path.join(process.env.APPDATA, 'NextWorkDev', 'nextclaw.sqlite');
const keys = [
  'privacy_agreed',               // 重置后下次启动 privacyAgreed=false → 新手指引可显示
  'auth_tokens',                  // 登出，避免 authUser 恢复后自动同意把指引顶掉
  'new_user_welcome_session_id',  // 让「开始体验」重新种一个全新的欢迎会话
];

const db = new Database(dbPath);
const placeholders = keys.map(() => '?').join(',');
const info = db
  .prepare(`DELETE FROM kv WHERE key IN (${placeholders})`)
  .run(...keys);
const remaining = db
  .prepare(`SELECT key FROM kv WHERE key IN (${placeholders})`)
  .all(...keys);
console.log(`[dev-reset-onboarding] 库: ${dbPath}`);
console.log(`[dev-reset-onboarding] 已删除 ${info.changes} 行，残留: ${remaining.map((r) => r.key).join(', ') || '无'}`);
db.close();
