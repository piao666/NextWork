/**
 * 端到端：拿真实 8.1 形态的老 home（12 agent + jsonl + 1 条 cron 行）跑一次
 * 真实的 adoptLegacyOpenClawHome，断言跨库合并结果。跑完即删。
 */
import fs from 'fs';
import path from 'path';

import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';

import { adoptLegacyOpenClawHome } from './openclawLegacyHomeAdoption';

// Point LEGACY_ADOPTION_E2E_USER_DATA (and LEGACY_ADOPTION_E2E_RUNTIME_ROOT) at
// a prepared userData dir to run this against a real home. It is skipped
// otherwise so the suite stays portable: the fixture is built from a real
// 8.1-shaped legacy home and cannot be synthesised inline.
const USER_DATA = process.env.LEGACY_ADOPTION_E2E_USER_DATA ?? '';
const RUNTIME_ROOT = process.env.LEGACY_ADOPTION_E2E_RUNTIME_ROOT ?? '';
const LEGACY_HOME = path.join(USER_DATA, 'openclaw');
const NEW_HOME = path.join(USER_DATA, 'openclaw-8.1');
const DB_RELATIVE = path.join('state', 'state', 'openclaw.sqlite');

function openWritable(p: string): Database.Database {
  return new Database(p);
}

describe.skipIf(!USER_DATA)('端到端：真实老 home 全量接管', () => {
  it('把老 home 的 cron / agent / 会话资产搬进 8.1 新 home', async () => {
    expect(fs.existsSync(path.join(LEGACY_HOME, DB_RELATIVE))).toBe(true);
    expect(fs.existsSync(NEW_HOME)).toBe(false);

    // --- 迁移前：老库形态 ---
    const legacyDb = openWritable(path.join(LEGACY_HOME, DB_RELATIVE));
    const beforeCron = legacyDb.prepare('SELECT store_key, job_id, name FROM cron_jobs').all();
    const beforeAgents = legacyDb.prepare('SELECT COUNT(*) AS n FROM agent_databases').get() as { n: number };
    legacyDb.close();
    console.log('\n[迁移前] cron 行 =', JSON.stringify(beforeCron));
    console.log('[迁移前] agent_databases 行数 =', beforeAgents.n);

    // --- 跑真实迁移 ---
    const started = Date.now();
    const result = await adoptLegacyOpenClawHome({
      userDataPath: USER_DATA,
      newHomeDir: NEW_HOME,
      runtimeRoot: RUNTIME_ROOT,
      electronNodeRuntimePath: process.execPath,
      env: {},
    });
    console.log('[迁移结果]', JSON.stringify(result, null, 2));
    console.log('[迁移耗时]', Date.now() - started, 'ms');

    expect(result.status).toBe('adopted');
    expect(fs.existsSync(path.join(NEW_HOME, '.adopted-from-legacy-home.json'))).toBe(true);

    // --- 迁移后：新库形态 ---
    const newDb = openWritable(path.join(NEW_HOME, DB_RELATIVE));
    const afterCron = newDb.prepare('SELECT store_key, job_id, name, enabled FROM cron_jobs').all() as Array<{
      store_key: string;
      job_id: string;
      name: string;
      enabled: number;
    }>;
    const afterAgents = newDb.prepare('SELECT agent_id, path FROM agent_databases').all() as Array<{
      agent_id: string;
      path: string;
    }>;
    newDb.close();

    console.log('\n[迁移后] cron 行 =', JSON.stringify(afterCron, null, 2));
    console.log('[迁移后] agent_databases 行数 =', afterAgents.length);

    // ① 老任务必须在新库里，且 store_key 被改成新 home 的绝对路径
    const expectedStoreKey = path.resolve(path.join(NEW_HOME, 'state', 'cron', 'jobs.json'));
    const job = afterCron.find((row) => row.job_id === 'e2e-old-job');
    expect(job, '老任务必须出现在新库').toBeTruthy();
    expect(job?.name).toBe('每日早报');
    expect(job?.enabled).toBe(1);
    expect(job?.store_key, 'store_key 必须归一为新 home 路径，否则引擎列不出来').toBe(expectedStoreKey);

    // ② 12 个 agent 必须全部过来，且相对路径不被改写
    expect(afterAgents.length).toBe(12);
    for (const row of afterAgents) {
      expect(row.path.startsWith('agents\\')).toBe(true);
    }

    // ③ 会话资产必须被复制过去（后续交给既有 session doctor 导入）
    const legacySessions = path.join(LEGACY_HOME, 'state', 'agents', 'main');
    const newSessions = path.join(NEW_HOME, 'state', 'agents', 'main');
    if (fs.existsSync(legacySessions)) {
      expect(fs.existsSync(newSessions), 'agent 资产目录必须被复制').toBe(true);
    }
    const legacyJsonl = fs.existsSync(path.join(LEGACY_HOME, 'state', 'agents'))
      ? fs.readdirSync(path.join(LEGACY_HOME, 'state', 'agents'), { recursive: true }).filter((f) => String(f).endsWith('.jsonl'))
      : [];
    const newJsonl = fs.existsSync(path.join(NEW_HOME, 'state', 'agents'))
      ? fs.readdirSync(path.join(NEW_HOME, 'state', 'agents'), { recursive: true }).filter((f) => String(f).endsWith('.jsonl'))
      : [];
    console.log(`[资产] 老 home jsonl ${legacyJsonl.length} 个 → 新 home ${newJsonl.length} 个`);
    expect(newJsonl.length).toBe(legacyJsonl.length);

    // ④ 引擎的 config 必须由 app 重新下发，绝不能被老 config 覆盖
    expect(fs.existsSync(path.join(NEW_HOME, 'state', 'openclaw.json'))).toBe(false);
    // ⑤ 老 home 全程只读：存储目录必须零写入
    const legacyAfter = openWritable(path.join(LEGACY_HOME, DB_RELATIVE));
    const afterCronLegacy = legacyAfter.prepare('SELECT store_key FROM cron_jobs').all() as Array<{ store_key: string }>;
    legacyAfter.close();
    expect(afterCronLegacy[0].store_key).toBe(beforeCron[0].store_key);
  }, 300_000);
});