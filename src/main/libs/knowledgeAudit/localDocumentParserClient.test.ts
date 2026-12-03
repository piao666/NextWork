import { fork as nodeFork } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  KnowledgeAuditErrorCode,
  type LocalParsedDocument,
} from '../../../shared/knowledgeAudit/constants';
import type { ParseLocalDocumentInput } from './localDocumentParser';
import {
  createLocalDocumentParserClient,
  disposeLocalDocumentParserWorker,
  type LocalDocumentParserClientOptions,
  parseLocalDocumentInWorker,
} from './localDocumentParserClient';

// 模块单例（`parseLocalDocumentInWorker`）用真实的 `fork`：这里整体 mock 掉，
// 只保留其余导出，用于断言 dispose 后不再 fork。
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, fork: vi.fn() };
});

const nodeForkMock = vi.mocked(nodeFork);

/** `child_process.fork` 的最小替身：EventEmitter + send/kill。 */
class FakeChildProcess extends EventEmitter {
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  send = vi.fn();
  kill = vi.fn((signal?: NodeJS.Signals | number) => {
    this.signalCode = typeof signal === 'string' ? signal : null;
    return true;
  });
}

const parsedDocument = (fileId: string): LocalParsedDocument => ({
  fileId,
  filePath: `/tmp/${fileId}.txt`,
  fileName: `${fileId}.txt`,
  fileHash: `hash-${fileId}`,
  extension: 'txt',
  mimeType: 'text/plain',
  text: 'sample',
  sections: [],
  tables: [],
  parseCoverage: 1,
  warnings: [],
});

