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
