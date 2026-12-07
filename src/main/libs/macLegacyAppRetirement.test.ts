import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { MacBrandProfiles } from '../../shared/branding/mac';
import { BRAND_MIGRATION_MARKER } from '../../shared/branding/migration';
import { ProductProfileNames } from '../../shared/branding/product';
import { DB_FILENAME } from '../appConstants';
import {
  createMacLegacyRetirementStartupGate,
  type MacLegacyRetirementDependencies,
  type MacLegacyRetirementInput,
  retireLegacyMacAppsAfterStartup,
} from './macLegacyAppRetirement';

vi.mock('electron', () => ({ app: {}, shell: { trashItem: vi.fn() } }));
const roots: string[] = [];

function fixture(profile: 'prod' | 'test' = 'test') {
  // realpath normalizes macOS /var -> /private/var when these tests run on a Mac.
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mac-retirement-test-')));
  roots.push(root);
  const identity = MacBrandProfiles[profile];
  const current = path.join(root, identity.bundleName);
  fs.mkdirSync(path.join(current, 'Contents', 'MacOS'), { recursive: true });
  const executable = 'KoniKoni';
  fs.writeFileSync(path.join(current, 'Contents', 'MacOS', executable), 'test executable', { mode: 0o755 });
  const legacy = Object.keys(identity.legacyBundles).map(name => path.join(root, name));
  for (const bundle of legacy) fs.mkdirSync(bundle);
  const userData = path.join(root, 'data', ProductProfileNames[profile].data);
  fs.mkdirSync(userData, { recursive: true });
  const source = path.join(path.dirname(userData), ProductProfileNames[profile].legacy[0]);
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, DB_FILENAME), 'original user data');
  const record = { version: 1, complete: true, source, target: userData, mappings: [{ source, target: userData }] };
  fs.writeFileSync(path.join(userData, BRAND_MIGRATION_MARKER), JSON.stringify(record));
  fs.writeFileSync(path.join(userData, DB_FILENAME), 'SQLite format 3\0fixture');
  const input: MacLegacyRetirementInput = {
    platform: 'darwin', isPackaged: true, profile, currentAppPath: current, userDataPath: userData, version: '1.2.3',
  };
  const readMetadata = vi.fn(async (bundle: string) => ({
    bundleId: bundle === current ? identity.bundleId
      : (identity.legacyBundles as Record<string, string>)[path.basename(bundle)],
    executable, version: input.version,
  }));
  const deps = {
    readMetadata,
    listProcesses: vi.fn(async () => [path.join(current, 'Contents', 'MacOS', executable)]),
    trashItem: vi.fn(async (_bundle: string) => {}),
  } satisfies MacLegacyRetirementDependencies;
  return { root, current, legacy, userData, source, input, deps, record };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('macOS startup legacy bundle retirement', () => {
  test.each(['test', 'prod'] as const)('retires only verified %s siblings and never changes user data', async profile => {
    const f = fixture(profile);
    const other = path.join(f.root, profile === 'test' ? 'NextWork.app' : 'NextWork Test.app');
    fs.mkdirSync(other);
    const duplicate = path.join(f.root, 'elsewhere', path.basename(f.legacy[0]));
    fs.mkdirSync(duplicate, { recursive: true });
    expect(await retireLegacyMacAppsAfterStartup(f.input, f.deps)).toBe(false);
    expect(f.deps.trashItem.mock.calls.map(([bundle]) => bundle)).toEqual(f.legacy);
    expect(fs.existsSync(other)).toBe(true);
    expect(fs.existsSync(duplicate)).toBe(true);
    expect(fs.readFileSync(path.join(f.source, DB_FILENAME), 'utf8')).toBe('original user data');
    expect(fs.readFileSync(path.join(f.userData, DB_FILENAME), 'utf8')).toBe('SQLite format 3\0fixture');
  });

  test.each([
    { platform: 'win32' }, { platform: 'linux' }, { isPackaged: false },
    { profile: 'dev' as const }, { profile: 'dev-prod' as const },
    { currentAppPath: '/Volumes/KoniKoni/KoniKoni Test.app' },
    { currentAppPath: '/private/var/folders/AppTranslocation/random/KoniKoni Test.app' },
    { currentAppPath: '/Applications/NextWork Test.app' },
  ])('skips unsupported startup %j', async override => {
    const f = fixture();
    expect(await retireLegacyMacAppsAfterStartup({ ...f.input, ...override }, f.deps)).toBe(false);
    expect(f.deps.readMetadata).not.toHaveBeenCalled();
    expect(f.deps.trashItem).not.toHaveBeenCalled();
  });

  test.each(['missing', 'incomplete', 'wrong-target', 'wrong-source', 'malformed', 'missing-db', 'invalid-db'])
    ('keeps the recovery app when migration evidence is %s', async problem => {
      const f = fixture();
      const marker = path.join(f.userData, BRAND_MIGRATION_MARKER);
      if (problem === 'missing') fs.unlinkSync(marker);
      if (problem === 'incomplete') fs.writeFileSync(marker, JSON.stringify({ ...f.record, complete: false }));
      if (problem === 'wrong-target') fs.writeFileSync(marker, JSON.stringify({ ...f.record, target: f.source }));
      if (problem === 'wrong-source') fs.writeFileSync(marker, JSON.stringify({ ...f.record, mappings: [] }));
      if (problem === 'malformed') fs.writeFileSync(marker, '{');
      if (problem === 'missing-db') fs.unlinkSync(path.join(f.userData, DB_FILENAME));
      if (problem === 'invalid-db') fs.writeFileSync(path.join(f.userData, DB_FILENAME), '');
      expect(await retireLegacyMacAppsAfterStartup(f.input, f.deps)).toBe(false);
      expect(f.deps.trashItem).not.toHaveBeenCalled();
    });

  test.each(['main', 'helper'])('waits for the old %s process without killing it', async kind => {
    const f = fixture();
    const executable = kind === 'main' ? 'Contents/MacOS/NextWork Test'
      : 'Contents/Frameworks/NextWork Test Helper.app/Contents/MacOS/NextWork Test Helper';
    f.deps.listProcesses.mockResolvedValue([path.join(f.legacy[0], executable)]);
    expect(await retireLegacyMacAppsAfterStartup(f.input, f.deps)).toBe(true);
    expect(f.deps.trashItem).not.toHaveBeenCalled();
    f.deps.listProcesses.mockResolvedValue(['/usr/bin/other']);
    expect(await retireLegacyMacAppsAfterStartup(f.input, f.deps)).toBe(false);
    expect(f.deps.trashItem).toHaveBeenCalledExactlyOnceWith(f.legacy[0]);
  });

  test('does not mistake a similarly named process for the legacy bundle', async () => {
    const f = fixture();
    f.deps.listProcesses.mockResolvedValue([`${f.legacy[0]}.other/Contents/MacOS/other`]);
    await retireLegacyMacAppsAfterStartup(f.input, f.deps);
    expect(f.deps.trashItem).toHaveBeenCalledOnce();
  });

  test.each(['current-id', 'current-version', 'old-id', 'unsafe-executable'])('rejects mismatched metadata: %s', async issue => {
    const f = fixture();
    const original = f.deps.readMetadata.getMockImplementation()!;
    f.deps.readMetadata.mockImplementation(async bundle => {
      const metadata = await original(bundle);
      if (issue === 'current-id' && bundle === f.current) metadata.bundleId = 'com.other.app' as typeof metadata.bundleId;
      if (issue === 'old-id' && bundle !== f.current) metadata.bundleId = 'com.other.app' as typeof metadata.bundleId;
      if (issue === 'current-version' && bundle === f.current) metadata.version = '0.0.0';
      if (issue === 'unsafe-executable') metadata.executable = '../other';
      return metadata;
    });
    await retireLegacyMacAppsAfterStartup(f.input, f.deps);
    expect(f.deps.trashItem).not.toHaveBeenCalled();
  });

  test.each(['current', 'legacy'])('preserves a %s symlink/junction', async which => {
    const f = fixture();
    const bundle = which === 'current' ? f.current : f.legacy[0];
    fs.renameSync(bundle, `${bundle}.real`);
    fs.symlinkSync(`${bundle}.real`, bundle, process.platform === 'win32' ? 'junction' : 'dir');
    await retireLegacyMacAppsAfterStartup(f.input, f.deps).catch(() => {});
    expect(f.deps.trashItem).not.toHaveBeenCalled();
  });

  test('does not act when the process snapshot fails or is empty', async () => {
    const f = fixture();
    f.deps.listProcesses.mockRejectedValueOnce(new Error('ps failed')).mockResolvedValueOnce([]);
    expect(await retireLegacyMacAppsAfterStartup(f.input, f.deps)).toBe(true);
    expect(await retireLegacyMacAppsAfterStartup(f.input, f.deps)).toBe(true);
    expect(f.deps.trashItem).not.toHaveBeenCalled();
  });

  test('a permission failure is retryable, never triggers permanent removal', async () => {
    const f = fixture();
    f.deps.trashItem.mockRejectedValueOnce(new Error('Permission denied'));
    expect(await retireLegacyMacAppsAfterStartup(f.input, f.deps)).toBe(true);
    expect(fs.existsSync(f.legacy[0])).toBe(true);
    expect(await retireLegacyMacAppsAfterStartup(f.input, f.deps)).toBe(false);
    expect(f.deps.trashItem).toHaveBeenCalledTimes(2);
  });

  test('keeps a bundle replaced while the process snapshot was being read', async () => {
    const f = fixture();
    f.deps.listProcesses.mockImplementation(async () => {
      fs.renameSync(f.legacy[0], `${f.legacy[0]}.saved`);
      fs.mkdirSync(f.legacy[0]);
      return ['/usr/bin/other'];
    });
    expect(await retireLegacyMacAppsAfterStartup(f.input, f.deps)).toBe(true);
    expect(f.deps.trashItem).not.toHaveBeenCalled();
  });

  test('keeps the old bundle if its metadata cannot be read', async () => {
    const f = fixture();
    const original = f.deps.readMetadata.getMockImplementation()!;
    f.deps.readMetadata.mockImplementation(async bundle => {
      if (bundle !== f.current) throw new Error('Unreadable Info.plist');
      return original(bundle);
    });
    expect(await retireLegacyMacAppsAfterStartup(f.input, f.deps)).toBe(true);
    expect(f.deps.trashItem).not.toHaveBeenCalled();
  });

  test('a failed new executable check preserves the fallback app', async () => {
    const f = fixture();
    fs.unlinkSync(path.join(f.current, 'Contents', 'MacOS', 'KoniKoni'));
    await expect(retireLegacyMacAppsAfterStartup(f.input, f.deps)).rejects.toThrow();
    expect(f.deps.trashItem).not.toHaveBeenCalled();
  });

  test('subsequent launches are harmless once the old bundle is absent', async () => {
    const f = fixture();
    fs.rmdirSync(f.legacy[0]);
    expect(await retireLegacyMacAppsAfterStartup(f.input, f.deps)).toBe(false);
    expect(f.deps.trashItem).not.toHaveBeenCalled();
  });
});

