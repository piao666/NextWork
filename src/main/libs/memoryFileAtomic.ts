/**
 * MEMORY.md / bootstrap 文件的加锁与原子写。
 *
 * 为什么需要这一层（`memory_fix.md` 阶段一 #1）：
 * `openclawMemoryFile.ts` 过去是 9 处裸 `fs.writeFileSync`。设置页的增删改、
 * 一次性的 SQLite 迁移、以及引擎侧 dreaming / short-term promotion 整理
 * 可以并发写到同一个 `MEMORY.md`。裸写的结果是**后写的静默覆盖先写的**——
 * 用户刚存的一条记忆会凭空消失，且没有任何报错。
 *
 * 三层防护（缺一不可，见 `memory_fix.md` §7.2）：
 * - **进程内**：`withMemoryFileLockSync` 的 `${filePath}.lock` 侧车文件让同一
 *   进程里的并发调用串行化。
 * - **跨进程**：侧车文件本身是跨进程可见的；引擎侧写入若发生在我们的
 *   read→rename 窗口内，由 `expectedHash` 复核拦下（见下）。
 * - **磁盘**：临时文件 + `fsync` + `rename`，避免崩溃/断电留下半截文件。
 *
 * 关于跨进程的边界（必须写清楚，否则后来者会误以为锁已经全覆盖）：
 * 引擎的 `withMemoryWorkspaceLock` 走的是 SQLite plugin-state 键值存储，
 * 不是文件锁；`src/main` 也无法在运行时 import `openclaw/plugin-sdk/*`
 * （`openclaw/` 只是源码树，主进程加载的是 `vendor/openclaw-runtime`）。
 * 因此侧车文件**不会**和引擎那把锁互斥。真正兜住「引擎在这期间改了文件」
 * 的是 `expectedHash` 复核：内容对不上就抛 `MemoryWriteConflictError`，
 * 而不是把对方的写入覆盖掉。宁可让这一次操作失败并让用户重试，也不能
 * 静默丢数据。
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const TAG = '[Memory File Lock]';

/** 侧车锁等待上限：超过就放弃本次写入（返回冲突），绝不无限阻塞主进程。 */
const LOCK_ACQUIRE_TIMEOUT_MS = 10_000;
/** 侧车文件被视为「陈旧」的年龄：持有者可能已崩溃且 PID 被回收。 */
const LOCK_STALE_MS = 60_000;
/** 首次重试间隔，随后指数退避到 `LOCK_RETRY_MAX_DELAY_MS`。 */
const LOCK_RETRY_BASE_DELAY_MS = 20;
const LOCK_RETRY_MAX_DELAY_MS = 200;

/** 写入期间文件被其他人改动。调用方应提示用户重试，而不是覆盖。 */
export class MemoryWriteConflictError extends Error {
  constructor(
    readonly filePath: string,
    readonly reason: 'content-changed' | 'lock-timeout',
  ) {
    super(
      reason === 'lock-timeout'
        ? `Timed out waiting for the memory file lock at ${filePath}.lock`
        : `Memory file changed while writing: ${filePath}`,
    );
    this.name = 'MemoryWriteConflictError';
  }
}

/** 用于 `expectedHash` 复核的内容指纹（sha256 十六进制）。 */
export function hashMemoryFileContent(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

/** 读到不存在/不可读的文件时按空串处理（首次写入是正常路径）。 */
function readFileOrEmpty(filePath: string): string {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return '';
  }
}

/**
 * 同步等待 `ms` 毫秒。
 *
 * 用 `Atomics.wait` 而不是 `await new Promise(setTimeout)`：本模块的写入
 * 入口（`addMemoryEntry` 等）是同步函数，且被 `openclawConfigSync.sync()`
 * 这条纯同步链路调用，不能为了等锁把它们改成 async。
 * 仓库里 `openclawConfigSync.atomicWriteFile` 已有同样的取舍。
 */
function sleepSync(ms: number): void {
  if (ms <= 0) return;
  const shared = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(shared, 0, 0, ms);
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // ESRCH = 进程不存在；EPERM 等说明进程还在（只是没权限），按存活处理。
    return (error as NodeJS.ErrnoException)?.code !== 'ESRCH';
  }
}

interface LockSidecarPayload {
  pid: number;
  createdAt: string;
}

/**
 * 侧车是否可以被回收：持有者进程已死，或文件年龄超过 `LOCK_STALE_MS`
 * （覆盖「PID 已被系统回收给别的进程」这种误判存活的情况）。
 *
 * 载荷不是合法 JSON 时（例如被别的工具写坏），按「年龄」判定，
 * 这样坏锁不会把写入永久卡死。
 */
