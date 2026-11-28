'use strict';
/**
 * 会话恢复：vite 重启 / 页面崩溃后跑一次，把测量会话重新装回 UI。
 *
 * 用法：FREEZE_SID=<sessionId> node scripts/office-freeze-probe/recover-session.cjs
 *
 * 两个必须等/必须走对的点：
 *  - `auth.accountGeneration` 一变，根 reducer 就把 cowork 打回初始值。启动早期账号还在
 *    后台恢复，先等代数稳定再 loadSession，否则刚设的会话立刻被清掉；
 *  - 只 dispatch setCurrentSessionId 不够（进不了会话视图），要走 coworkService.loadSession
 *    经 IPC 取完整会话；setCurrentSession(摘要对象) 会在 normalizePersistedSkillKeys 里炸。
 */
const { connect, sleep } = require('./cdp.cjs');

const SID = process.env.FREEZE_SID;
const DEV_URL = process.env.FREEZE_DEV_URL || 'http://localhost:5180/?theme=dark';

(async () => {
  if (!SID) { console.error('set FREEZE_SID=<sessionId>'); process.exit(2); }
  const client = await connect();
  await client.send('Page.enable');
  const url = String(await client.evalJs('location.href'));
  if (!url.includes('localhost:')) {
    await client.send('Page.navigate', { url: DEV_URL });
  } else {
    await client.evalJs('location.reload()').catch(() => {});
  }
  await sleep(6000);

  let ready = false;
  for (let i = 0; i < 30; i++) {
    try {
      const v = await client.evalJs(`(async () => {
        if (!window.__store) { const m = await import('/src/renderer/store/index.ts'); window.__store = m.store; }
        return 1;
      })()`);
      if (v === 1) { ready = true; break; }
    } catch { /* 应用还没起来，继续等 */ }
    await sleep(2000);
  }
  if (!ready) throw new Error('store not ready in 60s');

  const generation = await client.evalJs(`(async () => {
    let last = -1, stable = 0;
    for (let i = 0; i < 40; i++) {
      const g = window.__store.getState().auth.accountGeneration;
      if (g === last) { stable++; if (stable >= 3) return g; } else { stable = 0; last = g; }
      await new Promise(r => setTimeout(r, 500));
    }
    return last;
  })()`);
  console.log('accountGeneration settled:', generation);

  const out = await client.evalJs(`(async () => {
    const { coworkService } = await import('/src/renderer/services/cowork.ts');
    const s = await coworkService.loadSession(${JSON.stringify(SID)});
    await new Promise(r => setTimeout(r, 800));
    const st = window.__store.getState();
    return JSON.stringify({ loaded: !!s, cur: st.cowork.currentSession && st.cowork.currentSession.id,
      msgs: st.cowork.currentSession && st.cowork.currentSession.messages && st.cowork.currentSession.messages.length });
  })()`);
  console.log(out);
  if (!JSON.parse(out).cur) throw new Error('session not applied (account reset race?)');
  client.close();
  process.exit(0);
})().catch(err => { console.error('ERR', err.message); process.exit(1); });
