import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

import { MemoryErrorCode, MemoryWrite } from '../../shared/memory/constants';

export class MemoryFileError extends Error {
  constructor(readonly code: MemoryErrorCode, message: string) {
    super(message);
    this.name = 'MemoryFileError';
  }
}

export class MemoryWriteConflictError extends MemoryFileError {
  constructor(readonly filePath: string, readonly reason: MemoryErrorCode = MemoryErrorCode.Conflict) {
    super(reason, 'Memory changed or is busy; reload before retrying.');
    this.name = 'MemoryWriteConflictError';
  }
}

export function hashMemoryFileContent(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

export function assertMemoryPathSafe(filePath: string): void {
  let current = path.resolve(filePath);
  const boundary = path.dirname(path.dirname(current));
  for (;;) {
    try {
      if (fs.lstatSync(current).isSymbolicLink()) {
        throw new MemoryFileError(MemoryErrorCode.UnsafePath, 'Linked memory paths are not supported.');
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const parent = path.dirname(current);
    if (parent === current || parent === boundary) break;
    current = parent;
  }
}

export function readMemoryContent(filePath: string): string {
  assertMemoryPathSafe(filePath);
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) throw new MemoryFileError(MemoryErrorCode.UnsafePath, 'Memory path is not a file.');
    if (stat.size > MemoryWrite.MaxFileBytes) {
      throw new MemoryFileError(MemoryErrorCode.TooLarge, 'Memory file exceeds the supported size.');
    }
    return fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  }
}

export function assertMemoryRevision(content: string, revision?: string): void {
  if (revision !== undefined && hashMemoryFileContent(content) !== revision) {
    throw new MemoryWriteConflictError('');
  }
}

export function withMemoryFileLockSync<Result>(filePath: string, action: () => Result): Result {
  assertMemoryPathSafe(filePath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const lockPath = filePath + '.lock';
  const token = crypto.randomUUID();
  let descriptor: number;
  try {
    descriptor = fs.openSync(lockPath, 'wx', 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new MemoryWriteConflictError(filePath, MemoryErrorCode.LockBusy);
    }
    throw error;
  }
  try {
    fs.writeFileSync(descriptor, JSON.stringify({ token, pid: process.pid, createdAt: Date.now() }));
    fs.fsyncSync(descriptor);
    return action();
  } finally {
    fs.closeSync(descriptor);
    try {
      const owner = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as { token?: string };
      if (owner.token === token) fs.unlinkSync(lockPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn('[Memory] Lock cleanup requires inspection.', error);
      }
    }
  }
}

export function writeMemoryFileAtomicSync(
  filePath: string,
  content: string,
  options: { expectedHash?: string } = {},
): void {
  if (Buffer.byteLength(content, 'utf8') > MemoryWrite.MaxFileBytes) {
    throw new MemoryFileError(MemoryErrorCode.TooLarge, 'Memory file exceeds the supported size.');
  }
  assertMemoryRevision(readMemoryContent(filePath), options.expectedHash);
  const temporaryPath = filePath + '.' + crypto.randomUUID() + '.tmp';
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(temporaryPath, 'wx', 0o600);
    fs.writeFileSync(descriptor, content, 'utf8');
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
    assertMemoryRevision(readMemoryContent(filePath), options.expectedHash);
    fs.renameSync(temporaryPath, filePath);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    try {
      fs.unlinkSync(temporaryPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn('[Memory] Temporary file cleanup failed.', error);
      }
    }
  }
}
