import { type ChildProcess, fork as nodeFork, type ForkOptions } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import type { EvidenceParseResult } from './parseAdapter';
import { PARSE_LIMITS } from './parseLimits';

/** 子进程入口标记（不能靠 process.send 判断：Vitest forks pool 也有 process.send）。 */
export const PARSE_WORKER_ENV = 'OFFICE_REQUIREMENTS_PARSE_WORKER';
/** 强制关闭/开启隔离的调试开关（默认按环境自动选择）。 */
export const PARSE_ISOLATED_ENV = 'OFFICE_REQUIREMENTS_PARSE_ISOLATED';
export const PARSE_INLINE_ENV = 'OFFICE_REQUIREMENTS_PARSE_INLINE';

/** 子进程 V8 老生代上限：输入上限 150MB + 16MB 文本，解析峰值需要留余量。 */
export const PARSE_WORKER_MAX_OLD_SPACE_MB = 384;

export type IsolatedParseKind = 'docx' | 'pdf';

export interface IsolatedParseRequest {
  kind: IsolatedParseKind;
  buffer: Uint8Array;
  fileName: string;
  filePath: string;
  entryLimit?: number;
  maxPages?: number;
}

export interface IsolatedParseWireError {
  name?: string;
  message: string;
  code?: string;
  kind?: string;
}

export type IsolatedParseWireResponse =
  | { ok: true; result: EvidenceParseResult }
  | { ok: false; error: IsolatedParseWireError };

export interface IsolatedParseDeps {
  /** 测试注入：child_process.fork。 */
  fork?: typeof nodeFork;
  /** 测试注入：worker 入口路径。 */
  workerPath?: string;
  /** 测试注入：子进程可执行文件（默认 process.execPath）。 */
  execPath?: string;
  /** 测试注入：看门狗时长（默认 PARSE_LIMITS.timeoutMs）。 */
  timeoutMs?: number;
  /** 测试注入：是否启用隔离开关。 */
  isolationEnabled?: () => boolean;
}

function resolveWorkerPath(deps: IsolatedParseDeps): string | null {
  if (deps.workerPath) return deps.workerPath;
  const candidates = [
    path.join(__dirname, 'parseWorkerEntry.js'),
    path.join(__dirname, 'parseWorkerEntry.ts'),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // 忽略探测错误，继续尝试下一个候选路径
    }
  }
  return null;
}

export function isParseIsolationEnabled(deps: IsolatedParseDeps = {}): boolean {
  if (deps.isolationEnabled) return deps.isolationEnabled();
  const forced = process.env[PARSE_ISOLATED_ENV];
  if (forced === '1') return true;
  if (forced === '0') return false;
  if (process.env[PARSE_INLINE_ENV] === '1') return false;
  // 子进程内部（解析入口被误触发）必须回退内联，避免递归 spawn。
  if (process.env[PARSE_WORKER_ENV] === '1') return false;
  // Vitest 没有编译产物，且测试需要直接断言内联解析行为。
  if (process.env.VITEST) return false;
  return resolveWorkerPath(deps) !== null;
}

function buildWorkerEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ELECTRON_RUN_AS_NODE: '1' };
  // 只传递运行所需的最小环境变量；不把 API key / token 等密钥带进子进程。
  const allowList = [
    'PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'SystemRoot', 'windir',
    'LANG', 'LC_ALL', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA',
    'XDG_CACHE_HOME', 'XDG_CONFIG_HOME',
  ];
  for (const key of allowList) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  env[PARSE_WORKER_ENV] = '1';
  return env;
}

function reviveWorkerError(wire: IsolatedParseWireError | undefined): Error {
  const error = new Error(wire?.message || '解析子进程失败');
  if (wire?.name) error.name = wire.name;
  if (wire?.code) (error as Error & { code?: string }).code = wire.code;
  if (wire?.kind) (error as Error & { kind?: string }).kind = wire.kind;
  return error;
}

export function serializeParseError(error: unknown): IsolatedParseWireError {
  if (error instanceof Error) {
    const extra = error as Error & { code?: unknown; kind?: unknown };
    return {
      name: error.name,
      message: error.message,
      code: typeof extra.code === 'string' ? extra.code : undefined,
      kind: typeof extra.kind === 'string' ? extra.kind : undefined,
    };
  }
  return { message: String(error) };
}

function isWireResponse(value: unknown): value is IsolatedParseWireResponse {
  if (!value || typeof value !== 'object') return false;
  const record = value as { ok?: unknown };
  return record.ok === true || record.ok === false;
}

/**
 * 把一次证据解析放到按需 spawn 的子进程中执行；子进程负责内存/时间边界，
 * 主进程只接收结果（超时/崩溃/内存不足不会拖垮主进程）。
 */
export async function parseEvidenceIsolated<T extends EvidenceParseResult>(
  request: Omit<IsolatedParseRequest, 'buffer'> & { buffer: Buffer },
  inline: () => Promise<T>,
  deps: IsolatedParseDeps = {},
): Promise<T> {
  if (!isParseIsolationEnabled(deps)) return inline();
  const workerPath = resolveWorkerPath(deps);
  if (!workerPath) return inline();
  // 超大输入直接走内联的预算失败分支，无需把整个文件复制进子进程。
  if (request.buffer.byteLength > PARSE_LIMITS.maxInputBytes) return inline();

  const forkFn = deps.fork ?? nodeFork;
  const execPath = deps.execPath ?? process.execPath;
  const timeoutMs = deps.timeoutMs ?? PARSE_LIMITS.timeoutMs;
  const forkOptions: ForkOptions & { windowsHide: boolean } = {
    execPath,
    execArgv: [`--max-old-space-size=${PARSE_WORKER_MAX_OLD_SPACE_MB}`],
    env: buildWorkerEnv(),
    serialization: 'advanced',
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  };

  return await new Promise<T>((resolve, reject) => {
    let settled = false;
    let child: ChildProcess | undefined;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child?.kill('SIGKILL');
      } catch {
        // 子进程可能已退出
      }
      const error = new Error(`解析子进程超时（${Math.round(timeoutMs / 1000)} 秒），已终止`);
      error.name = 'TimeoutError';
      reject(error);
    }, timeoutMs);
    const finish = (): boolean => {
      if (settled) return false;
      settled = true;
      clearTimeout(timer);
      return true;
    };
    try {
      child = forkFn(workerPath, [], forkOptions);
    } catch (error) {
      finish();
      reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    child.on('message', (raw: unknown) => {
      if (!isWireResponse(raw)) return;
      if (!finish()) return;
      if ('result' in raw) {
        resolve(raw.result as T);
      } else {
        reject(reviveWorkerError(raw.error));
      }
    });
    child.on('error', (error: Error) => {
      if (!finish()) return;
      reject(error);
    });
    child.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
      if (!finish()) return;
      const detail = `code=${code ?? 'null'}, signal=${signal ?? 'null'}`;
      reject(new Error(`解析子进程异常退出（${detail}；可能是内存不足）`));
    });
    const payload: IsolatedParseRequest = {
      ...request,
      buffer: new Uint8Array(request.buffer.buffer, request.buffer.byteOffset, request.buffer.byteLength),
    };
    child.send(payload, (error: Error | null) => {
      if (!error) return;
      if (!finish()) return;
      try {
        child?.kill('SIGKILL');
      } catch {
        // 子进程可能已退出
      }
      reject(error);
    });
  });
}
