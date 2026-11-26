/**
 * 本地文档解析子进程客户端（P0-4-1）。
 *
 * 把同步的 `parseLocalDocument`（XLSX / pdfjs / docx）从 Electron 主进程搬到
 * 常驻 worker 子进程，避免大文档把主进程事件循环卡死（启动黑屏根因之一）。
 *
 * 设计要点（已评审，勿改）：
 * - **单常驻 worker，不是一份文档一个 fork**：一个批次最多 200 个文件
 *   （`KNOWLEDGE_AUDIT_PARSE_LIMITS.maxBatchFiles`），解析并发固定 4
 *   （`KNOWLEDGE_AUDIT_MODEL_CONCURRENCY`）。主进程事件循环原本就是单线程串行，
 *   用一个 worker 串行解析与之等价，且省掉反复 fork 的开销。
 * - **客户端串行**：同一时刻最多一个在途请求。5 分钟看门狗只对**正在运行**的请求
 *   计时，所以排队中的请求不会因为前面的慢文档而提前超时；worker 死亡时排队请求会
 *   被重新派发到**新** worker（各自重新计时），不会被邻居的超时连坐失败。
 * - **run-then-discard 取消**：本客户端不做按任务取消；协调器在 await 返回后
 *   重新检查 `isJobInvalidated`，被取代的结果直接丢弃（没有 per-job AbortController）。
 *
 * 已知限制：
 * - 打包产物缺编译后的 worker 时，`parse` 会**静默回退**到主进程同步解析
 *   （`isWorkerAvailable` 为 false）。`scripts/verify-distillation-parser-runtime.cjs`
 *   是唯一的守卫。
 * - 中文 CID 字体 PDF：`officeFormatParsers.ts` 没有像 `textExtract.ts`
 *   那样预加载 `globalThis.pdfjsWorker`。若在子进程里解析异常再移植该 workaround，
 *   不要凭猜测改动 pdf 加载路径。
 */

import { type ChildProcess, fork as nodeFork, type ForkOptions } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import {
  KnowledgeAuditErrorCode,
  type LocalParsedDocument,
} from '../../../shared/knowledgeAudit/constants';
import { getLanguage, t } from '../../i18n';
import {
  parseLocalDocument,
  type ParseLocalDocumentInput,
  type ParseLocalDocumentResult,
} from './localDocumentParser';

/** 单个文档解析看门狗上限。 */
export const LOCAL_DOCUMENT_PARSER_TIMEOUT_MS = 5 * 60_000;

type WorkerSuccessMessage = { id: number; result: LocalParsedDocument };
type WorkerFailureMessage = { id: number; errorCode: KnowledgeAuditErrorCode; errorMessage: string };
type WorkerResponseMessage = WorkerSuccessMessage | WorkerFailureMessage;

export interface LocalDocumentParserClientOptions {
  /** 测试注入：`child_process.fork`。 */
  fork?: typeof nodeFork;
  /** 编译后 worker 入口路径。 */
  workerPath?: string;
  /** 子进程可执行文件（缺省 `process.execPath`，即 Electron）。 */
  execPath?: string;
  /** 单文档看门狗时长（测试注入小值）。 */
  timeoutMs?: number;
  /** worker 是否可用（vitest 无编译产物 → 回退同步解析）。 */
  isWorkerAvailable?: () => boolean;
}

export interface LocalDocumentParserClient {
  parse(input: ParseLocalDocumentInput): Promise<ParseLocalDocumentResult>;
  dispose(): void;
}

interface PendingRequest {
  id: number;
  input: ParseLocalDocumentInput;
  resolve: (result: ParseLocalDocumentResult) => void;
  timer?: ReturnType<typeof setTimeout>;
}