describe('localDocumentParserClient', () => {
  let tempDir: string;
  let children: FakeChildProcess[];
  let fork: ReturnType<typeof vi.fn>;

  const input = (fileId: string, filePath = `/tmp/${fileId}.txt`): ParseLocalDocumentInput => ({
    fileId,
    filePath,
    fileHash: `hash-${fileId}`,
  });

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ka-parser-client-'));
    children = [];
    fork = vi.fn(() => {
      const child = new FakeChildProcess();
      children.push(child);
      return child;
    });
    // 子进程退出 / fork 失败路径会打 error 日志：测试里静音，保持输出干净。
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const createClient = (
    overrides: Partial<LocalDocumentParserClientOptions> = {},
  ) => createLocalDocumentParserClient({
    fork: fork as unknown as LocalDocumentParserClientOptions['fork'],
    isWorkerAvailable: () => true,
    ...overrides,
  });

  test('falls back to synchronous parsing when the worker is unavailable', async () => {
    const filePath = path.join(tempDir, 'notes.txt');
    fs.writeFileSync(filePath, '生产环境接口超时时间为60秒。');
    const client = createClient({ isWorkerAvailable: () => false });

    const result = await client.parse(input('f1', filePath));

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.document.fileName).toBe('notes.txt');
    expect(fork).not.toHaveBeenCalled();
  });

  test('serializes parses: a queued request is not dispatched until the active one replies', async () => {
    const client = createClient({ timeoutMs: 60_000 });

    const first = client.parse(input('a'));
    const second = client.parse(input('b'));

    expect(fork).toHaveBeenCalledTimes(1);
    const child = children[0];
    expect(child.send).toHaveBeenCalledTimes(1);
    expect(child.send.mock.calls[0][0]).toMatchObject({ id: 1 });

    child.emit('message', { id: 1, result: parsedDocument('a') });
    await expect(first).resolves.toMatchObject({ ok: true });

    expect(child.send).toHaveBeenCalledTimes(2);
    expect(child.send.mock.calls[1][0]).toMatchObject({ id: 2 });

    child.emit('message', { id: 2, result: parsedDocument('b') });
    await expect(second).resolves.toMatchObject({ ok: true });
  });

  test('watchdog resolves the running request with parse_timeout and kills the worker', async () => {
    vi.useFakeTimers();
    const client = createClient({ timeoutMs: 1_000 });

    const pending = client.parse(input('slow'));
    const child = children[0];

    vi.advanceTimersByTime(1_000);

    await expect(pending).resolves.toEqual({
      ok: false,
      code: KnowledgeAuditErrorCode.ParseTimeout,
      message: '解析超时',
    });
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
  });

  test('a synchronous fork failure resolves parse_failed and still drains the queue', async () => {
    let attempts = 0;
    fork.mockImplementation(() => {
      attempts += 1;
      if (attempts === 1) throw new Error('spawn failed');
      const child = new FakeChildProcess();
      children.push(child);
      return child;
    });

    const client = createClient({ timeoutMs: 60_000 });
    const first = client.parse(input('a'));
    const second = client.parse(input('b'));

    await expect(first).resolves.toMatchObject({
      ok: false,
      code: KnowledgeAuditErrorCode.ParseFailed,
      message: 'spawn failed',
    });

    expect(fork).toHaveBeenCalledTimes(2);
    const child = children[0];
    expect(child.send).toHaveBeenCalledTimes(1);
    expect(child.send.mock.calls[0][0]).toMatchObject({ id: 2 });

    child.emit('message', { id: 2, result: parsedDocument('b') });
    await expect(second).resolves.toMatchObject({ ok: true });
  });

  test('a synchronous send failure resolves parse_failed and kills the child', async () => {
    fork.mockImplementation(() => {
      const child = new FakeChildProcess();
      child.send.mockImplementation(() => {
        throw new Error('channel closed');
      });
      children.push(child);
      return child;
    });

    const client = createClient({ timeoutMs: 60_000 });
    const pending = client.parse(input('a'));

    await expect(pending).resolves.toMatchObject({
      ok: false,
      code: KnowledgeAuditErrorCode.ParseFailed,
      message: 'channel closed',
    });
    expect(children[0].kill).toHaveBeenCalledWith('SIGKILL');
  });

  test('a stale response from a previous, timed-out request is ignored', async () => {
    vi.useFakeTimers();
    const client = createClient({ timeoutMs: 1_000 });

    const slow = client.parse(input('slow'));
    const slowChild = children[0];
    vi.advanceTimersByTime(1_000);
    await expect(slow).resolves.toEqual({
      ok: false,
      code: KnowledgeAuditErrorCode.ParseTimeout,
      message: '解析超时',
    });
    // 模拟 SIGKILL 触发 close，worker 被置空。
    slowChild.emit('close', null, 'SIGKILL');

    const next = client.parse(input('next'));
    const nextChild = children[1];
    expect(nextChild.send).toHaveBeenCalledTimes(1);
    expect(nextChild.send.mock.calls[0][0]).toMatchObject({ id: 2 });

    let nextSettled = false;
    void next.then(() => {
      nextSettled = true;
    });
    // 旧 worker 迟到的 id=1 响应必须被忽略。
    slowChild.emit('message', { id: 1, result: parsedDocument('slow') });
    await Promise.resolve();
    expect(nextSettled).toBe(false);

    nextChild.emit('message', { id: 2, result: parsedDocument('next') });
    await expect(next).resolves.toMatchObject({ ok: true });
  });

  test('worker close fails the active request but re-dispatches the queued one on a new worker', async () => {
    const client = createClient({ timeoutMs: 60_000 });

    const active = client.parse(input('a'));
    const queued = client.parse(input('b'));
    const deadChild = children[0];

    deadChild.exitCode = 1;
    deadChild.emit('close', 1, null);

    await expect(active).resolves.toMatchObject({
      ok: false,
      code: KnowledgeAuditErrorCode.ParseFailed,
    });

    // 排队请求被重新派发到新 worker（不连坐失败）。
    expect(fork).toHaveBeenCalledTimes(2);
    const newChild = children[1];
    expect(newChild.send).toHaveBeenCalledTimes(1);
    expect(newChild.send.mock.calls[0][0]).toMatchObject({ id: 2 });

    newChild.emit('message', { id: 2, result: parsedDocument('b') });
    await expect(queued).resolves.toMatchObject({ ok: true });
  });

  test('dispose kills the worker but does not settle pending requests', async () => {
    const client = createClient({ timeoutMs: 60_000 });

    const active = client.parse(input('a'));
    const queued = client.parse(input('b'));
    const child = children[0];

    client.dispose();

    let activeSettled = false;
    let queuedSettled = false;
    void active.then(() => {
      activeSettled = true;
    });
    void queued.then(() => {
      queuedSettled = true;
    });
    await Promise.resolve();
    await Promise.resolve();

    // 退出期间任务必须保持 parsing（重启后续跑），不要被落成 Failed。
    expect(activeSettled).toBe(false);
    expect(queuedSettled).toBe(false);
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
  });

  test('double dispose is a no-op', () => {
    const client = createClient({ timeoutMs: 60_000 });
    client.parse(input('a'));
    const child = children[0];

    client.dispose();
    client.dispose();

    expect(fork).toHaveBeenCalledTimes(1);
    expect(child.kill).toHaveBeenCalledTimes(1);
  });

  test('worker error settles the active request as parse_failed and re-dispatches the queue', async () => {
    const client = createClient({ timeoutMs: 60_000 });

    const active = client.parse(input('a'));
    const queued = client.parse(input('b'));
    const deadChild = children[0];

    deadChild.emit('error', new Error('spawn failed'));

    await expect(active).resolves.toMatchObject({
      ok: false,
      code: KnowledgeAuditErrorCode.ParseFailed,
    });

    // worker 被置空：排队请求重新派发到新 worker。
    expect(fork).toHaveBeenCalledTimes(2);
    const newChild = children[1];
    expect(newChild.send).toHaveBeenCalledTimes(1);
    expect(newChild.send.mock.calls[0][0]).toMatchObject({ id: 2 });

    newChild.emit('message', { id: 2, result: parsedDocument('b') });
    await expect(queued).resolves.toMatchObject({ ok: true });
  });

  test('parse after dispose returns the closed result before checking worker availability', async () => {
    const client = createClient({ isWorkerAvailable: () => false });
    client.dispose();

    const result = await client.parse(input('a'));

    expect(result).toEqual({
      ok: false,
      code: KnowledgeAuditErrorCode.ParseFailed,
      message: '本地文档解析子进程已关闭',
    });
    // 已关闭的客户端绝不回退同步解析（否则 /tmp/a.txt 会走 file_missing）。
    expect(fork).not.toHaveBeenCalled();
  });

  test('parseLocalDocumentInWorker rejects after dispose without forking', async () => {
    // 从未创建过客户端：dispose 也必须标记为已关闭。
    disposeLocalDocumentParserWorker();

    const result = await parseLocalDocumentInWorker({
      fileId: 'f1',
      filePath: '/tmp/f1.txt',
      fileHash: 'h1',
    });

    expect(result).toEqual({
      ok: false,
      code: KnowledgeAuditErrorCode.ParseFailed,
      message: '本地文档解析子进程已关闭',
    });
    expect(nodeForkMock).not.toHaveBeenCalled();
  });
});
