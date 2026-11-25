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

interface MemoryLockOwner {
  token: string;
  pid: number;
  createdAt: number;
}

interface MemoryLockSnapshot {
  owner: MemoryLockOwner;
  stat: fs.BigIntStats;
}

const activeMemoryLocks = new Map<string, MemoryLockOwner>();

function readMemoryLockSnapshot(lockPath: string): MemoryLockSnapshot | undefined {
  const stat = fs.lstatSync(lockPath, { bigint: true });
  if (!stat.isFile() || stat.size > 1024) return undefined;
  const content = fs.readFileSync(lockPath, 'utf8');
  let owner: Partial<MemoryLockOwner> | null;
  try {
    owner = JSON.parse(content) as Partial<MemoryLockOwner> | null;
  } catch {
    return undefined;
  }
  if (!owner || typeof owner.token !== 'string' || !owner.token.trim()
    || typeof owner.pid !== 'number' || !Number.isSafeInteger(owner.pid) || owner.pid <= 0 || owner.pid > 2_147_483_647
    || typeof owner.createdAt !== 'number' || !Number.isSafeInteger(owner.createdAt) || owner.createdAt <= 0) return undefined;
  return { owner: owner as MemoryLockOwner, stat };
}

function sameMemoryLockOwner(left: MemoryLockOwner, right: MemoryLockOwner): boolean {
  return left.token === right.token && left.pid === right.pid && left.createdAt === right.createdAt;
}

function recoverStaleMemoryLock(lockPath: string): boolean {
  try {
    const snapshot = readMemoryLockSnapshot(lockPath);
    if (!snapshot) {
      console.warn('[Memory] Invalid lock requires inspection.', { lockPath });
      return false;
    }
    const { owner } = snapshot;
    let ownerExited = false;
    try {
      process.kill(owner.pid, 0);
    } catch (error) {
      ownerExited = (error as NodeJS.ErrnoException).code === 'ESRCH';
    }
    const expired = Date.now() - owner.createdAt >= MemoryWrite.LockTimeoutMs;
    if (!ownerExited && !expired) return false;
    console.warn('[Memory] Recovering stale lock.', { lockPath, ...owner, ownerExited, expired });
    const current = readMemoryLockSnapshot(lockPath);
    if (!current || !sameMemoryLockOwner(owner, current.owner)
      || snapshot.stat.dev !== current.stat.dev || snapshot.stat.ino !== current.stat.ino) {
      console.warn('[Memory] Stale lock changed; recovery skipped.', { lockPath });
      return false;
    }
    fs.unlinkSync(lockPath);
    console.warn('[Memory] Stale lock removed; retrying acquisition once.', { lockPath, ...owner });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
    console.warn('[Memory] Stale lock recovery failed.', { lockPath }, error);
    return false;
  }
}

function acquireMemoryLock(filePath: string, lockPath: string): number {
  if (activeMemoryLocks.has(lockPath)) {
    throw new MemoryWriteConflictError(filePath, MemoryErrorCode.LockBusy);
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return fs.openSync(lockPath, 'wx', 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (attempt !== 0 || !recoverStaleMemoryLock(lockPath)) break;
    }
  }
  throw new MemoryWriteConflictError(filePath, MemoryErrorCode.LockBusy);
}

function assertActiveMemoryLock(filePath: string): void {
  const lockPath = path.resolve(filePath) + '.lock';
  const owner = activeMemoryLocks.get(lockPath);
  if (!owner) return;
  if (Date.now() - owner.createdAt >= MemoryWrite.LockTimeoutMs) {
    throw new MemoryWriteConflictError(filePath, MemoryErrorCode.LockBusy);
  }
  try {
    const snapshot = readMemoryLockSnapshot(lockPath);
    if (snapshot && sameMemoryLockOwner(owner, snapshot.owner)) return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  throw new MemoryWriteConflictError(filePath, MemoryErrorCode.LockBusy);
}

export function withMemoryFileLockSync<Result>(filePath: string, action: () => Result): Result {
  assertMemoryPathSafe(filePath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const lockPath = path.resolve(filePath) + '.lock';
  const token = crypto.randomUUID();
  const descriptor = acquireMemoryLock(filePath, lockPath);
  const owner = { token, pid: process.pid, createdAt: Date.now() };
  try {
    fs.writeFileSync(descriptor, JSON.stringify(owner));
    fs.fsyncSync(descriptor);
    activeMemoryLocks.set(lockPath, owner);
    return action();
  } finally {
    activeMemoryLocks.delete(lockPath);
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
  assertActiveMemoryLock(filePath);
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
    assertActiveMemoryLock(filePath);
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
