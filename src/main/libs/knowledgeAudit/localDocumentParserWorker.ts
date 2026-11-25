/**
 * 本地文档解析子进程（开发方案 §7 主进程阻塞修复，P0-4-1）。
 *
 * `parseLocalDocument` 的 XLSX / pdfjs / docx 解析是同步 CPU：在主进程上会把
 * Electron 事件循环卡死（大文档黑屏数分钟）。本文件作为 `child_process.fork`
 * 的子进程入口，把解析搬到独立进程，主进程只等 IPC 结果。
 *
 * 与 `agentDistillation/parserWorker.ts` 同构：约定 `{ id, input }` 请求 →
 * `{ id, result }` / `{ id, errorCode, errorMessage }` 响应；父进程断开时自杀。
 * 区别：本 worker 是**一个常驻进程**（见 client 注释），而不是「一份文档一个 fork」。
 *
 * 请求处理逻辑抽成 `handleParseRequest` 以便直接单测；全局 process 监听只在真正作为
 * 本模块的 fork 子进程运行时注册（client 注入的 `LOCAL_DOCUMENT_PARSER_WORKER=1`）。
 * **不能**用 `process.send` 判断：Vitest 4 默认 forks pool 的 worker 也有它。
 */

import {
  KnowledgeAuditErrorCode,
  type LocalParsedDocument,
} from '../../../shared/knowledgeAudit/constants';
import { setLanguage } from '../../i18n';
import type { ParseLocalDocumentInput } from './localDocumentParser';

// 子进程是独立进程，i18n 语言不会自动继承：用父进程通过 env 传来的语言初始化，
// 解析器里的 t() 才会返回正确语种（缺省 zh）。
setLanguage(process.env.LOCAL_DOCUMENT_PARSER_LANG === 'en' ? 'en' : 'zh');

export interface ParseRequestMessage {
  id: number;
  input: ParseLocalDocumentInput;
}

export type ParseResponseMessage =
  | { id: number; result: LocalParsedDocument }
  | { id: number; errorCode: KnowledgeAuditErrorCode; errorMessage: string };

export type SendResponse = (message: ParseResponseMessage) => Promise<void>;

/**
 * 处理单条 `{ id, input }` 请求：
 * - 解析成功 → `{ id, result }`；
 * - 解析返回 `{ ok: false }` → `{ id, errorCode, errorMessage }`；
 * - 抛异常 → 同样按 `parse_failed` 回传（正常情况下 `parseLocalDocument` 不抛）。
 */
export async function handleParseRequest(
  message: ParseRequestMessage,
  send: SendResponse,
): Promise<void> {
  const { id, input } = message;
  let response: ParseResponseMessage;
  try {
    const { parseLocalDocument } = await import('./localDocumentParser');
    const result = await parseLocalDocument(input);
    // 注意：electron-tsconfig 未开 strictNullChecks，`else` 分支不会收窄联合，
    // 必须用 `=== false` 显式比较（与协调器调用点一致）。
    if (result.ok === false) {
      response = { id, errorCode: result.code, errorMessage: result.message };
    } else {
      response = { id, result: result.document };
    }
  } catch (error) {
    // parseLocalDocument 约定返回 { ok: false }，正常不抛；抛异常按 parse_failed 回传。
    response = {
      id,
      errorCode: KnowledgeAuditErrorCode.ParseFailed,
      errorMessage: error instanceof Error ? error.message : String(error),
    };
  }
  // 解析与回传分开：回传失败不能落进上面的 catch 再发一次（否则成功结果会被
  // 当成第二次「解析失败」重发）。
  try {
    await send(response);
  } catch {
    // 父进程已消失，回传失败只能记退出码，无法再发。
    process.exitCode = 1;
  }
}

/** 父进程已断开时拒绝，避免往死掉的 IPC 通道写消息后静默挂起。 */
const send: SendResponse = (message) =>
  new Promise((resolve, reject) => {
    if (!process.send || !process.connected) {
      reject(new Error('Local document parser IPC channel is unavailable'));
      return;
    }
    process.send(message, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });

// 只有真正作为本模块的 fork 子进程运行时才注册全局监听（由 client 注入
// `LOCAL_DOCUMENT_PARSER_WORKER=1`）。**不能**用 `process.send` 判断：Vitest 4
// 默认 forks pool 的 worker 也有 `process.send`，直接 import 本模块（单测）会误注册。
if (process.env.LOCAL_DOCUMENT_PARSER_WORKER === '1') {
  // 父进程消失（应用退出/崩溃）时子进程必须退出：否则常驻 worker 会变成孤儿。
  process.once('disconnect', () => process.exit(1));

  process.on('message', (message: ParseRequestMessage) => {
    void handleParseRequest(message, send);
  });
}
