import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';

import { MemoryErrorCode } from '../../shared/memory/constants';
import { hashMemoryFileContent, readMemoryContent, withMemoryFileLockSync, writeMemoryFileAtomicSync } from './memoryFileAtomic';

const directories: string[] = [];
function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-atomic-'));
  directories.push(directory);
  const filePath = path.join(directory, 'MEMORY.md');
  fs.writeFileSync(filePath, 'original');
  return { filePath, directory };
}
afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

describe('memory file transaction', () => {
  test('never waits for or steals an existing lock, even if it looks stale', () => {
    const { filePath } = fixture();
    fs.writeFileSync(filePath + '.lock', JSON.stringify({ token: 'owner', pid: process.pid, createdAt: 0 }));
    const action = vi.fn();
    expect(() => withMemoryFileLockSync(filePath, action)).toThrow(expect.objectContaining({ code: MemoryErrorCode.LockBusy }));
    expect(action).not.toHaveBeenCalled();
    expect(fs.readFileSync(filePath + '.lock', 'utf8')).toContain('owner');
  });

  test('cleans its lock on failure, but does not remove another owner lock', () => {
    const { filePath } = fixture();
    expect(() => withMemoryFileLockSync(filePath, () => { throw new Error('failed'); })).toThrow('failed');
    expect(fs.existsSync(filePath + '.lock')).toBe(false);
    withMemoryFileLockSync(filePath, () => fs.writeFileSync(filePath + '.lock', JSON.stringify({ token: 'replacement' })));
    expect(fs.readFileSync(filePath + '.lock', 'utf8')).toContain('replacement');
  });

  test('failed rename leaves original bytes intact and removes temporary files', () => {
    const { filePath, directory } = fixture();
    vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw new Error('rename failed'); });
    expect(() => withMemoryFileLockSync(filePath, () => writeMemoryFileAtomicSync(filePath, 'new', { expectedHash: hashMemoryFileContent('original') }))).toThrow('rename failed');
    expect(fs.readFileSync(filePath, 'utf8')).toBe('original');
    expect(fs.readdirSync(directory)).toEqual(['MEMORY.md']);
  });

  test('detects an external edit before replacing the file', () => {
    const { filePath } = fixture();
    const revision = hashMemoryFileContent('original');
    fs.writeFileSync(filePath, 'external');
    expect(() => writeMemoryFileAtomicSync(filePath, 'new', { expectedHash: revision })).toThrow(expect.objectContaining({ code: MemoryErrorCode.Conflict }));
    expect(fs.readFileSync(filePath, 'utf8')).toBe('external');
  });

  test('unreadable files never become empty snapshots', () => {
    const { filePath } = fixture();
    vi.spyOn(fs, 'readFileSync').mockImplementation(() => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); });
    expect(() => readMemoryContent(filePath)).toThrow('denied');
  });

  test('rejects a linked workspace without touching its target', () => {
    const { directory, filePath } = fixture();
    const linked = path.join(directory, 'linked');
    fs.symlinkSync(directory, linked, 'junction');
    expect(() => readMemoryContent(path.join(linked, 'MEMORY.md'))).toThrow(expect.objectContaining({ code: MemoryErrorCode.UnsafePath }));
    expect(fs.readFileSync(filePath, 'utf8')).toBe('original');
  });
});
