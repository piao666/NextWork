/**
 * 知识审计解析 worker 池（2026-11-24 主进程冻死案治本，主进程侧对端）。
 *
 * 职责：
 * - 把 `parseLocalDocument` 的执行搬到 worker_threads（parseWorker.ts），
 *   主进程 event loop 不再被同步解析冻住；
 * - 单 worker 串行消化解析任务（解析是 CPU 密集，多 worker 只会互相抢核并
 *   放大内存；提取阶段仍由协调器的 mapLimit(4) 在主进程并发跑网络等待）；
 * - 5 分钟硬超时：解析卡死时 terminate worker、在途任务按 ParseFailed 落库、
 *   worker 惰性重建；
 * - 兜底：worker 产物找不到 / 启动或运行中失败 / 显式 inline 开关 → 回退到
 *   主进程内联解析（即旧行为），并打 warn 便于真机取证。
 *
 * 逃生舱：
 * - KNOWLEDGE_AUDIT_PARSE_INLINE=1 → 强制内联（线上应急开关）；
 * - vitest 环境默认内联（测试不依赖 dist-electron 产物，保持确定性）。
 */

import fs from 'fs';
import path from 'path';
import { Worker } from 'worker_threads';

import { KnowledgeAuditErrorCode } from '../../../shared/knowledgeAudit/constants';
import {
  parseLocalDocument,
  type ParseLocalDocumentInput,
  type ParseLocalDocumentResult,
} from './localDocumentParser';

const PARSE_WORKER_TIMEOUT_MS = 5 * 60 * 1000;
/** worker 空闲多久后自动退出（省内存；下一次解析再懒启）。 */
const PARSE_WORKER_IDLE_SHUTDOWN_MS = 10 * 60 * 1000;

interface ParseWorkerRequest {
  jobId: string;
  input: ParseLocalDocumentInput;
}

interface ParseWorkerResponse {
  jobId: string;
  result: ParseLocalDocumentResult;
}

interface PendingJob {
  input: ParseLocalDocumentInput;
  filePathForLog: string;
  resolve: (result: ParseLocalDocumentResult) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** 测试/应急注入用；生产走 __dirname 候选探测。 */
let workerPathOverride: string | null = null;

/** 单例 worker 句柄 + 在途任务表。 */
let activeWorker: Worker | null = null;
let workerBrokenLogged = false;
let workerIdleTimer: ReturnType<typeof setTimeout> | null = null;
const pendingByJobId = new Map<string, PendingJob>();
/** jobId → 提交时刻，回包时打单文件解析耗时（真机量化用）。 */
const submittedAtByJobId = new Map<string, number>();
let jobSeq = 0;

/**
 * worker 产物路径候选（覆盖 dev 与打包两种布局）：
 * - dev：主进程代码在 dist-electron/main/libs/knowledgeAudit/，独立入口产物在
 *   dist-electron/parseWorker.js（向上三级）；
 * - 打包：__dirname 位于 app 内 dist-electron/main/libs/knowledgeAudit/，产物
 *   同样向上三级到 dist-electron/parseWorker.js（asarUnpack 已含该文件）；
 * - 若未来构建把该入口按 chunk 图输出到同目录，第一个候选直接命中。
 */
function resolveParseWorkerPath(): string | null {
  if (workerPathOverride) return workerPathOverride;
  const dir = __dirname;
  const candidates = [
    path.join(dir, 'parseWorker.js'),
    path.join(dir, '..', 'parseWorker.js'),
    path.join(dir, '..', '..', '..', 'parseWorker.js'),
    path.join(dir, '..', '..', '..', 'dist-electron', 'parseWorker.js'),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // existsSync 抛异常（权限等）视为该候选不存在，继续探测。
    }
  }
  return null;
}

function inlineReason(): string | null {
  if (process.env.KNOWLEDGE_AUDIT_PARSE_INLINE === '1') {
    return 'KNOWLEDGE_AUDIT_PARSE_INLINE=1（显式逃生舱）';
  }
  if (process.env.VITEST) {
    return 'vitest 环境（保持测试确定性）';
  }
  return null;
}

function warnWorkerBrokenOnce(context: string): void {
  if (workerBrokenLogged) return;
  workerBrokenLogged = true;
  console.warn(`[KnowledgeAuditParse] worker 不可用（${context}），解析回退主进程内联（旧行为）。`);
}

function armIdleShutdown(): void {
  if (workerIdleTimer) clearTimeout(workerIdleTimer);
  workerIdleTimer = setTimeout(() => {
    if (pendingByJobId.size > 0) return; // 还有在途任务，下轮再退。
    shutdownWorker();
  }, PARSE_WORKER_IDLE_SHUTDOWN_MS);
  workerIdleTimer.unref?.();
}

function shutdownWorker(): void {
  if (workerIdleTimer) {
    clearTimeout(workerIdleTimer);
    workerIdleTimer = null;
  }
  const worker = activeWorker;
  activeWorker = null;
  if (worker) {
    worker.removeAllListeners();
    void worker.terminate().catch((): undefined => undefined);
  }
}

/** 取出全部在途任务（worker 异常路径用）。 */
function takePendingJobs(): PendingJob[] {
  const jobs: PendingJob[] = [];
  for (const [jobId, pending] of pendingByJobId) {
    clearTimeout(pending.timer);
    submittedAtByJobId.delete(jobId);
    pendingByJobId.delete(jobId);
    jobs.push(pending);
  }
  return jobs;
}

