import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, expect, test } from 'vitest';

import { BRAND_MIGRATION_MARKER, BrandMigrationStatus, migrateBrandUserData } from './brandDataMigration';

const roots: string[] = [];

test.each([false, true])('preserves interrupted staging and retries migration (marker: %s)', (hasMarker) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'konikoni-migration-test-'));
  roots.push(root);
  const source = path.join(root, 'NextWorkTest');
  const target = path.join(root, 'KoniKoniTest');
  const stage = `${target}.konikoni-migration-stage`;
  fs.mkdirSync(source);
  fs.mkdirSync(stage);
  const database = new Database(path.join(source, 'nextclaw.sqlite'));
  database.exec('CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT)');
  database.close();
  fs.writeFileSync(path.join(source, 'user-file.txt'), 'original');
  fs.writeFileSync(path.join(stage, 'partial.txt'), 'preserve');
  if (hasMarker) fs.writeFileSync(path.join(stage, BRAND_MIGRATION_MARKER), JSON.stringify({
    version: 1, source, target, complete: false, mappings: [{ source, target }],
  }));
  expect(migrateBrandUserData({ appName: 'KoniKoniTest', appDataRoot: root, dbFilename: 'nextclaw.sqlite' }))
    .toBe(BrandMigrationStatus.Migrated);
  const preserved = fs.readdirSync(root).filter(name => name.startsWith('KoniKoniTest.konikoni-migration-stage.preserved-'));
  expect(preserved).toHaveLength(1);
  expect(fs.readFileSync(path.join(root, preserved[0], 'partial.txt'), 'utf8')).toBe('preserve');
  expect(fs.readFileSync(path.join(source, 'user-file.txt'), 'utf8')).toBe('original');
  expect(fs.readFileSync(path.join(target, 'user-file.txt'), 'utf8')).toBe('original');
  expect(fs.existsSync(path.join(target, 'partial.txt'))).toBe(false);
});

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

test('migrates despite different installer heartbeat logs without changing the original data', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'konikoni-migration-test-'));
  roots.push(root);
  const source = path.join(root, 'NextWorkTest');
  const target = path.join(root, 'KoniKoniTest');
  fs.mkdirSync(source);
  fs.mkdirSync(target);
  const database = new Database(path.join(source, 'nextclaw.sqlite'));
  database.exec("CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT); INSERT INTO kv VALUES ('keep', 'original')");
  database.close();
  fs.writeFileSync(path.join(source, 'nsis-install-heartbeat.log'), 'old installer');
  fs.writeFileSync(path.join(target, 'nsis-install-heartbeat.log'), 'new installer');
  fs.writeFileSync(path.join(source, 'user-file.txt'), 'keep');

  expect(migrateBrandUserData({ appName: 'KoniKoniTest', appDataRoot: root, dbFilename: 'nextclaw.sqlite' }))
    .toBe(BrandMigrationStatus.Migrated);
  expect(fs.readFileSync(path.join(source, 'nsis-install-heartbeat.log'), 'utf8')).toBe('old installer');
  expect(fs.readFileSync(path.join(target, 'user-file.txt'), 'utf8')).toBe('keep');
  const migrated = new Database(path.join(target, 'nextclaw.sqlite'), { readonly: true });
  try {
    expect(migrated.prepare('SELECT value FROM kv WHERE key = ?').pluck().get('keep')).toBe('original');
  } finally {
    migrated.close();
  }
  expect(migrateBrandUserData({ appName: 'KoniKoniTest', appDataRoot: root, dbFilename: 'nextclaw.sqlite' }))
    .toBe(BrandMigrationStatus.Existing);
});

test.each([false, true])('recovers Chromium-only failed bootstrap, but preserves unknown conflicts (unknown=%s)', (unknown) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'konikoni-bootstrap-test-'));
  roots.push(root);
  const source = path.join(root, 'NextWorkTest');
  const target = path.join(root, 'KoniKoniTest');
  fs.mkdirSync(source);
  fs.mkdirSync(target);
  const database = new Database(path.join(source, 'nextclaw.sqlite'));
  database.exec('CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT)');
  database.close();
  fs.writeFileSync(path.join(source, 'Local State'), 'old encryption key');
  fs.writeFileSync(path.join(target, 'Local State'), 'bootstrap encryption key');
  fs.writeFileSync(path.join(target, 'skill-migrate.log'), 'installer');
  fs.writeFileSync(path.join(target, 'SharedStorage'), 'chromium state');
  if (unknown) fs.writeFileSync(path.join(target, 'my-document.txt'), 'do not hide');
  const stage = `${target}.konikoni-migration-stage`;
  fs.mkdirSync(stage);
  fs.writeFileSync(path.join(stage, BRAND_MIGRATION_MARKER), JSON.stringify({
    version: 1, source, target, complete: false, mappings: [{ source, target }],
  }));
  const migrate = () => migrateBrandUserData({ appName: 'KoniKoniTest', appDataRoot: root, dbFilename: 'nextclaw.sqlite' });
  if (unknown) {
    expect(migrate).toThrow('different versions of Local State');
    expect(fs.readFileSync(path.join(target, 'my-document.txt'), 'utf8')).toBe('do not hide');
    expect(fs.readFileSync(path.join(target, 'Local State'), 'utf8')).toBe('bootstrap encryption key');
  } else {
    expect(migrate()).toBe(BrandMigrationStatus.Migrated);
    expect(fs.readFileSync(path.join(target, 'Local State'), 'utf8')).toBe('old encryption key');
    const backups = fs.readdirSync(root).filter(name => name.startsWith('KoniKoniTest.bootstrap-preserved-'));
    expect(backups).toHaveLength(1);
    expect(fs.readFileSync(path.join(root, backups[0], 'Local State'), 'utf8')).toBe('bootstrap encryption key');
  }
  expect(fs.readFileSync(path.join(source, 'Local State'), 'utf8')).toBe('old encryption key');
});

test('does not guess that an unmarked conflicting browser profile is disposable', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'konikoni-conflict-test-'));
  roots.push(root);
  const source = path.join(root, 'NextWorkTest');
  const target = path.join(root, 'KoniKoniTest');
  fs.mkdirSync(source);
  fs.mkdirSync(target);
  const database = new Database(path.join(source, 'nextclaw.sqlite'));
  database.exec('CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT)');
  database.close();
  fs.writeFileSync(path.join(source, 'Local State'), 'old key');
  fs.writeFileSync(path.join(target, 'Local State'), 'unknown key');
  expect(() => migrateBrandUserData({ appName: 'KoniKoniTest', appDataRoot: root, dbFilename: 'nextclaw.sqlite' }))
    .toThrow('different versions of Local State');
  expect(fs.readFileSync(path.join(target, 'Local State'), 'utf8')).toBe('unknown key');
});
