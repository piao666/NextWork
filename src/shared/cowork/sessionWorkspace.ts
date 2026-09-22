import { randomBytes } from 'crypto';

/**
 * 新会话独占的工作子目录名：`<YYYY-MM-DD>-<HHmmss>-<rand4>`。
 *
 * 2026-09-22 用户实测：四个"新建对话"共用同一个工作目录，各自生成 `output.md`
 * 时后写的静默覆盖先写的 —— 磁盘上只剩最后一份，前几轮 UI 还照报"已生成"。
 * 时间戳让用户在根目录下按名称排序就能认出某次对话的产物，随机后缀保证同一秒
 * 并发建会话也不撞名。
 */
const ISOLATED_SESSION_DIR_RE = /^\d{4}-\d{2}-\d{2}-\d{6}-[0-9a-f]{4}$/;

export function buildIsolatedSessionWorkspaceName(now: Date = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  const datePart = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const timePart = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `${datePart}-${timePart}-${randomBytes(2).toString('hex')}`;
}

/**
 * 这个目录名是不是 `buildIsolatedSessionWorkspaceName` 派生的会话目录。
 * "最近使用目录"之类的展示要据此把会话目录还原回工作区根，否则根目录会被
 * 一堆时间戳子目录灌满。
 */
export function isIsolatedSessionWorkspaceDir(dirPath: string): boolean {
  const segments = dirPath.split(/[\\/]/);
  const lastSegment = segments[segments.length - 1] ?? '';
  return ISOLATED_SESSION_DIR_RE.test(lastSegment);
}

/** 会话目录还原成工作区根；不是会话目录就原样返回。 */
export function resolveIsolatedSessionWorkspaceRoot(dirPath: string): string {
  const trimmed = dirPath.trim();
  if (!isIsolatedSessionWorkspaceDir(trimmed)) return dirPath;
  const separatorIndex = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'));
  return separatorIndex > 0 ? trimmed.slice(0, separatorIndex) : dirPath;
}