describe('successful startup gate', () => {
  test.each([true, false])('waits for both gates, in either order (paint first: %s)', async paintFirst => {
    vi.useFakeTimers();
    const run = vi.fn(async () => false);
    const gate = createMacLegacyRetirementStartupGate(run);
    if (paintFirst) gate.onFirstPaint(); else gate.onStartupComplete();
    await vi.runAllTimersAsync();
    expect(run).not.toHaveBeenCalled();
    if (paintFirst) gate.onStartupComplete(); else gate.onFirstPaint();
    gate.onFirstPaint(); gate.onStartupComplete();
    await vi.runAllTimersAsync();
    expect(run).toHaveBeenCalledOnce();
  });

  test('bounds retries and permits retry on a later successful launch', async () => {
    vi.useFakeTimers();
    const run = vi.fn(async () => true);
    run.mockRejectedValueOnce(new Error('transient failure'));
    const gate = createMacLegacyRetirementStartupGate(run);
    gate.onFirstPaint(); gate.onStartupComplete();
    await vi.runAllTimersAsync();
    expect(run).toHaveBeenCalledTimes(6);
    expect(vi.getTimerCount()).toBe(0);
    run.mockResolvedValue(false);
    const nextLaunch = createMacLegacyRetirementStartupGate(run);
    nextLaunch.onFirstPaint(); nextLaunch.onStartupComplete();
    await vi.runAllTimersAsync();
    expect(run).toHaveBeenCalledTimes(7);
  });
});
