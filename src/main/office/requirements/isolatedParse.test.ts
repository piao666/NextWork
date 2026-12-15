import { EventEmitter } from 'node:events';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  EvidenceFormat,
  SourceDocumentRole,
  SourceReadStatus,
} from '../../../shared/office/requirements/constants';
import {
  type IsolatedParseDeps,
  type IsolatedParseRequest,
  PARSE_INLINE_ENV,
  PARSE_ISOLATED_ENV,
  PARSE_WORKER_ENV,
  PARSE_WORKER_MAX_OLD_SPACE_MB,
  parseEvidenceIsolated,
  serializeParseError,
} from './isolatedParse';
import type { EvidenceParseResult } from './parseAdapter';

const sampleResult: EvidenceParseResult = {
  document: {
    id: '', fileName: 'a.pdf', path: '/tmp/a.pdf', contentHash: 'sha256:x',
    role: SourceDocumentRole.Unknown,
    format: EvidenceFormat.Pdf,
    readStatus: SourceReadStatus.Failed,
    readFailureReason: '失败',
  },
  blocks: [],
  coverage: { sourceId: '', blocksTotal: 0 },
};

const ENV_KEYS = [PARSE_ISOLATED_ENV, PARSE_INLINE_ENV, PARSE_WORKER_ENV, 'TEST_SECRET_TOKEN'];
let savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  savedEnv = {};
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

class FakeChild extends EventEmitter {
  public readonly sent: IsolatedParseRequest[] = [];
  public killed: Array<NodeJS.Signals | number | undefined> = [];
  public exitCode: number | null = null;
  public signalCode: NodeJS.Signals | null = null;
  send(message: IsolatedParseRequest, callback?: (error: Error | null) => void): boolean {
    this.sent.push(message);
    callback?.(null);
    return true;
  }
  kill(signal?: NodeJS.Signals | number): boolean {
    this.killed.push(signal);
    return true;
  }
}

function makeDeps(child: FakeChild, overrides: Partial<IsolatedParseDeps> = {}): IsolatedParseDeps {
  const env = process.env as Record<string, string | undefined>;
  env[PARSE_ISOLATED_ENV] = '1';
  delete env[PARSE_INLINE_ENV];
  delete env[PARSE_WORKER_ENV];
  return {
    fork: vi.fn(() => { queueMicrotask(() => child.emit('message', { ok: true, result: sampleResult })); return child as never; }) as never,
    workerPath: '/fake/parseWorkerEntry.js',
    timeoutMs: 1000,
    ...overrides,
  };
}

function baseRequest() {
  return { kind: 'pdf' as const, buffer: Buffer.from('PDFDATA'), fileName: 'a.pdf', filePath: '/tmp/a.pdf' };
}

describe('parseEvidenceIsolated', () => {
  test('isolation disabled falls back inline without forking', async () => {
    const fork = vi.fn();
    const inline = vi.fn(async () => sampleResult);
    const result = await parseEvidenceIsolated(baseRequest(), inline, { fork: fork as never, workerPath: '/x.js', isolationEnabled: () => false });
    expect(result).toBe(sampleResult);
    expect(inline).toHaveBeenCalledTimes(1);
    expect(fork).not.toHaveBeenCalled();
  });

  test('forks on demand, strips secrets, passes buffer and returns child result', async () => {
    process.env.TEST_SECRET_TOKEN = 'secret-value';
    const child = new FakeChild();
    const fork = vi.fn((..._args: unknown[]) => {
      queueMicrotask(() => child.emit('message', { ok: true, result: sampleResult }));
      return child as never;
    });
    const deps = makeDeps(child, { fork: fork as never, timeoutMs: 1000 });
    const result = await parseEvidenceIsolated(baseRequest(), async () => sampleResult, deps);
    expect(result).toEqual(sampleResult);
    expect(fork).toHaveBeenCalledTimes(1);
    const args = fork.mock.calls[0] as unknown[];
    expect(args[0]).toBe('/fake/parseWorkerEntry.js');
    const options = args[2] as { execArgv: string[]; env: Record<string, string>; stdio: unknown[]; serialization: string };
    expect(options.execArgv).toEqual([`--max-old-space-size=${PARSE_WORKER_MAX_OLD_SPACE_MB}`]);
    expect(options.env[PARSE_WORKER_ENV]).toBe('1');
    expect(options.env.ELECTRON_RUN_AS_NODE).toBe('1');
    expect(options.env.TEST_SECRET_TOKEN).toBeUndefined();
    expect(options.serialization).toBe('advanced');
    expect(options.stdio).toEqual(['ignore', 'ignore', 'ignore', 'ipc']);
    expect(child.sent).toHaveLength(1);
    expect(child.sent[0].kind).toBe('pdf');
    expect(Buffer.from(child.sent[0].buffer).toString()).toBe('PDFDATA');
  });

  test('oversized input goes inline instead of copying into child', async () => {
    const child = new FakeChild();
    const fork = vi.fn();
    const inline = vi.fn(async () => sampleResult);
    const huge = Buffer.alloc(150 * 1024 * 1024 + 1);
    const result = await parseEvidenceIsolated({ ...baseRequest(), buffer: huge }, inline, makeDeps(child, { fork: fork as never }));
    expect(result).toBe(sampleResult);
    expect(inline).toHaveBeenCalledTimes(1);
    expect(fork).not.toHaveBeenCalled();
  });

  test('timeout kills child and rejects TimeoutError', async () => {
    const child = new FakeChild();
    const fork = vi.fn(() => child as never);
    await expect(parseEvidenceIsolated(baseRequest(), async () => sampleResult, makeDeps(child, { fork: fork as never, timeoutMs: 10 })))
      .rejects.toMatchObject({ name: 'TimeoutError' });
    expect(child.killed).toEqual(['SIGKILL']);
  });

  test('child crash rejects with retryable process error', async () => {
    const child = new FakeChild();
    const fork = vi.fn(() => { queueMicrotask(() => child.emit('exit', 134, null)); return child as never; });
    await expect(parseEvidenceIsolated(baseRequest(), async () => sampleResult, makeDeps(child, { fork: fork as never })))
      .rejects.toThrow('解析子进程异常退出（code=134, signal=null；可能是内存不足）');
  });

  test('worker error preserves name/code/kind for retryable classification', async () => {
    const child = new FakeChild();
    const fork = vi.fn(() => { queueMicrotask(() => child.emit('message', { ok: false, error: { name: 'UnknownErrorException', message: 'bad', code: 'E1', kind: 'extraction.failed' } })); return child as never; });
    await expect(parseEvidenceIsolated(baseRequest(), async () => sampleResult, makeDeps(child, { fork: fork as never })))
      .rejects.toMatchObject({ name: 'UnknownErrorException', message: 'bad', code: 'E1', kind: 'extraction.failed' });
  });

  test('serializeParseError captures non-Error values', () => {
    expect(serializeParseError('boom')).toEqual({ message: 'boom' });
    expect(serializeParseError(Object.assign(new Error('x'), { code: 'C', kind: 'K' }))).toEqual({ name: 'Error', message: 'x', code: 'C', kind: 'K' });
  });
});
