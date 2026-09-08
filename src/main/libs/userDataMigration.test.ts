import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { migrateLegacyUserDataToCurrentApp } from './userDataMigration';

const DB_FILENAME = 'nextclaw.sqlite';

describe('migrateLegacyUserDataToCurrentApp', () => {
  let appDataRoot: string;
  let targetPath: string;

  beforeEach(() => {
    appDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nextwork-user-data-migration-'));
    targetPath = path.join(appDataRoot, 'NextWork');
  });

  afterEach(() => {
    fs.rmSync(appDataRoot, { recursive: true, force: true });
  });

  test('migrates production data from NextClaw to NextWork and skips transient cache folders', async () => {
    const sourcePath = path.join(appDataRoot, 'NextClaw');
    fs.mkdirSync(path.join(sourcePath, 'openclaw', 'state'), { recursive: true });
    fs.mkdirSync(path.join(sourcePath, 'Cache'), { recursive: true });
    fs.writeFileSync(path.join(sourcePath, DB_FILENAME), 'db');
    fs.writeFileSync(path.join(sourcePath, 'openclaw', 'state', 'openclaw.json'), '{}');
    fs.writeFileSync(path.join(sourcePath, 'Cache', 'ignored'), 'cache');

    const result = await migrateLegacyUserDataToCurrentApp({
      appName: 'NextWork',
      appDataRoot,
      targetPath,
      dbFilename: DB_FILENAME,
    });

    expect(result.status).toBe('migrated');
    expect(fs.readFileSync(path.join(targetPath, DB_FILENAME), 'utf8')).toBe('db');
    expect(fs.existsSync(path.join(targetPath, 'openclaw', 'state', 'openclaw.json'))).toBe(true);
    expect(fs.existsSync(path.join(targetPath, 'Cache'))).toBe(false);
    expect(fs.existsSync(path.join(sourcePath, DB_FILENAME))).toBe(true);
    expect(fs.existsSync(path.join(targetPath, '.migrated-from-nextclaw'))).toBe(true);
  });

  test('ignores LobsterAI data when NextClaw data exists', async () => {
    const nextClawPath = path.join(appDataRoot, 'NextClaw');
    const lobsterPath = path.join(appDataRoot, 'LobsterAI');
    fs.mkdirSync(nextClawPath, { recursive: true });
    fs.mkdirSync(lobsterPath, { recursive: true });
    fs.writeFileSync(path.join(nextClawPath, DB_FILENAME), 'nextclaw-db');
    fs.writeFileSync(path.join(lobsterPath, 'lobsterai.sqlite'), 'lobster-db');

    await migrateLegacyUserDataToCurrentApp({
      appName: 'NextWork',
      appDataRoot,
      targetPath,
      dbFilename: DB_FILENAME,
    });

    expect(fs.readFileSync(path.join(targetPath, DB_FILENAME), 'utf8')).toBe('nextclaw-db');
    expect(fs.existsSync(path.join(targetPath, 'lobsterai.sqlite'))).toBe(false);
  });

  test('does not migrate LobsterAI when it is the only legacy data source', async () => {
    const lobsterPath = path.join(appDataRoot, 'LobsterAI');
    fs.mkdirSync(lobsterPath, { recursive: true });
    fs.writeFileSync(path.join(lobsterPath, 'lobsterai.sqlite'), 'lobster-db');

    const result = await migrateLegacyUserDataToCurrentApp({
      appName: 'NextWork',
      appDataRoot,
      targetPath,
      dbFilename: DB_FILENAME,
    });

    expect(result.status).toBe('skipped-no-source');
    expect(fs.existsSync(targetPath)).toBe(false);
  });

  test('does not migrate non-production profile directories', async () => {
    fs.mkdirSync(path.join(appDataRoot, 'NextClaw'), { recursive: true });

    const result = await migrateLegacyUserDataToCurrentApp({
      appName: 'NextWorkTest',
      appDataRoot,
      targetPath,
      dbFilename: DB_FILENAME,
    });

    expect(result.status).toBe('skipped-profile');
    expect(fs.existsSync(targetPath)).toBe(false);
  });

  test('keeps existing NextWork database untouched', async () => {
    fs.mkdirSync(path.join(appDataRoot, 'NextClaw'), { recursive: true });
    fs.writeFileSync(path.join(appDataRoot, 'NextClaw', DB_FILENAME), 'old-db');
    fs.mkdirSync(targetPath, { recursive: true });
    fs.writeFileSync(path.join(targetPath, DB_FILENAME), 'current-db');

    const result = await migrateLegacyUserDataToCurrentApp({
      appName: 'NextWork',
      appDataRoot,
      targetPath,
      dbFilename: DB_FILENAME,
    });

    expect(result.status).toBe('skipped-existing-target-db');
    expect(fs.readFileSync(path.join(targetPath, DB_FILENAME), 'utf8')).toBe('current-db');
  });
});
