import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { MemoryErrorCode, MemoryWrite } from '../../shared/memory/constants';
import { withMemoryFileLockSync, writeMemoryFileAtomicSync } from './memoryFileAtomic';

const directories: string[] = [];

function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-lock-'));
  directories.push(directory);
  const filePath = path.join(directory, MemoryWrite.FileName);
  const lockPath = filePath + '.lock';
  const owner = { token: 'old-owner', pid: process.pid, createdAt: Date.now() - MemoryWrite.LockTimeoutMs };
  fs.writeFileSync(filePath, 'original');
  fs.writeFileSync(lockPath, JSON.stringify(owner));
  return { directory, filePath, lockPath, owner };
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of directories.splice(0)) {
    const resolved = path.resolve(directory);
    if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('memory-lock-')) {
      throw new Error('Unexpected test directory');
    }
    fs.rmSync(resolved, { recursive: true, force: true });
  }
});

describe('memory lock recovery', () => {
  test('reclaims a live expired lock, logs recovery and releases the new owner', () => {
    const { filePath, lockPath, owner } = fixture();
    vi.spyOn(Date, 'now').mockReturnValue(owner.createdAt + MemoryWrite.LockTimeoutMs);
    const probe = vi.spyOn(process, 'kill').mockReturnValue(true);
    const action = vi.fn(() => {
      const acquired = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      expect(acquired).toMatchObject({ pid: process.pid, createdAt: expect.any(Number) });
      expect(acquired.token).not.toBe(owner.token);
      writeMemoryFileAtomicSync(filePath, 'updated');
      return 'done';
    });
    expect(withMemoryFileLockSync(filePath, action)).toBe('done');
    expect(action).toHaveBeenCalledTimes(1);
    expect(probe).toHaveBeenCalledWith(owner.pid, 0);
    expect(fs.readFileSync(filePath, 'utf8')).toBe('updated');
    expect(fs.existsSync(lockPath)).toBe(false);
    expect(console.warn).toHaveBeenCalledWith('[Memory] Recovering stale lock.', expect.objectContaining({ ...owner, expired: true }));
    expect(console.warn).toHaveBeenCalledWith('[Memory] Stale lock removed; retrying acquisition once.', expect.objectContaining(owner));
  });

  test('recovers a fresh lock left by an exited real child process', () => {
    const { filePath, lockPath } = fixture();
    const child = spawnSync(process.execPath, ['-e',
      `require('node:fs').writeFileSync(process.argv[1], JSON.stringify({ token: 'exited-child', pid: process.pid, createdAt: Date.now() }));`,
      lockPath,
    ], { windowsHide: true });
    expect(child.status).toBe(0);
    withMemoryFileLockSync(filePath, () => writeMemoryFileAtomicSync(filePath, 'updated'));
    expect(fs.readFileSync(filePath, 'utf8')).toBe('updated');
    expect(fs.existsSync(lockPath)).toBe(false);
    expect(console.warn).toHaveBeenCalledWith('[Memory] Recovering stale lock.', expect.objectContaining({ ownerExited: true }));
  });

  test.each([MemoryWrite.LockTimeoutMs - 1, -MemoryWrite.LockTimeoutMs])('preserves a live lock with age %s ms', age => {
    const { filePath, lockPath, owner } = fixture();
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    fs.writeFileSync(lockPath, JSON.stringify({ ...owner, createdAt: now - age }));
    const action = vi.fn();
    expect(() => withMemoryFileLockSync(filePath, action)).toThrow(expect.objectContaining({ code: MemoryErrorCode.LockBusy }));
    expect(action).not.toHaveBeenCalled();
    expect(fs.readFileSync(lockPath, 'utf8')).toContain(owner.token);
    expect(console.warn).not.toHaveBeenCalled();
  });

  test.each(['EPERM', 'EACCES', 'UNKNOWN'])('does not treat a %s process probe failure as a dead owner', code => {
    const { filePath, lockPath, owner } = fixture();
    fs.writeFileSync(lockPath, JSON.stringify({ ...owner, createdAt: Date.now() }));
    vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error('probe failed'), { code }); });
    const action = vi.fn();
    expect(() => withMemoryFileLockSync(filePath, action)).toThrow(expect.objectContaining({ code: MemoryErrorCode.LockBusy }));
    expect(action).not.toHaveBeenCalled();
    expect(fs.existsSync(lockPath)).toBe(true);
  });

  test.each(['', '{', 'null', '[]', '{}', 'x'.repeat(1025)])('leaves malformed or oversized lock data for inspection (%#)', content => {
    const { filePath, lockPath } = fixture();
    fs.writeFileSync(lockPath, content);
    const probe = vi.spyOn(process, 'kill');
    const action = vi.fn();
    expect(() => withMemoryFileLockSync(filePath, action)).toThrow(expect.objectContaining({ code: MemoryErrorCode.LockBusy }));
    expect(action).not.toHaveBeenCalled();
    expect(probe).not.toHaveBeenCalled();
    expect(fs.readFileSync(lockPath, 'utf8')).toBe(content);
  });

  test.each([
    { pid: 0 }, { pid: -1 }, { pid: '123' }, { pid: 1.5 }, { pid: 2_147_483_648 },
    { token: '' }, { token: ' ' }, { token: null },
    { createdAt: 0 }, { createdAt: -1 }, { createdAt: '1' }, { createdAt: 1.5 },
  ])('preserves invalid lock metadata (%#)', changes => {
    const { filePath, lockPath, owner } = fixture();
    const content = JSON.stringify({ ...owner, ...changes });
    fs.writeFileSync(lockPath, content);
    const probe = vi.spyOn(process, 'kill');
    expect(() => withMemoryFileLockSync(filePath, vi.fn())).toThrow(expect.objectContaining({ code: MemoryErrorCode.LockBusy }));
    expect(probe).not.toHaveBeenCalled();
    expect(fs.readFileSync(lockPath, 'utf8')).toBe(content);
  });

  test.each([{ token: 'new-owner' }, { createdAt: 1 }, { pid: 1 }])('rechecks all owner fields immediately before removing a stale lock (%#)', changes => {
    const { filePath, lockPath, owner } = fixture();
    const replacement = JSON.stringify({ ...owner, ...changes });
    vi.mocked(console.warn).mockImplementationOnce(() => fs.writeFileSync(lockPath, replacement));
    const action = vi.fn();
    expect(() => withMemoryFileLockSync(filePath, action)).toThrow(expect.objectContaining({ code: MemoryErrorCode.LockBusy }));
    expect(action).not.toHaveBeenCalled();
    expect(fs.readFileSync(lockPath, 'utf8')).toBe(replacement);
  });

  test('retries once when the old owner removes its lock during inspection', () => {
    const { filePath, lockPath } = fixture();
    vi.mocked(console.warn).mockImplementationOnce(() => fs.unlinkSync(lockPath));
    const action = vi.fn();
    withMemoryFileLockSync(filePath, action);
    expect(action).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(lockPath)).toBe(false);
  });

  test('does not reclaim a second lock after losing the one allowed retry', () => {
    const { filePath, lockPath, owner } = fixture();
    const replacement = JSON.stringify({ ...owner, token: 'next-owner' });
    vi.mocked(console.warn).mockImplementationOnce(() => {}).mockImplementationOnce(() => fs.writeFileSync(lockPath, replacement));
    const open = vi.spyOn(fs, 'openSync');
    const action = vi.fn();
    expect(() => withMemoryFileLockSync(filePath, action)).toThrow(expect.objectContaining({ code: MemoryErrorCode.LockBusy }));
    expect(action).not.toHaveBeenCalled();
    expect(open.mock.calls.filter(([target, flags]) => target === lockPath && flags === 'wx')).toHaveLength(2);
    expect(fs.readFileSync(lockPath, 'utf8')).toBe(replacement);
  });

  test('keeps both the memory and lock intact when removal fails', () => {
    const { filePath, lockPath, owner } = fixture();
    const error = Object.assign(new Error('denied'), { code: 'EACCES' });
    vi.spyOn(fs, 'unlinkSync').mockImplementation(() => { throw error; });
    const action = vi.fn();
    expect(() => withMemoryFileLockSync(filePath, action)).toThrow(expect.objectContaining({ code: MemoryErrorCode.LockBusy }));
    expect(action).not.toHaveBeenCalled();
    expect(fs.readFileSync(filePath, 'utf8')).toBe('original');
    expect(fs.readFileSync(lockPath, 'utf8')).toContain(owner.token);
    expect(console.warn).toHaveBeenCalledWith('[Memory] Stale lock recovery failed.', { lockPath }, error);
  });

  test('leaves an unreadable lock untouched and reports a conflict', () => {
    const { filePath, lockPath, owner } = fixture();
    const error = Object.assign(new Error('denied'), { code: 'EACCES' });
    const read = vi.spyOn(fs, 'readFileSync').mockImplementation(() => { throw error; });
    const action = vi.fn();
    expect(() => withMemoryFileLockSync(filePath, action)).toThrow(expect.objectContaining({ code: MemoryErrorCode.LockBusy }));
    expect(action).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledWith('[Memory] Stale lock recovery failed.', { lockPath }, error);
    read.mockRestore();
    expect(fs.readFileSync(filePath, 'utf8')).toBe('original');
    expect(fs.readFileSync(lockPath, 'utf8')).toContain(owner.token);
  });

  test('preserves a replacement file even if its owner metadata is identical', () => {
    const { filePath, lockPath } = fixture();
    const staleStat = fs.lstatSync(lockPath, { bigint: true });
    vi.mocked(console.warn).mockImplementationOnce(() => {
      vi.spyOn(fs, 'lstatSync').mockReturnValue(Object.assign(staleStat, { ino: staleStat.ino + 1n }));
    });
    const action = vi.fn();
    expect(() => withMemoryFileLockSync(filePath, action)).toThrow(expect.objectContaining({ code: MemoryErrorCode.LockBusy }));
    expect(action).not.toHaveBeenCalled();
    expect(fs.existsSync(lockPath)).toBe(true);
  });

  test('propagates acquisition errors other than an occupied lock', () => {
    const { filePath } = fixture();
    const error = Object.assign(new Error('denied'), { code: 'EACCES' });
    vi.spyOn(fs, 'openSync').mockImplementation(() => { throw error; });
    expect(() => withMemoryFileLockSync(filePath, vi.fn())).toThrow(error);
    expect(console.warn).not.toHaveBeenCalled();
  });

  test('does not follow a linked lock path', () => {
    const { directory, filePath, lockPath } = fixture();
    fs.unlinkSync(lockPath);
    fs.symlinkSync(directory, lockPath, 'junction');
    expect(() => withMemoryFileLockSync(filePath, vi.fn())).toThrow(expect.objectContaining({ code: MemoryErrorCode.LockBusy }));
    expect(fs.lstatSync(lockPath).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(filePath, 'utf8')).toBe('original');
  });

  test('rejects an expired local writer before creating a temporary file', () => {
    const { directory, filePath } = fixture();
    withMemoryFileLockSync(filePath, () => {
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + MemoryWrite.LockTimeoutMs);
      expect(() => writeMemoryFileAtomicSync(filePath, 'late')).toThrow(expect.objectContaining({ code: MemoryErrorCode.LockBusy }));
      expect(fs.readdirSync(directory).sort()).toEqual(['MEMORY.md', 'MEMORY.md.lock']);
    });
    expect(fs.readFileSync(filePath, 'utf8')).toBe('original');
  });

  test('checks expiry again after flushing temporary content', () => {
    const { directory, filePath } = fixture();
    const flush = fs.fsyncSync.bind(fs);
    withMemoryFileLockSync(filePath, () => {
      vi.spyOn(fs, 'fsyncSync').mockImplementation(descriptor => {
        flush(descriptor);
        vi.spyOn(Date, 'now').mockReturnValue(Date.now() + MemoryWrite.LockTimeoutMs);
      });
      expect(() => writeMemoryFileAtomicSync(filePath, 'late')).toThrow(expect.objectContaining({ code: MemoryErrorCode.LockBusy }));
    });
    expect(fs.readFileSync(filePath, 'utf8')).toBe('original');
    expect(fs.readdirSync(directory)).toEqual(['MEMORY.md']);
  });

  test('does not commit or remove the next owner after losing ownership during a write', () => {
    const { directory, filePath, lockPath } = fixture();
    const replacement = JSON.stringify({ token: 'next-owner', pid: process.pid, createdAt: Date.now() });
    const flush = fs.fsyncSync.bind(fs);
    withMemoryFileLockSync(filePath, () => {
      vi.spyOn(fs, 'fsyncSync').mockImplementation(descriptor => {
        flush(descriptor);
        fs.writeFileSync(lockPath, replacement);
      });
      expect(() => writeMemoryFileAtomicSync(filePath, 'late')).toThrow(expect.objectContaining({ code: MemoryErrorCode.LockBusy }));
    });
    expect(fs.readFileSync(filePath, 'utf8')).toBe('original');
    expect(fs.readFileSync(lockPath, 'utf8')).toBe(replacement);
    expect(fs.readdirSync(directory).sort()).toEqual(['MEMORY.md', 'MEMORY.md.lock']);
  });

  test('does not steal an in-flight local lock through reentrancy', () => {
    const { filePath, lockPath } = fixture();
    withMemoryFileLockSync(filePath, () => {
      const content = fs.readFileSync(lockPath, 'utf8');
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + MemoryWrite.LockTimeoutMs);
      const nested = vi.fn();
      expect(() => withMemoryFileLockSync(filePath, nested)).toThrow(expect.objectContaining({ code: MemoryErrorCode.LockBusy }));
      expect(nested).not.toHaveBeenCalled();
      expect(fs.readFileSync(lockPath, 'utf8')).toBe(content);
    });
    expect(fs.existsSync(lockPath)).toBe(false);
  });
});
