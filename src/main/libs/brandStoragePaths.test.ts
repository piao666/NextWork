import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { BRAND_MIGRATION_MARKER } from '../../shared/branding/migration';
import { ProductProfileNames } from '../../shared/branding/product';
import { getOpenClawEngineHomeDir } from '../../shared/openclawEngineHome';
import type { NextworkAppProfile } from '../../shared/runtimeEnvironment';
import { resolveBrandStoragePaths } from './brandStoragePaths';

const roots: string[] = [];
function fixture(profile: NextworkAppProfile = 'test') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'historical-storage-'));
  roots.push(root);
  const input = { profile, appDataRoot: path.join(root, 'appData'), homePath: path.join(root, 'home'), dbFilename: 'nextclaw.sqlite' };
  return {
    root, input,
    legacy: path.join(input.appDataRoot, ProductProfileNames[profile].legacy[0]),
    renamed: path.join(input.appDataRoot, ProductProfileNames[profile].data),
  };
}
function write(file: string, data = 'SQLite format 3\0fixture') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
}
function snapshot(root: string): unknown[] {
  return fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).map(entry => {
    const full = path.join(root, entry.name);
    const stat = fs.lstatSync(full);
    return [entry.name, stat.mtimeMs, stat.mode, entry.isDirectory() ? snapshot(full) : fs.readFileSync(full).toString('hex')];
  });
}
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('display-only branding storage policy', () => {
  test.each(Object.keys(ProductProfileNames) as NextworkAppProfile[])('fresh and existing %s installs use the published identity', profile => {
    const f = fixture(profile);
    const expected = {
      userData: f.legacy, sessionData: f.legacy, lockPath: f.legacy,
      project: path.join(f.input.homePath, 'NextWork', 'project'), reusedLegacyProfile: false,
    };
    expect(resolveBrandStoragePaths(f.input)).toEqual(expected);
    expect(fs.readdirSync(f.root)).toEqual([]);
    write(path.join(f.legacy, f.input.dbFilename));
    expect(resolveBrandStoragePaths(f.input)).toEqual({ ...expected, reusedLegacyProfile: true });
  });

  test.each(['complete', 'incomplete', 'malformed', 'none'])('ignores %s experimental markers and leaves both profiles untouched', marker => {
    const f = fixture();
    write(path.join(f.legacy, f.input.dbFilename));
    write(path.join(f.renamed, f.input.dbFilename));
    if (marker !== 'none') write(path.join(f.renamed, BRAND_MIGRATION_MARKER), marker === 'malformed' ? '{' : JSON.stringify({
      version: 1, complete: marker === 'complete', target: f.renamed,
      mappings: [{ source: f.legacy, target: f.renamed }],
    }));
    write(path.join(f.renamed + '.konikoni-migration-stage', BRAND_MIGRATION_MARKER), '{');
    write(path.join(f.renamed + '.chromium', 'Cookies'), 'experimental cookies');
    write(path.join(f.legacy, 'Cookies'), 'historical cookies');
    write(path.join(f.input.homePath, 'KoniKoni', 'project.konikoni-migration-stage', BRAND_MIGRATION_MARKER), '{');
    write(path.join(f.input.homePath, 'NextWork', 'project', 'report.txt'), 'old project');
    write(path.join(f.legacy, 'openclaw-8.1', 'state', 'state', 'openclaw.sqlite'), 'engine fixture');
    const before = snapshot(f.root);
    const selected = resolveBrandStoragePaths(f.input);
    expect(selected.userData).toBe(f.legacy);
    expect(selected.sessionData).toBe(f.legacy);
    expect(selected.lockPath).toBe(f.legacy);
    vi.stubEnv('NEXTWORK_OPENCLAW_BASE_DIR', '');
    expect(getOpenClawEngineHomeDir(selected.userData)).toBe(path.join(f.legacy, 'openclaw-8.1'));
    expect(selected.project).toBe(path.join(f.input.homePath, 'NextWork', 'project'));
    expect(snapshot(f.root)).toEqual(before);
  });

  test('does not adopt the experimental profile even when it is the only database', () => {
    const f = fixture();
    write(path.join(f.renamed, f.input.dbFilename));
    const before = snapshot(f.root);
    expect(resolveBrandStoragePaths(f.input)).toMatchObject({ userData: f.legacy, reusedLegacyProfile: false });
    expect(snapshot(f.root)).toEqual(before);
  });

  test('unrelated invalid renamed paths cannot block historical startup', () => {
    const f = fixture();
    write(f.renamed, 'not a directory');
    expect(resolveBrandStoragePaths(f.input).userData).toBe(f.legacy);
  });

  test('NextClaw and other channels cannot redirect a production install',() => {
    const f = fixture('prod');
    for (const name of ['NextClaw', 'NextWorkTest', 'KoniKoniTest']) {
      write(path.join(f.input.appDataRoot, name, f.input.dbFilename));
    }
    expect(resolveBrandStoragePaths(f.input).userData).toBe(f.legacy);
    write(path.join(f.legacy, f.input.dbFilename));
    expect(resolveBrandStoragePaths(f.input)).toMatchObject({ userData: f.legacy, reusedLegacyProfile: true });
  });

  test('does not fall back to experimental data if the historical database is invalid', () => {
    const f = fixture();
    write(path.join(f.legacy, f.input.dbFilename), 'broken');
    write(path.join(f.renamed, f.input.dbFilename));
    const before = snapshot(f.root);
    expect(() => resolveBrandStoragePaths(f.input)).toThrow('Invalid database');
    expect(snapshot(f.root)).toEqual(before);
  });

  test('missing historical database with engine data is not treated as a fresh install', () => {
    const f = fixture();
    write(path.join(f.legacy, 'openclaw-8.1', 'state', 'state', 'openclaw.sqlite'));
    expect(() => resolveBrandStoragePaths(f.input)).toThrow('no database');
    write(path.join(f.legacy, 'lobsterai.sqlite'));
    expect(resolveBrandStoragePaths(f.input)).toMatchObject({ userData: f.legacy, reusedLegacyProfile: true });
  });
});