export function createLocalDocumentParserClient(
  options: LocalDocumentParserClientOptions = {},
): LocalDocumentParserClient {
  const forkFn = options.fork ?? nodeFork;
  const workerPath = options.workerPath ?? path.join(__dirname, 'localDocumentParserWorker.js');
  const execPath = options.execPath ?? process.execPath;
  const timeoutMs = options.timeoutMs ?? LOCAL_DOCUMENT_PARSER_TIMEOUT_MS;
  const isWorkerAvailable = options.isWorkerAvailable
    ?? (() => Boolean(process.versions.electron) && fs.existsSync(workerPath));

  let worker: ChildProcess | null = null;
  let active: PendingRequest | null = null;
  let disposed = false;
  let nextId = 1;
  const queue: PendingRequest[] = [];

  const settle = (request: PendingRequest, result: ParseLocalDocumentResult): void => {
    if (request.timer) clearTimeout(request.timer);
    request.resolve(result);
  };

  /**
   * worker 消失（崩溃 / 超时被杀 / 退出）：settle 在途请求，置空 worker，并**重新派发**
   * 排队请求到新 worker（各自重新计时），而不是连坐失败。子进程自身的 stderr 被 `stdio`
   * 丢弃，只能在这里打日志。
   */
  const handleWorkerGone = (message: string): void => {
    const current = active;
    active = null;
    worker = null;
    if (current) settle(current, { ok: false, code: KnowledgeAuditErrorCode.ParseFailed, message });
    pump();
  };

  const ensureWorker = (): ChildProcess => {
    if (worker) return worker;
    const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
    // 显式标记：worker 入口靠这个环境变量判断「自己是被 fork 的子进程」。
    // 不能用 `process.send` 判断——Vitest 4 默认 forks pool 的 worker 也有
    // `process.send`（见 localDocumentParserWorker.ts 注释）。
    env.LOCAL_DOCUMENT_PARSER_WORKER = '1';
    // 子进程是独立进程，i18n 语言不会自动继承：把当前语言带过去，解析器里的 t() 才对。
    // 语言是 fork 时快照；会话中途切换语言不会刷新已运行 worker 的解析文案。
    env.LOCAL_DOCUMENT_PARSER_LANG = getLanguage();
    delete env.NODE_OPTIONS;
    delete env.NODE_PATH;
    delete env.ELECTRON_NO_ASAR;
    // `--max-old-space-size=2048`：maxFileBytes 是 50 MB（蒸馏 worker 的 256 只对应
    // 它的 20 MB 上限），给解析大表格 / 大 PDF 留出堆空间。
    const forkOptions: ForkOptions & { windowsHide: boolean } = {
      execPath,
      execArgv: ['--max-old-space-size=2048', '--stack-size=8192'],
      env,
      serialization: 'advanced',
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    };
    const child = forkFn(workerPath, [], forkOptions);
    child.on('message', (message: WorkerResponseMessage) => {
      if (!active || !message || message.id !== active.id) return;
      const current = active;
      active = null;
      if ('result' in message) {
        settle(current, { ok: true, document: message.result });
      } else {
        settle(current, { ok: false, code: message.errorCode, message: message.errorMessage });
      }
      pump();
    });
    child.on('error', (error) => {
      if (disposed || worker !== child) return;
      console.error(`[KnowledgeAuditParser] Worker error: ${error.message}`, error);
      handleWorkerGone(t('knowledgeAuditParserWorkerError', { message: error.message }));
    });
    child.on('close', (code, signal) => {
      if (disposed || worker !== child) return;
      console.error(
        `[KnowledgeAuditParser] Worker exited (code=${code ?? 'null'}, signal=${signal ?? 'null'})`,
      );
      handleWorkerGone(
        t('knowledgeAuditParserWorkerExited', {
          code: code ?? 'null',
          signal: signal ?? 'null',
        }),
      );
    });
    worker = child;
    return child;
  };

  const pump = (): void => {
    if (active || queue.length === 0) return;
    const request = queue.shift()!;
    let child: ChildProcess;
    try {
      child = ensureWorker();
    } catch (error) {
      // fork 同步抛异常：request 已出队，必须自己 settle，否则 Promise 永挂。
      console.error('[KnowledgeAuditParser] Failed to fork parse worker', error);
      settle(request, {
        ok: false,
        code: KnowledgeAuditErrorCode.ParseFailed,
        message: error instanceof Error ? error.message : String(error),
      });
      // 继续排空队列（下一次尝试可能成功）。
      pump();
      return;
    }
    request.timer = setTimeout(() => {
      if (!active || active.id !== request.id) return;
      const current = active;
      active = null;
      settle(current, { ok: false, code: KnowledgeAuditErrorCode.ParseTimeout, message: t('knowledgeAuditParseTimeout') });
      // 杀掉 worker 后由 close 处理器兜底：置空 worker，并把排队请求派发到新 worker。
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }, timeoutMs);
    active = request;
    try {
      child.send({ id: request.id, input: request.input });
    } catch (error) {
      console.error('[KnowledgeAuditParser] Failed to dispatch parse request', error);
      // send 同步抛异常时 worker 可能还活着：先杀掉，避免它成为孤儿。
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      handleWorkerGone(error instanceof Error ? error.message : String(error));
    }
  };

  const parse = (input: ParseLocalDocumentInput): Promise<ParseLocalDocumentResult> => {
    // 已关闭的客户端优先返回「已关闭」：即使 worker 不可用也绝不回退同步解析。
    if (disposed) {
      return Promise.resolve({
        ok: false,
        code: KnowledgeAuditErrorCode.ParseFailed,
        message: t('knowledgeAuditParserClosed'),
      });
    }
    // vitest / 打包缺 worker：安全回退到主进程同步解析（行为与旧实现一致）。
    if (!isWorkerAvailable()) return parseLocalDocument(input);
    return new Promise((resolve) => {
      queue.push({ id: nextId, input, resolve });
      nextId += 1;
      pump();
    });
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    const child = worker;
    worker = null;
    // 不 settle 在途/排队请求：dispose 只从 runAppCleanup 调用，之后进程很快退出。
    // 若这里把任务落成 Failed，协调器 runParsingPhases 会写 Status.Failed，而
    // Failed 不在 listResumableJobs 里 → 退出期间的长解析会被永久判失败（需手动重试）。
    // 保持 parsing 状态让重启后自动续跑；挂起的 Promise 随进程退出回收。
    if (active?.timer) clearTimeout(active.timer);
    active = null;
    queue.length = 0;
    if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  };

  return { parse, dispose };
}

