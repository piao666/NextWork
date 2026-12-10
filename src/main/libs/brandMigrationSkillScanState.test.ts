import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  repairMigratedSkillScanStateKeys,
  skillHistoryScanStateKey,
} from './brandMigrationSkillScanState';
import { OPENCLAW_ENGINE_HOME_DIRNAME } from '../../shared/openclawEngineHome';

/**
 * 【2026-12-09】品牌改名迁移后，进化工坊「已审阅」从 22 变成 0。
 * 扫描进度的键是按「员工编号 + 工作目录 + 会话记录文件位置」算的哈希，迁移改了数据目录名，
 * 键随之改变，引擎按新键取不到旧记录，新建了一条空的。
 */

const STYLE = process.platform === 'win32' ? 'win32' : 'posix';
const paths = STYLE === 'win32' ? path.win32 : path.posix;

let dir = '';
let dbPath = '';

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-scan-repair-'));
  dbPath = path.join(dir, 'openclaw.sqlite');
  const db = new Database(dbPath);
  db.exec(`CREATE TABLE plugin_state_entries (
    plugin_id TEXT NOT NULL,
    namespace TEXT NOT NULL,
    entry_key TEXT NOT NULL,
    value_json TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER,
    PRIMARY KEY (plugin_id, namespace, entry_key)
  )`);
  db.close();
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** 用完即关：连接不关会让 Windows 上清理临时目录报 EPERM。 */
function withDatabase<T>(fn: (db: Database.Database) => T): T {
  const db = new Database(dbPath);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

function keyFor(profileDir: string, agentId = 'main'): string {
  const stateDir = paths.join(profileDir, OPENCLAW_ENGINE_HOME_DIRNAME, 'state');
  return skillHistoryScanStateKey(
    agentId,
    paths.join(stateDir, `workspace-${agentId}`),
    paths.join(stateDir, 'agents', agentId, 'sessions', 'sessions.json'),
  );
}

function seed(key: string, reviewedSessions: number, extra: Record<string, unknown> = {}): void {
  withDatabase((db) => {
    db.prepare(
      `INSERT INTO plugin_state_entries (plugin_id, namespace, entry_key, value_json, created_at)
       VALUES ('core:skill-workshop', 'history-scan', ?, ?, 0)`,
    ).run(
      key,
      JSON.stringify({
        schema: 'openclaw.skill-workshop.history-scan.v1',
        hasScanned: reviewedSessions > 0,
        reviewedSessions,
        ideasFound: 0,
        hasMore: false,
        lastScanReviewed: 0,
        lastScanIdeas: 0,
        ...extra,
      }),
    );
  });
}

function readAll(): Array<{ entry_key: string; value_json: string }> {
  return withDatabase((db) =>
    db
      .prepare("SELECT entry_key, value_json FROM plugin_state_entries WHERE namespace = 'history-scan' ORDER BY entry_key")
      .all() as Array<{ entry_key: string; value_json: string }>,
  );
}

type Row = { entry_key: string; value_json: string };
const reviewedOf = (row: Row) => (JSON.parse(row.value_json) as { reviewedSessions: number }).reviewedSessions;

describe('skillHistoryScanStateKey（与引擎同一个公式）', () => {
  it('【真实数据】按 Mac 测试机的旧目录名算出旧键，按新目录名算出新键', () => {
    // Mac 测试机（1.2.4）上引擎实际写下的两个键：旧目录 NextWorkTest（已审阅 22）、新目录 KoniKoniTest（已审阅 0）。
    const macHome = '/Users/fengyan/Library/Application Support';
    const scope = (profile: string) => {
      const stateDir = path.posix.join(macHome, profile, OPENCLAW_ENGINE_HOME_DIRNAME, 'state');
      return {
        workspaceDir: path.posix.join(stateDir, 'workspace-main'),
        storePath: path.posix.join(stateDir, 'agents', 'main', 'sessions', 'sessions.json'),
      };
    };
    const oldScope = scope('NextWorkTest');
    const newScope = scope('KoniKoniTest');

    expect(skillHistoryScanStateKey('main', oldScope.workspaceDir, oldScope.storePath, 'posix')).toBe(
      'main:84a0fee68e1b6a69dfc2e89faafea26dc83c5a11c40972853ea8146d4c587077',
    );
    expect(skillHistoryScanStateKey('main', newScope.workspaceDir, newScope.storePath, 'posix')).toBe(
      'main:ca3699e57ef5562c982ff58fa7674505487cc5b9c4cdc301432f2f24b28c7746',
    );
  });

  it('路径风格不同时算出的键不同（所以必须与引擎在同一台机器上按同一风格算）', () => {
    const dirPosix = '/Users/x/Library/Application Support/App/openclaw-8.1/state/workspace-main';
    const storePosix = '/Users/x/Library/Application Support/App/openclaw-8.1/state/agents/main/sessions/sessions.json';
    expect(skillHistoryScanStateKey('main', dirPosix, storePosix, 'posix')).not.toBe(
      skillHistoryScanStateKey('main', dirPosix, storePosix, 'win32'),
    );
  });
});

describe('repairMigratedSkillScanState', () => {
  // 临时目录是每条测试开始时才创建的，所以对应关系也要在测试内部生成：
  // 在 describe 里写死会拿到上一条测试（或第一条之前）的目录名，旧键就对不上。
  const mappingOf = () => ({ source: paths.join(dir, 'NextWorkTest'), target: paths.join(dir, 'KoniKoniTest') });

  it('【本案】新键上还没有记录 ⇒ 旧记录的键改成新键，进度原样保留', () => {
    const mapping = mappingOf();
    seed(keyFor(mapping.source), 22, { ideasFound: 5, newestReviewedAt: '2026-11-20T02:04:58.769Z' });

    const result = withDatabase((db) => repairMigratedSkillScanStateKeys({ database: db, mappings: [mapping] }));

    expect(result).toMatchObject({ stale: 1, renamed: 1, merged: 0, staleDiscarded: 0 });
    const rows = readAll();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.entry_key).toBe(keyFor(mapping.target));
    expect(reviewedOf(rows[0]!)).toBe(22);
    expect((JSON.parse(rows[0]!.value_json) as { ideasFound: number }).ideasFound).toBe(5);
  });

  it('【本案·Mac 实际状态】新键上已有一条空的 ⇒ 删掉空的，保留迁移前的进度', () => {
    const mapping = mappingOf();
    seed(keyFor(mapping.source), 22);
    seed(keyFor(mapping.target), 0);

    const result = withDatabase((db) => repairMigratedSkillScanStateKeys({ database: db, mappings: [mapping] }));

    expect(result).toMatchObject({ stale: 1, renamed: 0, merged: 1, staleDiscarded: 0 });
    const rows = readAll();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.entry_key).toBe(keyFor(mapping.target));
    expect(reviewedOf(rows[0]!)).toBe(22);
  });

  it('迁移后已经扫出更多进度 ⇒ 保留进度大的那条，不拿旧进度覆盖', () => {
    const mapping = mappingOf();
    seed(keyFor(mapping.source), 3);
    seed(keyFor(mapping.target), 40);

    const result = withDatabase((db) => repairMigratedSkillScanStateKeys({ database: db, mappings: [mapping] }));

    expect(result).toMatchObject({ stale: 1, renamed: 0, merged: 1, staleDiscarded: 1 });
    const rows = readAll();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.entry_key).toBe(keyFor(mapping.target));
    expect(reviewedOf(rows[0]!)).toBe(40);
  });

  it('两条进度相同 ⇒ 保留迁移前的那条（带着更早的扫描记录）', () => {
    const mapping = mappingOf();
    seed(keyFor(mapping.source), 5, { oldestReviewedAt: '2026-10-08T03:59:58.772Z' });
    seed(keyFor(mapping.target), 5);

    withDatabase((db) => repairMigratedSkillScanStateKeys({ database: db, mappings: [mapping] }));

    const rows = readAll();
    expect(rows).toHaveLength(1);
    expect((JSON.parse(rows[0]!.value_json) as { oldestReviewedAt?: string }).oldestReviewedAt).toBe(
      '2026-10-08T03:59:58.772Z',
    );
  });

  it('重复执行不会出错，也不会再改任何东西（幂等）', () => {
    const mapping = mappingOf();
    seed(keyFor(mapping.source), 22);
    withDatabase((db) => repairMigratedSkillScanStateKeys({ database: db, mappings: [mapping] }));
    const afterFirst = readAll();

    const second = withDatabase((db) => repairMigratedSkillScanStateKeys({ database: db, mappings: [mapping] }));

    expect(second?.stale).toBe(0);
    expect(readAll()).toEqual(afterFirst);
  });

  it('【反例】没有旧键的记录 ⇒ 不动任何数据，返回 stale 0', () => {
    const mapping = mappingOf();
    const unrelated = skillHistoryScanStateKey('main', paths.join(dir, 'elsewhere'), paths.join(dir, 'other.json'));
    seed(unrelated, 7);
    seed(keyFor(mapping.target), 0);

    const result = withDatabase((db) => repairMigratedSkillScanStateKeys({ database: db, mappings: [mapping] }));

    expect(result?.stale).toBe(0);
    const rows = readAll();
    expect(rows).toHaveLength(2);
    expect(reviewedOf(rows.find((row) => row.entry_key === unrelated)!)).toBe(7);
  });

  it('【反例】同一个员工名下别的分身的记录不受影响（只处理默认员工 main 的旧键）', () => {
    const mapping = mappingOf();
    const twinKey = keyFor(mapping.source, 'twin-abcd');
    seed(twinKey, 9);
    seed(keyFor(mapping.source), 22);

    withDatabase((db) => repairMigratedSkillScanStateKeys({ database: db, mappings: [mapping] }));

    const rows = readAll();
    expect(rows).toHaveLength(2);
    expect(reviewedOf(rows.find((row) => row.entry_key === twinKey)!)).toBe(9);
  });

  it('没有迁移对应关系 ⇒ 不处理，返回 null', () => {
    const mapping = mappingOf();
    seed(keyFor(mapping.source), 22);

    expect(withDatabase((db) => repairMigratedSkillScanStateKeys({ database: db, mappings: [] }))).toBeNull();
    expect(readAll()).toHaveLength(1);
  });

  it('库里没有这张表（老版本引擎）⇒ 不报错，返回 null', () => {
    const mapping = mappingOf();
    const emptyPath = path.join(dir, 'empty.sqlite');
    new Database(emptyPath).close();

    const result = (() => {
      const empty = new Database(emptyPath);
      try {
        return repairMigratedSkillScanStateKeys({ database: empty, mappings: [mapping] });
      } finally {
        empty.close();
      }
    })();

    expect(result).toBeNull();
  });
});
