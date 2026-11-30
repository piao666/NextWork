import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  appendNativeTraceLine,
  getNativeTraceBatch,
  getNativeTraceFilePath,
  getNativeTraceStats,
  isNativeTraceEnabled,
  resetNativeTraceStatsForTest,
  setNativeTraceDir,
} from './layaNativeTrace';

const cleanupDirs: string[] = [];
const makeDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'laya-trace-'));
  cleanupDirs.push(dir);
  return dir;
};

afterEach(() => {
  vi.unstubAllEnvs();
  setNativeTraceDir(undefined);
  resetNativeTraceStatsForTest();
  for (const dir of cleanupDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('layaNativeTrace', () => {
  test('is OFF by default and writes nothing', () => {
    vi.stubEnv('LAYA_NATIVE_TRACE_ENABLED', '');
    const dir = makeDir();
    setNativeTraceDir(dir);
    expect(isNativeTraceEnabled()).toBe(false);
    expect(appendNativeTraceLine({ event: 'x' })).toBe(false);
    expect(getNativeTraceFilePath()).toBe(join(dir, 'native-trace.jsonl'));
    expect(() => readFileSync(getNativeTraceFilePath() as string)).toThrow();
  });

  test('writes one JSONL line per event when enabled', () => {
    vi.stubEnv('LAYA_NATIVE_TRACE_ENABLED', '1');
    vi.stubEnv('LAYA_NATIVE_TRACE_BATCH', 'p1-g3');
    const dir = makeDir();
    setNativeTraceDir(dir);
    expect(getNativeTraceBatch()).toBe('p1-g3');
    expect(appendNativeTraceLine({ event: 'a', n: 1 })).toBe(true);
    expect(appendNativeTraceLine({ event: 'b', n: 2 })).toBe(true);
    const lines = readFileSync(getNativeTraceFilePath() as string, 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line));
    expect(lines).toEqual([{ event: 'a', n: 1 }, { event: 'b', n: 2 }]);
    expect(getNativeTraceStats()).toEqual({ lineCount: 2, writeErrorCount: 0 });
  });

  test('counts write failures instead of throwing', () => {
    vi.stubEnv('LAYA_NATIVE_TRACE_ENABLED', '1');
    const filePath = join(makeDir(), 'not-a-dir');
    writeFileSync(filePath, 'x');
    setNativeTraceDir(filePath);
    expect(() => appendNativeTraceLine({ event: 'a' })).not.toThrow();
    expect(appendNativeTraceLine({ event: 'a' })).toBe(false);
    expect(getNativeTraceStats().writeErrorCount).toBeGreaterThan(0);
  });

  test('reports no path when no directory is configured', () => {
    vi.stubEnv('LAYA_NATIVE_TRACE_ENABLED', '1');
    vi.stubEnv('LAYA_NATIVE_TRACE_DIR', '');
    setNativeTraceDir(undefined);
    expect(getNativeTraceFilePath()).toBeNull();
    expect(appendNativeTraceLine({ event: 'a' })).toBe(false);
  });
});
