/**
 * 端到端（主场景）：老 home 有数据 + 新 home 已存在（用户跑过 0.3.4 再升级）。
 * 这是合并分支，与播种分支的语义不同：新库的既有数据必须永远胜出。跑完即删。
 */
import fs from 'fs';
import path from 'path';

import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';

import { adoptLegacyOpenClawHome } from './openclawLegacyHomeAdoption';

// Point LEGACY_ADOPTION_E2E_USER_DATA (and LEGACY_ADOPTION_E2E_RUNTIME_ROOT) at
// a prepared userData dir to run this against a real home. Skipped otherwise so
// the suite stays portable.
const USER_DATA = process.env.LEGACY_ADOPTION_E2E_USER_DATA ?? '';
const RUNTIME_ROOT = process.env.LEGACY_ADOPTION_E2E_RUNTIME_ROOT ?? '';
const LEGACY_HOME = path.join(USER_DATA, 'openclaw');
const NEW_HOME = path.join(USER_DATA, 'openclaw-8.1');
const DB_RELATIVE = path.join('state', 'state', 'openclaw.sqlite');

function openDb(home: string): Database.Database {
  return new Database(path.join(home, DB_RELATIVE));
}

describe.skipIf(!USER_DATA)('端到端：合并进已存在的 8.1 新 home', () => {
  it('接管老数据，同时让新 home 的既有数据全胜', async () => {
    expect(fs.existsSync(path.join(NEW_HOME, DB_RELATIVE))).toBe(true);

    // --- 迁移前 ---
    const pre = openDb(NEW_HOME);
    const preJobs = pre.prepare('SELECT job_id, name FROM cron_jobs ORDER BY job_id').all();
    pre.close();
    console.log('\n[迁移前] 新库 cron =', JSON.stringify(preJobs));
    expect(preJobs.length).toBe(1);
    expect((preJobs[0] as { name: string }).name).toBe('用户自建的任务');

    // Snapshot the legacy home so "never written to" is judged by equality
    // rather than by what the paths happen to look like.
    const legacyBefore = openDb(LEGACY_HOME);
    const legacyKeysBefore = legacyBefore.prepare('SELECT store_key, job_id FROM cron_jobs ORDER BY job_id').all();
    const legacyCountBefore = legacyBefore.prepare('SELECT COUNT(*) AS n FROM cron_jobs').get() as { n: number };
    legacyBefore.close();

    // --- 跑真实迁移 ---
    const result = await adoptLegacyOpenClawHome({
      userDataPath: USER_DATA,
      newHomeDir: NEW_HOME,
      runtimeRoot: RUNTIME_ROOT,
      electronNodeRuntimePath: process.execPath,
      env: {},
    });
    console.log('[迁移结果]', JSON.stringify(result));

    expect(result.status).toBe('adopted');

    // --- 迁移后 ---
    const db = openDb(NEW_HOME);
    const jobs = db.prepare('SELECT store_key, job_id, name FROM cron_jobs ORDER BY job_id').all() as Array<{
      store_key: string;
      job_id: string;
      name: string;
    }>;
    const pairings = db
      .prepare('SELECT channel_key, account_id, entry FROM channel_pairing_allow_entries ORDER BY account_id')
      .all();
    const queue = db.prepare('SELECT COUNT(*) AS n FROM delivery_queue_entries').get() as { n: number };
    const boots = db.prepare('SELECT COUNT(*) AS n FROM gateway_boot_lifecycle').get() as { n: number };
    const machine = db.prepare('SELECT COUNT(*) AS n FROM config_machine_state').get() as { n: number };
    const agents = db.prepare('SELECT COUNT(*) AS n FROM agent_databases').get() as { n: number };
    const meta = db.prepare("SELECT schema_version FROM schema_meta WHERE meta_key = 'primary'").get();
    db.close();

    console.log('[迁移后] cron =', JSON.stringify(jobs, null, 2));
    console.log('[迁移后] IM 配对 =', JSON.stringify(pairings));
    console.log('[迁移后] agent_databases =', agents.n);
    console.log('[迁移后] schema_meta =', JSON.stringify(meta));

    // ① 老任务进来了（这是用户报的 bug）
    expect(jobs.map((row) => row.job_id).sort()).toEqual(['e2e-old-job', 'job-new']);
    expect(jobs.find((row) => row.job_id === 'e2e-old-job')?.name).toBe('每日早报');

    // ② 用户自建的同 id 任务必须胜出，绝不能被老版本覆盖
    expect(jobs.find((row) => row.job_id === 'job-new')?.name).toBe('用户自建的任务');

    // ③ 每一条 cron 行都必须指向新 home，否则引擎列不出来
    const expectedStoreKey = path.resolve(path.join(NEW_HOME, 'state', 'cron', 'jobs.json'));
    for (const row of jobs) {
      expect(row.store_key).toBe(expectedStoreKey);
    }

    // ④ IM 配对白名单：新库的 + 老库的都必须在
    expect(pairings.map((row: { account_id: string }) => row.account_id).sort()).toEqual(['acct-1', 'acct-new']);

    // ⑤ 出站队列绝不能搬（否则新版本会替用户重发老消息）
    expect(queue.n).toBe(0);
    // ⑥ 陈旧运行态绝不能搬
    expect(boots.n).toBe(0);
    expect(machine.n).toBe(0);

    // ⑦ agent 注册表：两边同 id，新库的保留，总数不翻倍
    expect(agents.n).toBe(12);
    // ⑧ 新库自己的 schema 检查点不能被老库覆盖
    expect((meta as { schema_version: number }).schema_version).toBe(15);

    // ⑨ 老 home 全程只读：内容与行数都必须与迁移前完全一致
    const legacyDb = openDb(LEGACY_HOME);
    const legacyKeysAfter = legacyDb.prepare('SELECT store_key, job_id FROM cron_jobs ORDER BY job_id').all();
    const legacyCountAfter = legacyDb.prepare('SELECT COUNT(*) AS n FROM cron_jobs').get() as { n: number };
    legacyDb.close();
    expect(legacyKeysAfter).toEqual(legacyKeysBefore);
    expect(legacyCountAfter.n).toBe(legacyCountBefore.n);
  }, 300_000);
});