function isLockSidecarStale(lockPath: string): boolean {
  let raw: string;
  let mtimeMs: number;
  try {
    raw = fs.readFileSync(lockPath, 'utf8');
    mtimeMs = fs.statSync(lockPath).mtimeMs;
  } catch {
    // 读不到就当陈旧：让下一次循环重试获取。
    return true;
  }

  if (Date.now() - mtimeMs > LOCK_STALE_MS) return true;

  try {
    const payload = JSON.parse(raw) as LockSidecarPayload;
    if (typeof payload?.pid === 'number' && Number.isInteger(payload.pid) && payload.pid > 0) {
      return !isProcessAlive(payload.pid);
    }
  } catch {
    // 落到下面的「按年龄」分支。
  }
  return Date.now() - mtimeMs > LOCK_STALE_MS;
}

/**
 * 持有 `${filePath}.lock` 侧车锁执行 `task`。
 *
 * 同步实现（见 `sleepSync` 的理由）。获取不到锁时抛
 * `MemoryWriteConflictError(reason: 'lock-timeout')`，调用方据此返回
 * 「文件忙，请重试」，而不是静默覆盖。
 */
export function withMemoryFileLockSync<T>(filePath: string, task: () => T): T {
  const lockPath = `${filePath}.lock`;
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });

  const payload: LockSidecarPayload = { pid: process.pid, createdAt: new Date().toISOString() };
  const startedAt = Date.now();
  let delay = LOCK_RETRY_BASE_DELAY_MS;

  for (;;) {
    try {
      // `wx` = 独占创建：文件已存在就 EEXIST，这是锁的全部机制。
      fs.writeFileSync(lockPath, JSON.stringify(payload), { flag: 'wx' });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') throw error;
    }

    if (isLockSidecarStale(lockPath)) {
      // 先删再重试。删除本身可能失败（另一个等待者刚抢到），失败就继续等。
      try {
        fs.unlinkSync(lockPath);
        console.warn(`${TAG} reclaimed stale lock: ${lockPath}`);
      } catch {
        // 忽略：下一轮循环会重新判断。
      }
      continue;
    }

    if (Date.now() - startedAt >= LOCK_ACQUIRE_TIMEOUT_MS) {
      throw new MemoryWriteConflictError(filePath, 'lock-timeout');
    }
    sleepSync(delay);
    delay = Math.min(delay * 2, LOCK_RETRY_MAX_DELAY_MS);
  }

  try {
    return task();
  } finally {
    try {
      fs.rmSync(lockPath, { force: true });
    } catch (error) {
      console.warn(
        `${TAG} failed to release lock ${lockPath}:`,
        error instanceof Error ? error.message : error,
      );
    }
  }
}

/**
 * 原子写：临时文件 + `fsync` + `rename`。
 *
 * 传了 `expectedHash` 时做写入前的 compare-and-swap：磁盘上的当前内容与
 * 调用方读到的内容不一致（引擎在窗口内改了文件），抛
 * `MemoryWriteConflictError(reason: 'content-changed')`。
 *
 * **必须在 `withMemoryFileLockSync` 内部调用**，否则两次并发调用都会
 * 通过哈希复核（各自读到的是对方写之前的状态）而在 rename 上互相覆盖。
 */
export function writeMemoryFileAtomicSync(
  filePath: string,
  content: string,
  options: { expectedHash?: string } = {},
): void {
  if (
    options.expectedHash !== undefined &&
    hashMemoryFileContent(readFileOrEmpty(filePath)) !== options.expectedHash
  ) {
    throw new MemoryWriteConflictError(filePath, 'content-changed');
  }

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;

  let fd: number | undefined;
  try {
    fd = fs.openSync(tmpPath, 'w');
    fs.writeFileSync(fd, content, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;

    // rename 前的最后一道复核：捕获「tmp 写完之后、rename 之前」的改动。
    if (
      options.expectedHash !== undefined &&
      hashMemoryFileContent(readFileOrEmpty(filePath)) !== options.expectedHash
    ) {
      throw new MemoryWriteConflictError(filePath, 'content-changed');
    }

    fs.renameSync(tmpPath, filePath);
  } catch (error) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // 忽略：主错误更重要。
      }
    }
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // 忽略：临时文件残留不影响正确性，下次同毫秒不会重名。
    }
    throw error;
  }
}
