/**
 * Native 只读 Trace 写入器（测试开关，默认 OFF）。
 *
 * 契约（P1/G3）：
 *   - 只写 append-only JSONL，一行一个事件；写失败只计数，**绝不抛**、绝不影响路由；
 *   - 默认关闭：`LAYA_NATIVE_TRACE_ENABLED !== '1'` 时所有函数是 no-op；
 *   - 内容最小化：调用方只传 ID/状态/摘要，禁止放原任务文本、附件、令牌、绝对路径。
 *
 * 与 `layaShadow` 的关系：两者共用同一个 runId 关联键，但互相独立 —— 关闭 shadow
 * 不影响 trace，开启 trace 也不改变 shadow 的入队与账本。
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const ENV_FLAG = 'LAYA_NATIVE_TRACE_ENABLED';
const ENV_DIR = 'LAYA_NATIVE_TRACE_DIR';
const ENV_BATCH = 'LAYA_NATIVE_TRACE_BATCH';
const LEDGER_FILE = 'native-trace.jsonl';

let dirOverride: string | undefined;
let writeErrorCount = 0;
let lineCount = 0;

export function isNativeTraceEnabled(): boolean {
  return process.env[ENV_FLAG] === '1';
}

/** Adapter 启动时注入 userData 下的目录；测试可直接调用。 */
export function setNativeTraceDir(dir: string | undefined): void {
  dirOverride = dir;
}

export function getNativeTraceDir(): string | undefined {
  return dirOverride ?? process.env[ENV_DIR];
}

export function getNativeTraceBatch(): string | null {
  return process.env[ENV_BATCH]?.trim() || null;
}

export function getNativeTraceStats(): { lineCount: number; writeErrorCount: number } {
  return { lineCount, writeErrorCount };
}

/** 测试用：量级归零。 */
export function resetNativeTraceStatsForTest(): void {
  writeErrorCount = 0;
  lineCount = 0;
}

/**
 * 追加一行事件。返回是否写成功；**任何异常都在内部吞掉并计数**。
 */
export function appendNativeTraceLine(line: Record<string, unknown>): boolean {
  if (!isNativeTraceEnabled()) return false;
  const dir = getNativeTraceDir();
  if (!dir) return false;
  try {
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, LEDGER_FILE), `${JSON.stringify(line)}\n`, 'utf8');
    lineCount += 1;
    return true;
  } catch {
    writeErrorCount += 1;
    return false;
  }
}

/** 读取当前批次的 trace 文件路径（不存在时返回 null），供测试断言。 */
export function getNativeTraceFilePath(): string | null {
  const dir = getNativeTraceDir();
  if (!dir) return null;
  return join(dir, LEDGER_FILE);
}
