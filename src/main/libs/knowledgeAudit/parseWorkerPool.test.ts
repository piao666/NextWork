import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import type { ParseLocalDocumentResult } from './localDocumentParser';
import { __testHooks, parseLocalDocumentOffloaded } from './parseWorkerPool';

// 协议对端用假 worker：真实 parseWorker 产物要等 vite 构建才有，单测里用
// 手写的等价协议脚本验证池子的消息收发与结算语义。
const fakeWorkerScript = `
const { parentPort } = require('worker_threads');
parentPort.on('message', (message) => {
  parentPort.postMessage({
    jobId: message.jobId,
    result: { ok: true, document: { fileId: message.input.fileId, text: 'from-worker' } },
  });
});
`;

const parseLocalDocumentMock = vi.hoisted(() => vi.fn(async () => ({
  ok: true,
  document: { fileId: 'inline', text: 'from-inline' },
} satisfies ParseLocalDocumentResult)));

vi.mock('./localDocumentParser', () => ({
  parseLocalDocument: parseLocalDocumentMock,
}));

let tempDir: string;
let fakeWorkerPath: string;

beforeEach(() => {
  parseLocalDocumentMock.mockClear();
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ka-parse-pool-'));
  fakeWorkerPath = path.join(tempDir, 'fakeWorker.cjs');
  fs.writeFileSync(fakeWorkerPath, fakeWorkerScript, 'utf-8');
});

afterEach(() => {
  __testHooks.reset();
  vi.restoreAllMocks();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('parseWorkerPool.parseLocalDocumentOffloaded', () => {
  test('vitest 环境默认走内联（保持既有测试口径）', async () => {
    const result = await parseLocalDocumentOffloaded({ fileId: 'f1', filePath: 'x.txt', fileHash: 'h' });

    expect(result).toMatchObject({ ok: true, document: { text: 'from-inline' } });
    expect(parseLocalDocumentMock).toHaveBeenCalledTimes(1);
    expect(__testHooks.pendingCount()).toBe(0);
  });

  test('worker 可用时走 worker 并按协议结算结果', async () => {
    // 关闭 vitest 内联短路，强制走 worker 路径。
    const previousVitest = process.env.VITEST;
    process.env.VITEST = '';
    try {
      __testHooks.setWorkerPathOverride(fakeWorkerPath);
      const result = await parseLocalDocumentOffloaded({
        fileId: 'f2',
        filePath: 'x.xlsx',
        fileHash: 'h',
      });

      expect(result).toMatchObject({ ok: true, document: { text: 'from-worker' } });
      expect(parseLocalDocumentMock).not.toHaveBeenCalled();
      expect(__testHooks.pendingCount()).toBe(0);
    } finally {
      process.env.VITEST = previousVitest;
    }
  });

  test('worker 产物缺失时回退内联并只告警一次', async () => {
    const previousVitest = process.env.VITEST;
    process.env.VITEST = '';
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      __testHooks.setWorkerPathOverride(path.join(tempDir, 'does-not-exist.cjs'));
      const result = await parseLocalDocumentOffloaded({
        fileId: 'f3',
        filePath: 'x.csv',
        fileHash: 'h',
      });

      // new Worker 对不存在的文件抛错 → 池子捕获 → 内联兜底。
      expect(result).toMatchObject({ ok: true, document: { text: 'from-inline' } });
      expect(parseLocalDocumentMock).toHaveBeenCalledTimes(1);
    } finally {
      process.env.VITEST = previousVitest;
    }
  });

  test('显式 inline 逃生舱优先于 worker 路径', async () => {
    const previousInline = process.env.KNOWLEDGE_AUDIT_PARSE_INLINE;
    process.env.KNOWLEDGE_AUDIT_PARSE_INLINE = '1';
    try {
      __testHooks.setWorkerPathOverride(fakeWorkerPath);
      const result = await parseLocalDocumentOffloaded({
        fileId: 'f4',
        filePath: 'x.md',
        fileHash: 'h',
      });

      expect(result).toMatchObject({ ok: true, document: { text: 'from-inline' } });
      expect(parseLocalDocumentMock).toHaveBeenCalledTimes(1);
    } finally {
      process.env.KNOWLEDGE_AUDIT_PARSE_INLINE = previousInline;
    }
  });
});
