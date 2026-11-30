/**
 * 知识审计文档解析 worker 入口（2026-11-24 主进程冻死案治本）。
 *
 * 背景：解析阶段（XLSX.read / sheet_to_json / cheerio.load / CSV 全量 split /
 * DOCX XML 扫描）全是同步 CPU 活，此前在主进程里跑——一个 10MB 表格就能把
 * event loop 冻住 107s+（Windows「未响应」弹窗、ws 1006、全进程日志静默）。
 * 本文件是 worker_threads 入口：解析在独立线程执行，主进程只收结果。
 *
 * 协议（parseWorkerPool.ts 为对端）：
 * - 主进程 → worker：{ jobId, input: ParseLocalDocumentInput }
 * - worker → 主进程：{ jobId, result: ParseLocalDocumentResult }
 *
 * 本文件必须是**自包含入口**（vite.config.ts 里独立 entry）：localDocumentParser
 * 及其依赖（xlsx / cheerio / jszip / pdfjs）会被内联进同产物，运行时无需
 * node_modules 解析（pdfjs 资产目录解析失败时 localDocumentParser 自有降级）。
 */

import { parentPort } from 'worker_threads';

import { KnowledgeAuditErrorCode } from '../../../shared/knowledgeAudit/constants';
import {
  type ParseLocalDocumentInput,
  type ParseLocalDocumentResult,
  parseLocalDocument,
} from './localDocumentParser';

interface ParseWorkerRequest {
  jobId: string;
  input: ParseLocalDocumentInput;
}

interface ParseWorkerResponse {
  jobId: string;
  result: ParseLocalDocumentResult;
}

const port = parentPort;

if (port) {
  port.on('message', (message: ParseWorkerRequest) => {
    void parseLocalDocument(message.input)
      .then((result) => {
        const response: ParseWorkerResponse = { jobId: message.jobId, result };
        port.postMessage(response);
      })
      .catch((error: unknown) => {
        // parseLocalDocument 自身不抛（catch 后返回 ok:false），这里只是兜底：
        // worker 侧任何意外都要回包，否则主进程侧该 jobId 会挂到超时。
        const message2 = error instanceof Error ? error.message : String(error);
        const response: ParseWorkerResponse = {
          jobId: message.jobId,
          result: {
            ok: false,
            code: KnowledgeAuditErrorCode.ParseFailed,
            message: `解析 worker 内部异常: ${message2}`,
          },
        };
        port.postMessage(response);
      });
  });
}