/**
 * worker 崩溃/退出时把在途任务转内联重跑（而不是直接判失败）：
 * worker 坏掉的语义 = 自动降级回旧行为，用户批次照常推进。
 * 超时路径不进这里（先 removeAllListeners 再 terminate）。
 */
function drainPendingToInline(reason: string): void {
  const jobs = takePendingJobs();
  if (jobs.length === 0) return;
  console.warn(`[KnowledgeAuditParse] ${reason}；${jobs.length} 个在途解析任务转内联重跑。`);
  for (const job of jobs) {
    void parseLocalDocument(job.input).then(
      (result) => job.resolve(result),
      (error: unknown) => {
        job.reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  }
}

function getOrCreateWorker(): Worker | null {
  if (activeWorker) return activeWorker;
  const workerPath = resolveParseWorkerPath();
  if (!workerPath) {
    warnWorkerBrokenOnce('产物未找到');
    return null;
  }
  try {
    const worker = new Worker(workerPath);
    worker.on('message', (message: ParseWorkerResponse) => {
      const pending = pendingByJobId.get(message.jobId);
      if (!pending) return;
      const submittedAt = submittedAtByJobId.get(message.jobId);
      submittedAtByJobId.delete(message.jobId);
      clearTimeout(pending.timer);
      pendingByJobId.delete(message.jobId);
      if (submittedAt != null) {
        const elapsedMs = Date.now() - submittedAt;
        const result = message.result;
        let outcome: string;
        // electron-tsconfig 未开 strictNullChecks：真值判别（if (result.ok)）在该
        // 模式下不收窄联合类型（已最小复现），必须显式 === false 才收窄。
        if (result.ok === false) {
          outcome = `fail(${result.code})`;
        } else {
          outcome = `ok ${(result.document.text?.length ?? 0)} 字符`;
        }
        console.log(
          `[KnowledgeAuditParse] worker 解析完成 ${outcome}，耗时 ${elapsedMs}ms: ${pending.filePathForLog}`,
        );
      }
      pending.resolve(message.result);
      armIdleShutdown();
    });
    worker.on('error', (error: Error) => {
      if (activeWorker === worker) activeWorker = null;
      console.error('[KnowledgeAuditParse] worker 运行异常：', error?.message ?? error);
      warnWorkerBrokenOnce('运行异常');
      drainPendingToInline(`解析 worker 运行异常: ${error?.message ?? String(error)}`);
    });
    worker.on('exit', (code: number) => {
      // 正常 idle 退出走 shutdownWorker（已摘除监听），这里只剩异常路径。
      if (activeWorker === worker) {
        activeWorker = null;
        drainPendingToInline(`解析 worker 异常退出 (code=${code})`);
      }
    });
    activeWorker = worker;
    return worker;
  } catch (error) {
    warnWorkerBrokenOnce(`启动失败: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

/**
 * 解析入口（协调器专用）：优先 worker 线程，兜底内联。
 * 返回结构与 parseLocalDocument 完全一致，调用方无需感知执行位置。
 */
export async function parseLocalDocumentOffloaded(
  input: ParseLocalDocumentInput,
): Promise<ParseLocalDocumentResult> {
  const inline = inlineReason();
  if (inline) {
    return parseLocalDocument(input);
  }

  const worker = getOrCreateWorker();
  if (!worker) {
    return parseLocalDocument(input);
  }

  const jobId = `parse-${++jobSeq}`;
  return new Promise<ParseLocalDocumentResult>((resolve, reject) => {
    const timer = setTimeout(() => {
      // 硬超时：removeAllListeners 后 terminate，exit 监听不再触发
      // drainPendingToInline；在途任务（含本任务）显式按 ParseFailed 结算落库。
      console.error(
        `[KnowledgeAuditParse] 解析超时 ${PARSE_WORKER_TIMEOUT_MS}ms，强制终止 worker: ${input.filePath}`,
      );
      if (activeWorker === worker) {
        activeWorker = null;
        worker.removeAllListeners();
        void worker.terminate().catch((): undefined => undefined);
        for (const [id, pending] of pendingByJobId) {
          clearTimeout(pending.timer);
          submittedAtByJobId.delete(id);
          pendingByJobId.delete(id);
          pending.resolve({
            ok: false,
            code: KnowledgeAuditErrorCode.ParseFailed,
            message: `解析超时（>${Math.round(PARSE_WORKER_TIMEOUT_MS / 1000)}s），worker 已强制终止: ${pending.filePathForLog}`,
          });
        }
      }
    }, PARSE_WORKER_TIMEOUT_MS);
    timer.unref?.();

    const pending: PendingJob = {
      input,
      filePathForLog: input.filePath,
      resolve,
      reject,
      timer,
    };
    pendingByJobId.set(jobId, pending);
    submittedAtByJobId.set(jobId, Date.now());
    const request: ParseWorkerRequest = { jobId, input };
    worker.postMessage(request);
  });
}

/** 测试专用：注入/清除 worker 路径与单例状态。 */
export const __testHooks = {
  setWorkerPathOverride(workerPath: string | null): void {
    workerPathOverride = workerPath;
  },
  reset(): void {
    workerPathOverride = null;
    shutdownWorker();
    const jobs = takePendingJobs();
    for (const job of jobs) {
      job.reject(new Error('[KnowledgeAuditParse] 测试重置'));
    }
    workerBrokenLogged = false;
  },
  pendingCount(): number {
    return pendingByJobId.size;
  },
};