// ---------------------------------------------------------------------------
// 模块级单例（生产用）：懒创建；dispose 后不再复用，也不再 fork。
// ---------------------------------------------------------------------------

let defaultClient: LocalDocumentParserClient | null = null;
let defaultClientDisposed = false;

const getDefaultClient = (): LocalDocumentParserClient => {
  if (!defaultClient) defaultClient = createLocalDocumentParserClient();
  return defaultClient;
};

export function parseLocalDocumentInWorker(
  input: ParseLocalDocumentInput,
): Promise<ParseLocalDocumentResult> {
  if (defaultClientDisposed) {
    // 应用已在退出：不再 fork 新 worker，直接以 parse_failed 拒绝。
    return Promise.resolve({
      ok: false,
      code: KnowledgeAuditErrorCode.ParseFailed,
      message: t('knowledgeAuditParserClosed'),
    });
  }
  return getDefaultClient().parse(input);
}

/**
 * 应用退出时调：杀掉常驻 worker 子进程。
 *
 * 不 settle 在途/排队请求（原因见 `dispose` 注释）；一旦调用过，即使此前从未创建
 * 客户端，`parseLocalDocumentInWorker` 也不再 fork 新 worker（退出期间不允许拉起子进程）。
 */
export function disposeLocalDocumentParserWorker(): void {
  defaultClientDisposed = true;
  if (!defaultClient) return;
  defaultClient.dispose();
  defaultClient = null;
}
