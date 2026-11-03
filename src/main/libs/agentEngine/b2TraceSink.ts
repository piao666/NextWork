/**
 * B2 Advisory trace 文件落盘（P6 定向验收修复）。
 *
 * 问题：`console.log('[B2Advisory] trace', JSON.stringify(...))` 是长行，和同进程其它
 * 控制台写入在 stdout 捕获里会**字符级交错**，导致 trace JSON 被截断（B/C 两批的
 * finish_reason / tokens 就是这样丢的）。console 行保留给人看，权威记录改为
 * append-only JSONL 文件。
 *
 * 位置：`getNativeTraceDir()/b2-advisory-trace.jsonl`（与 native trace 同目录），
 * 可用 `NEXTWORK_B2_TRACE_FILE` 覆盖为绝对路径。写失败只吞掉，绝不影响路由。
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { getNativeTraceDir } from './layaNativeTrace';

const FILE_NAME = 'b2-advisory-trace.jsonl';
const DUAL_PATH_FILE_NAME = 'dual-path-trace.jsonl';

export const resolveB2TraceFile = (env: NodeJS.ProcessEnv = process.env): string | null => {
  const explicit = (env.NEXTWORK_B2_TRACE_FILE ?? '').trim();
  if (explicit) return explicit;
  const dir = getNativeTraceDir();
  return dir ? join(dir, FILE_NAME) : null;
};

export const appendB2AdvisoryTraceLine = (
  trace: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env,
): boolean => {
  const file = resolveB2TraceFile(env);
  if (!file) return false;
  try {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify(trace)}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
};

export const resolveDualPathTraceFile = (env: NodeJS.ProcessEnv = process.env): string | null => {
  const explicit = (env.NEXTWORK_DUAL_PATH_TRACE_FILE ?? '').trim();
  if (explicit) return explicit;
  const dir = getNativeTraceDir();
  return dir ? join(dir, DUAL_PATH_FILE_NAME) : null;
};

export const appendDualPathTraceLine = (
  trace: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env,
): boolean => {
  const file = resolveDualPathTraceFile(env);
  if (!file) return false;
  try {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify(trace)}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
};

export const appendRouteUsageLine = (
  report: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env,
): boolean => {
  const explicit = (env.NEXTWORK_ROUTE_USAGE_FILE ?? '').trim();
  const dir = getNativeTraceDir();
  const file = explicit || (dir ? join(dir, 'route-usage.jsonl') : '');
  if (!file) return false;
  try {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify(report)}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
};
