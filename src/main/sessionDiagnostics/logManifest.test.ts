import fs from 'fs';
import os from 'os';
import path from 'path';

import { afterEach, describe, expect, test } from 'vitest';

import {
  collectMachineLogEntries,
  isCollectableLogFileName,
  listLogFilesInDir,
  type LogSourceSpec,
} from './logManifest';

const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'log-manifest-'));
  tempDirs.push(dir);
  return dir;
};

const writeFile = (dir: string, fileName: string, content = 'line\n'): string => {
  const filePath = path.join(dir, fileName);
  fs.writeFileSync(filePath, content);
  return filePath;
};

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop() as string, { recursive: true, force: true });
  }
});

describe('isCollectableLogFileName', () => {
  test('accepts every naming scheme the sources actually use', () => {
    // gateway-connection-diagnostics.log is the file the old date-regex
    // whitelist silently dropped, so it is the one that must stay collectable.
    expect(isCollectableLogFileName('gateway-connection-diagnostics.log')).toBe(true);
    expect(isCollectableLogFileName('main-2026-10-14.log')).toBe(true);
    expect(isCollectableLogFileName('cowork.log.old')).toBe(true);
    expect(isCollectableLogFileName('main-2026-10-14.log.3')).toBe(true);
    expect(isCollectableLogFileName('NextWork-install-timing.log')).toBe(true);
  });

  test('rejects non-log files', () => {
    expect(isCollectableLogFileName('nextclaw.sqlite-wal')).toBe(false);
    expect(isCollectableLogFileName('openclaw.json')).toBe(false);
    expect(isCollectableLogFileName('log.txt')).toBe(false);
  });

  test('rejects credential-shaped names even when they end in .log', () => {
    expect(isCollectableLogFileName('provider-keys.log')).toBe(false);
    expect(isCollectableLogFileName('gateway-token.log')).toBe(false);
    expect(isCollectableLogFileName('credentials.log')).toBe(false);
    expect(isCollectableLogFileName('api-key.log')).toBe(false);
  });
});

describe('listLogFilesInDir', () => {
  test('lists only log files, sorted, and tolerates a missing directory', () => {
    const dir = makeTempDir();
    writeFile(dir, 'main-2026-10-14.log');
    writeFile(dir, 'main-2026-10-13.log');
    writeFile(dir, 'cowork.log.old');
    writeFile(dir, 'state.json');
    writeFile(dir, 'provider-keys.log');

    expect(listLogFilesInDir(dir)).toEqual([
      'cowork.log.old',
      'main-2026-10-13.log',
      'main-2026-10-14.log',
    ]);
    expect(listLogFilesInDir(path.join(dir, 'nope'))).toEqual([]);
  });
});

describe('collectMachineLogEntries', () => {
  test('keeps same-named files from different sources apart', () => {
    const appDir = makeTempDir();
    const engineDir = makeTempDir();
    // Both engine stdout candidates can carry the same daily file name; the
    // source slug is what stops them from colliding inside the zip.
    writeFile(appDir, 'openclaw-2026-10-14.log', 'app copy');
    writeFile(engineDir, 'openclaw-2026-10-14.log', 'engine copy');

    const specs: LogSourceSpec[] = [
      { kind: 'dir', source: 'engine-runtime', dir: appDir },
      { kind: 'dir', source: 'engine-runtime-sys-tmp', dir: engineDir },
    ];
    const result = collectMachineLogEntries(specs);

    expect(result.entries.map((entry) => entry.archiveName)).toEqual([
      'logs/engine-runtime/openclaw-2026-10-14.log',
      'logs/engine-runtime-sys-tmp/openclaw-2026-10-14.log',
    ]);
    expect(new Set(result.entries.map((entry) => entry.filePath)).size).toBe(2);
    expect(result.sources.every((report) => report.status === 'ok')).toBe(true);
  });

  test('reports missing and empty directories instead of hiding them', () => {
    const emptyDir = makeTempDir();
    const missingDir = path.join(makeTempDir(), 'not-created');

    const result = collectMachineLogEntries([
      { kind: 'dir', source: 'app', dir: emptyDir },
      { kind: 'dir', source: 'engine', dir: missingDir },
    ]);

    expect(result.entries).toEqual([]);
    expect(result.sources).toEqual([
      { source: 'app', dir: emptyDir, status: 'empty', files: [] },
      { source: 'engine', dir: missingDir, status: 'missing', files: [] },
    ]);
  });

  test('handles explicit files with their own archive path', () => {
    const dir = makeTempDir();
    const filePath = writeFile(dir, 'NextWork-install-timing.log');

    const result = collectMachineLogEntries([
      {
        kind: 'file',
        source: 'install',
        archiveName: 'logs/install/NextWork-install-timing.log',
        filePath,
      },
      {
        kind: 'file',
        source: 'install',
        archiveName: 'logs/install/NextWorkTest-install-timing.log',
        filePath: path.join(dir, 'NextWorkTest-install-timing.log'),
      },
    ]);

    expect(result.entries).toEqual([
      { archiveName: 'logs/install/NextWork-install-timing.log', filePath },
    ]);
    expect(result.sources.map((report) => report.status)).toEqual(['ok', 'missing']);
  });
});