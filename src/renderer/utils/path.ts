export const getLastPathSegment = (rawPath: string): string => {
  const trimmed = rawPath.trim();
  if (!trimmed) return '';

  const withoutTrailingSeparators = trimmed.replace(/[\\/]+$/, '');
  const normalized = withoutTrailingSeparators || trimmed;
  const parts = normalized.split(/[\\/]+/).filter(Boolean);

  if (parts.length === 0) {
    return normalized;
  }

  return parts[parts.length - 1];
};

export const getCompactFolderName = (rawPath: string, maxLength?: number): string => {
  const folderName = getLastPathSegment(rawPath);
  if (!folderName) return '';

  if (typeof maxLength === 'number' && folderName.length > maxLength) {
    return folderName.slice(-maxLength);
  }

  return folderName;
};

const normalizeForCompare = (rawPath: string): string =>
  rawPath.trim().replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase();

/**
 * 工作目录护栏(2026-11-13 杜英含事故,主进程同口径判定见
 * src/main/libs/workingDirectoryGuard.ts)。
 *
 * candidatePath 是否等于安装目录或位于安装目录内部(含多层嵌套)。命中时
 * 渲染侧就地 toast 拦下,不把非法路径交给保存链路。
 */
export const isInsideInstallDirectory = (
  candidatePath: string,
  installDirectory: string,
): boolean => {
  const candidate = normalizeForCompare(candidatePath);
  if (!candidate) return false;
  const installDir = normalizeForCompare(installDirectory);
  if (!installDir) return false;
  return candidate === installDir || candidate.startsWith(`${installDir}\\`);
};

/** `window.electron.dialog.statFile` 的返回形态。 */
export interface DirectoryStatResult {
  success: boolean;
  isDirectory?: boolean;
  error?: string;
}

/**
 * 目录是否确实不在磁盘上了。
 *
 * ⚠️ `statFile` 在路径不存在时返回的是 `success: false` + error 含 `ENOENT`（主进程
 * `fs.stat` 抛错被 catch），**不是** `success: true, isDirectory: false`。所以不能写成
 * 「success && !isDirectory」判死——那样已删除的目录永远过滤不掉（2026-11-28 写错过一次）。
 *
 * 只有主进程明确回「不存在」才判死；其它失败（EPERM、盘符被拔、桥异常、没返回）
 * 一律按「还在」：宁可多显示一条，也不因为探测抖动把用户的目录弄丢。
 */
export const isDirectoryMissing = (stat: DirectoryStatResult | undefined | null): boolean => {
  if (!stat) return false;
  if (stat.success) return !stat.isDirectory;
  // 路径不存在 / 路径上某一级不是目录（ENOTDIR）：确实没了。
  return /ENOENT|ENOTDIR/.test(stat.error ?? '');
};
