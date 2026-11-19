import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { expect, test } from 'vitest';

import {
  hashMemoryFileContent,
  MemoryWriteConflictError,
  withMemoryFileLockSync,
  writeMemoryFileAtomicSync,
} from './memoryFileAtomic';

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-memory-atomic-test-'));
}

function cleanupDir(dir: string) {
  fs.rmSync(dir, { recursive: true, force: true });
}

test('hashMemoryFileContent: 内容相同 → 哈希相同；内容不同 → 哈希不同', () => {
  expect(hashMemoryFileContent('a\nb')).toBe(hashMemoryFileContent('a\nb'));
  expect(hashMemoryFileContent('a\nb')).not.toBe(hashMemoryFileContent('a\nc'));
  // 空串也有稳定哈希（首次写入时 expectedHash 就是它的哈希）。
  expect(hashMemoryFileContent('')).toMatch(/^[0-9a-f]{64}$/);
});

test('writeMemoryFileAtomicSync: 创建不存在的目录并写入内容', () => {
  const dir = makeTmpDir();
  try {
    const filePath = path.join(dir, 'nested', 'deeper', 'MEMORY.md');
    writeMemoryFileAtomicSync(filePath, 'hello\n');
    expect(fs.readFileSync(filePath, 'utf8')).toBe('hello\n');
  } finally {
    cleanupDir(dir);
  }
});

test('writeMemoryFileAtomicSync: 覆盖已有文件且不留下临时文件', () => {
  const dir = makeTmpDir();
  try {
    const filePath = path.join(dir, 'MEMORY.md');
    fs.writeFileSync(filePath, 'old\n', 'utf8');

    writeMemoryFileAtomicSync(filePath, 'new\n', {
      expectedHash: hashMemoryFileContent('old\n'),
    });

    expect(fs.readFileSync(filePath, 'utf8')).toBe('new\n');
    expect(fs.readdirSync(dir)).toEqual(['MEMORY.md']);
  } finally {
    cleanupDir(dir);
  }
});

test('writeMemoryFileAtomicSync: expectedHash 不匹配 → 抛冲突且不写入', () => {
  const dir = makeTmpDir();
  try {
    const filePath = path.join(dir, 'MEMORY.md');
    fs.writeFileSync(filePath, 'concurrent writer won\n', 'utf8');

    expect(() => writeMemoryFileAtomicSync(filePath, 'my content\n', {
      expectedHash: hashMemoryFileContent('what I read\n'),
    })).toThrow(MemoryWriteConflictError);

    // 关键：冲突时对方的写入必须完好，不能被我们覆盖。
    expect(fs.readFileSync(filePath, 'utf8')).toBe('concurrent writer won\n');
  } finally {
    cleanupDir(dir);
  }
});

test('writeMemoryFileAtomicSync: 冲突错误带 reason=content-changed 与文件路径', () => {
  const dir = makeTmpDir();
  try {
    const filePath = path.join(dir, 'MEMORY.md');
    fs.writeFileSync(filePath, 'x\n', 'utf8');

    let caught: unknown;
    try {
      writeMemoryFileAtomicSync(filePath, 'y\n', { expectedHash: hashMemoryFileContent('z\n') });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(MemoryWriteConflictError);
    const conflict = caught as MemoryWriteConflictError;
    expect(conflict.reason).toBe('content-changed');
    expect(conflict.filePath).toBe(filePath);
  } finally {
    cleanupDir(dir);
  }
});

test('writeMemoryFileAtomicSync: 不传 expectedHash 时无条件写入（用于首次创建）', () => {
  const dir = makeTmpDir();
  try {
    const filePath = path.join(dir, 'MEMORY.md');
    fs.writeFileSync(filePath, 'whatever was here\n', 'utf8');
    writeMemoryFileAtomicSync(filePath, 'replaced\n');
    expect(fs.readFileSync(filePath, 'utf8')).toBe('replaced\n');
  } finally {
    cleanupDir(dir);
  }
});

test('withMemoryFileLockSync: 执行任务并返回值，结束后释放侧车锁', () => {
  const dir = makeTmpDir();
  try {
    const filePath = path.join(dir, 'MEMORY.md');
    const result = withMemoryFileLockSync(filePath, () => {
      // 锁内可以看见自己的侧车文件。
      expect(fs.existsSync(`${filePath}.lock`)).toBe(true);
      return 'done';
    });

    expect(result).toBe('done');
    expect(fs.existsSync(`${filePath}.lock`)).toBe(false);
  } finally {
    cleanupDir(dir);
  }
});

test('withMemoryFileLockSync: 任务抛错时仍然释放锁', () => {
  const dir = makeTmpDir();
  try {
    const filePath = path.join(dir, 'MEMORY.md');
    expect(() => withMemoryFileLockSync(filePath, () => {
      throw new Error('boom');
    })).toThrow('boom');

    expect(fs.existsSync(`${filePath}.lock`)).toBe(false);
    // 锁释放后可再次获取（不会因为上次抛错而永久卡死）。
    expect(withMemoryFileLockSync(filePath, () => 'again')).toBe('again');
  } finally {
    cleanupDir(dir);
  }
});

test('withMemoryFileLockSync: 回收持有者进程已死的陈旧锁', () => {
  const dir = makeTmpDir();
  try {
    const filePath = path.join(dir, 'MEMORY.md');
    // 造一个「已死进程」持有的锁：用一个不存在的 PID。
    // 999999 超出常见 PID 上限，isProcessAlive 会返回 false（ESRCH）。
    fs.writeFileSync(
      `${filePath}.lock`,
      JSON.stringify({ pid: 999999, createdAt: new Date().toISOString() }),
      'utf8',
    );

    // 不应该等满 10 秒超时——陈旧锁会被直接回收。
    const startedAt = Date.now();
    expect(withMemoryFileLockSync(filePath, () => 'reclaimed')).toBe('reclaimed');
    expect(Date.now() - startedAt).toBeLessThan(5_000);
    expect(fs.existsSync(`${filePath}.lock`)).toBe(false);
  } finally {
    cleanupDir(dir);
  }
});

test('withMemoryFileLockSync: 回收无法解析的坏锁文件（按年龄判定）', () => {
  const dir = makeTmpDir();
  try {
    const filePath = path.join(dir, 'MEMORY.md');
    const lockPath = `${filePath}.lock`;
    fs.writeFileSync(lockPath, 'not json at all', 'utf8');
    // 把 mtime 拨到 2 分钟前，模拟「早就存在」的坏锁。
    const old = new Date(Date.now() - 120_000);
    fs.utimesSync(lockPath, old, old);

    expect(withMemoryFileLockSync(filePath, () => 'ok')).toBe('ok');
  } finally {
    cleanupDir(dir);
  }
});
