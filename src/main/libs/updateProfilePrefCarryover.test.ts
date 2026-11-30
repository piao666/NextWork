import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  applyUpdateProfilePrefCarryover,
  type PrefCarryoverDeps,
  PROFILE_HANDOFF_MARKER_FILE,
  writeProfileHandoffMarker,
} from './updateProfilePrefCarryover';

const DB_FILENAME = 'nextclaw.sqlite';
const SIBLING_APP_NAMES = ['NextWorkDev', 'NextWorkDevProd', 'NextWorkTest', 'NextWork'];

let root: string;
let targetConfig: Record<string, unknown> | undefined;
let writeCalls: Array<Record<string, unknown>>;

const makeProfileDir = (appName: string): string => {
  const dir = path.join(root, appName);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

const seedSiblingDb = (appName: string, config: Record<string, unknown>): void => {
  const dir = makeProfileDir(appName);
  const db = new Database(path.join(dir, DB_FILENAME));
  db.exec(`
    CREATE TABLE IF NOT EXISTS kv (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);
  db
    .prepare('INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?)')
    .run('app_config', JSON.stringify(config), Date.now());
  db.close();
};

const buildDeps = (userDataPath: string): PrefCarryoverDeps => ({
  currentProfile: 'test',
  userDataPath,
  appDataRoot: root,
  siblingAppNames: SIBLING_APP_NAMES,
  dbFilename: DB_FILENAME,
  readAppConfig: () => targetConfig,
  writeAppConfig: next => {
    writeCalls.push(next);
    targetConfig = next;
  },
});

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pref-carry-'));
  targetConfig = undefined;
  writeCalls = [];
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('writeProfileHandoffMarker', () => {
  test('writes a versioned marker recording the source profile', () => {
    const dir = makeProfileDir('NextWorkDev');
    writeProfileHandoffMarker(dir, 'dev');

    const raw = JSON.parse(
      fs.readFileSync(path.join(dir, PROFILE_HANDOFF_MARKER_FILE), 'utf-8'),
    ) as { version: number; sourceProfile: string; writtenAt: string };
    expect(raw.version).toBe(1);
    expect(raw.sourceProfile).toBe('dev');
    expect(typeof raw.writtenAt).toBe('string');
  });

  test('does not throw when the directory is unwritable', () => {
    expect(() => writeProfileHandoffMarker(path.join(root, 'no', 'such', 'deep', 'path'), 'dev'))
      .not.toThrow();
  });
});

describe('applyUpdateProfilePrefCarryover', () => {
  test('does not restore stale preferences from the same profile before rebranding', () => {
    seedSiblingDb('NextWorkTest', { theme: 'dark' });
    writeProfileHandoffMarker(path.join(root, 'NextWorkTest'), 'test');
    targetConfig = { theme: 'light' };
    const result = applyUpdateProfilePrefCarryover(buildDeps(makeProfileDir('KoniKoniTest')));
    expect(result).toBeNull();
    expect(writeCalls).toEqual([]);
    expect(targetConfig).toEqual({ theme: 'light' });
  });

  test('carries appearance from a legacy profile into the renamed target profile', () => {
    seedSiblingDb('NextWorkDev', { theme: 'dark' });
    writeProfileHandoffMarker(path.join(root, 'NextWorkDev'), 'dev');
    targetConfig = { theme: 'system', keep: true };
    const result = applyUpdateProfilePrefCarryover(buildDeps(makeProfileDir('KoniKoniTest')));
    expect(result?.sourceProfile).toBe('dev');
    expect(targetConfig).toEqual({ theme: 'dark', keep: true });
  });

  test('1120 现场：dev 深色跨 profile 更新后由 test 档接收', () => {
    // 旧 profile（NextWorkDev）里用户选的深色：
    seedSiblingDb('NextWorkDev', {
      theme: 'dark',
      themeId: 'classic-dark',
      language: 'zh',
      model: { defaultModel: 'x' },
    });
    writeProfileHandoffMarker(path.join(root, 'NextWorkDev'), 'dev');
    // 新 profile（NextWorkTest）已有旧配置：
    makeProfileDir('NextWorkTest');
    targetConfig = { theme: 'system', themeId: 'classic-light', language: 'zh', keep: 1 };

    const result = applyUpdateProfilePrefCarryover(buildDeps(path.join(root, 'NextWorkTest')));

    expect(result?.sourceProfile).toBe('dev');
    expect(result?.carriedKeys).toEqual(['theme', 'themeId']);
    // 只携带外观键：keep 字段与既有结构保留，model 不跟过去。
    expect(targetConfig).toEqual({
      theme: 'dark',
      themeId: 'classic-dark',
      language: 'zh',
      keep: 1,
    });
  });

  test('出厂默认值不携带：防止旧 profile 的默认 system 反洗新 profile 的自定义深色', () => {
    seedSiblingDb('NextWorkDev', { theme: 'system', themeId: 'classic-light', language: 'zh' });
    writeProfileHandoffMarker(path.join(root, 'NextWorkDev'), 'dev');
    makeProfileDir('NextWorkTest');
    targetConfig = { theme: 'dark' };

    const result = applyUpdateProfilePrefCarryover(buildDeps(path.join(root, 'NextWorkTest')));

    expect(result?.carriedKeys).toEqual([]);
    expect(writeCalls).toEqual([]);
    expect(targetConfig).toEqual({ theme: 'dark' });
  });

  test('语言与字号（≠默认）随更新携带，含迁移版本键', () => {
    seedSiblingDb('NextWorkDev', {
      theme: 'light',
      language: 'en',
      uiFontSize: 13,
      uiFontSizeMigrationVersion: 1,
    });
    writeProfileHandoffMarker(path.join(root, 'NextWorkDev'), 'dev');
    makeProfileDir('NextWorkTest');
    targetConfig = { language: 'zh' };

    const result = applyUpdateProfilePrefCarryover(buildDeps(path.join(root, 'NextWorkTest')));

    // 源配置里没有 themeId：theme 单独携带，themeId 不凭空造。
    expect(result?.carriedKeys).toEqual(['theme', 'language', 'uiFontSize', 'uiFontSizeMigrationVersion']);
    expect(targetConfig).toEqual({
      theme: 'light',
      language: 'en',
      uiFontSize: 13,
      uiFontSizeMigrationVersion: 1,
    });
  });

  test('幂等：marker 消费后第二次调用直接返回 null', () => {
    seedSiblingDb('NextWorkDev', { theme: 'dark', themeId: 'classic-dark' });
    writeProfileHandoffMarker(path.join(root, 'NextWorkDev'), 'dev');
    const targetDir = makeProfileDir('NextWorkTest');

    const first = applyUpdateProfilePrefCarryover(buildDeps(targetDir));
    const second = applyUpdateProfilePrefCarryover(buildDeps(targetDir));

    expect(first?.carriedKeys).toEqual(['theme', 'themeId']);
    expect(second).toBeNull();
  });

  test('同 profile 更新：自己目录里的 marker 被清掉，不扫自己', () => {
    const devDir = makeProfileDir('NextWorkDev');
    writeProfileHandoffMarker(devDir, 'dev');

    const result = applyUpdateProfilePrefCarryover({ ...buildDeps(devDir), currentProfile: 'dev' });

    expect(result).toBeNull();
    expect(fs.existsSync(path.join(devDir, PROFILE_HANDOFF_MARKER_FILE))).toBe(false);
  });

  test('兄弟库缺失/无 app_config：marker 照常消费（确实没有可带的东西）', () => {
    const devDir = makeProfileDir('NextWorkDev');
    writeProfileHandoffMarker(devDir, 'dev');
    makeProfileDir('NextWorkTest');

    const result = applyUpdateProfilePrefCarryover(buildDeps(path.join(root, 'NextWorkTest')));

    expect(result?.carriedKeys).toEqual([]);
    const marker = JSON.parse(
      fs.readFileSync(path.join(devDir, PROFILE_HANDOFF_MARKER_FILE), 'utf-8'),
    ) as { consumedBy?: string };
    expect(marker.consumedBy).toBe('test');
  });

  test('未知 marker 版本被忽略且不消费', () => {
    const devDir = makeProfileDir('NextWorkDev');
    fs.writeFileSync(
      path.join(devDir, PROFILE_HANDOFF_MARKER_FILE),
      JSON.stringify({ version: 99, sourceProfile: 'dev', writtenAt: '2026-11-20T00:00:00.000Z' }),
      'utf-8',
    );
    makeProfileDir('NextWorkTest');

    const result = applyUpdateProfilePrefCarryover(buildDeps(path.join(root, 'NextWorkTest')));

    expect(result).toBeNull();
    const marker = JSON.parse(
      fs.readFileSync(path.join(devDir, PROFILE_HANDOFF_MARKER_FILE), 'utf-8'),
    ) as { consumedBy?: string };
    expect(marker.consumedBy).toBeUndefined();
  });

  test('多个未消费 marker 时取写入时间最新的', () => {
    seedSiblingDb('NextWorkDev', { theme: 'dark', themeId: 'classic-dark' });
    seedSiblingDb('NextWorkDevProd', { theme: 'light' });
    const devDir = path.join(root, 'NextWorkDev');
    const devProdDir = path.join(root, 'NextWorkDevProd');
    fs.writeFileSync(
      path.join(devProdDir, PROFILE_HANDOFF_MARKER_FILE),
      JSON.stringify({ version: 1, sourceProfile: 'dev-prod', writtenAt: '2026-11-19T00:00:00.000Z' }),
      'utf-8',
    );
    writeProfileHandoffMarker(devDir, 'dev');
    makeProfileDir('NextWorkTest');

    const result = applyUpdateProfilePrefCarryover(buildDeps(path.join(root, 'NextWorkTest')));

    expect(result?.sourceProfile).toBe('dev');
    expect(targetConfig?.theme).toBe('dark');
  });

  test('无 marker：不动任何东西', () => {
    seedSiblingDb('NextWorkDev', { theme: 'dark', themeId: 'classic-dark' });
    makeProfileDir('NextWorkTest');
    targetConfig = { theme: 'system' };

    const result = applyUpdateProfilePrefCarryover(buildDeps(path.join(root, 'NextWorkTest')));

    expect(result).toBeNull();
    expect(writeCalls).toEqual([]);
    expect(targetConfig).toEqual({ theme: 'system' });
  });
});
