import type { ShellOpenFailureReason as ShellOpenFailureReasonType } from '../../shared/shell/constants';
import { ShellOpenFailureReason } from '../../shared/shell/constants';
import { i18nService } from '../services/i18n';

/** Common Node.js fs failure texts that slip past `reason` mapping (e.g. OpenFailed/Unknown branches). */
const FS_ERROR_TEXT_RE = /ENOENT|no such file or directory/i;
const FS_PERMISSION_TEXT_RE = /EACCES|EPERM|permission denied/i;

/**
 * 把原路径填进 `localFileNotFoundWithPath` 的模板。
 *
 * ⚠️ 为什么要手工替换：`i18nService.t(key)` **不收插值参数**（签名是 `t(key: string): string`），
 * 带 `{path}` 的文案若直接 `t()` 出来会原样露出占位符 —— 那就成了另一句看不懂的提示。
 *
 * 路径可能很长（客户机上是 `C:\Users\23265\Desktop\NextWork\某调研报告_三类企业影响分析.md`
 * 这种），但**刻意不截断**：这段文案的全部价值就是让客户能把路径念回来 / 自己粘到资源
 * 管理器里核对，截掉头尾等于没给。toast 自己会换行。
 */
const fillPathPlaceholder = (message: string, filePath: string): string =>
  message.replace('{path}', filePath);

export interface ShellActionResult {
  success: boolean;
  error?: string;
  reason?: ShellOpenFailureReasonType;
}

export const showToast = (message: string): void => {
  window.dispatchEvent(new CustomEvent('app:showToast', { detail: message }));
};

/**
 * 把 shell 动作的失败结果翻成给人看的一句话。
 *
 * `filePath` 可选：给了就把原路径带进「文件不存在」那句里。
 * 2026-10-29 客户机 23265 现场（会话 ed3e0f60）—— 模型在正文里宣告「文件已保存至 X」，
 * 实际从未落盘（那一轮零 write），客户点产物卡片的「在文件夹中显示」只看到
 * 「文件不存在，可能已被移动或删除」：他既不知道讲的是哪条路径，也没法把路径发回来
 * 核对，排查方向只能反过来找他要诊断包。带路径后，客户自己就能看出「这个目录我看过、
 * 里面确实没有它」，也能一眼认出模型念的是一个不存在的路径。
 *
 * 刻意**只**给 NotFound 这两条分支带路径：`PermissionDenied` / `OpenFailed` 的原文常常
 * 已经含路径（Windows 的 shell 报错格式），再拼一遍就重复了；而 `raw` 那条是引擎/系统
 * 原话，改动它会破坏既有「原话优先」的约定（见下方 return raw）。
 */
export const getShellFailureMessage = (
  result: ShellActionResult | undefined | null,
  fallbackKey: string,
  filePath?: string,
): string => {
  const notFoundMessage = (): string => (filePath
    ? fillPathPlaceholder(i18nService.t('localFileNotFoundWithPath'), filePath)
    : i18nService.t('localFileNotFound'));

  switch (result?.reason) {
    case ShellOpenFailureReason.NotFound:
      return notFoundMessage();
    case ShellOpenFailureReason.PermissionDenied:
      return i18nService.t('localFilePermissionDenied');
    case ShellOpenFailureReason.OpenFailed:
    case ShellOpenFailureReason.Unknown:
    default:
      break;
  }
  const raw = result?.error;
  if (raw) {
    if (FS_ERROR_TEXT_RE.test(raw)) return notFoundMessage();
    if (FS_PERMISSION_TEXT_RE.test(raw)) return i18nService.t('localFilePermissionDenied');
    return raw;
  }
  return i18nService.t(fallbackKey);
};

export const showShellFailureToast = (
  result: ShellActionResult | undefined | null,
  fallbackKey = 'openFileFailed',
  filePath?: string,
): void => {
  showToast(getShellFailureMessage(result, fallbackKey, filePath));
};

const logLocalFileActionFailure = (
  operation: string,
  filePath: string,
  result: ShellActionResult | undefined | null,
): void => {
  console.warn(
    `[LocalFileActions] failed to ${operation} local path because ${result?.reason || 'the shell request failed'}:`,
    filePath,
    result?.error,
  );
  try {
    window.electron?.log?.fromRenderer?.(
      'warn',
      'LocalFileActions',
      `${operation} failed; reason=${result?.reason || 'unknown'}${result?.error ? `; error=${result.error}` : ''}`,
    );
  } catch {
    // Diagnostics must not alter the user-visible file action result.
  }
};

export const openLocalPathWithToast = async (
  filePath: string,
  fallbackKey = 'openFileFailed',
): Promise<boolean> => {
  try {
    const result = await window.electron?.shell?.openPath(filePath);
    if (result?.success) return true;
    logLocalFileActionFailure('open', filePath, result);
    showShellFailureToast(result, fallbackKey, filePath);
    return false;
  } catch (error) {
    console.warn('[LocalFileActions] failed to open local path because the shell call threw:', filePath, error);
    try {
      window.electron?.log?.fromRenderer?.(
        'warn',
        'LocalFileActions',
        `open threw; error=${error instanceof Error ? error.message : String(error)}`,
      );
    } catch {
      // Best-effort diagnostics only.
    }
    showToast(i18nService.t(fallbackKey));
    return false;
  }
};

export const revealLocalPathWithToast = async (
  filePath: string,
  fallbackKey = 'showInFolderFailed',
): Promise<boolean> => {
  try {
    const result = await window.electron?.shell?.showItemInFolder(filePath);
    if (result?.success) return true;
    logLocalFileActionFailure('reveal', filePath, result);
    showShellFailureToast(result, fallbackKey, filePath);
    return false;
  } catch (error) {
    console.warn('[LocalFileActions] failed to reveal local path because the shell call threw:', filePath, error);
    try {
      window.electron?.log?.fromRenderer?.(
        'warn',
        'LocalFileActions',
        `reveal threw; error=${error instanceof Error ? error.message : String(error)}`,
      );
    } catch {
      // Best-effort diagnostics only.
    }
    showToast(i18nService.t(fallbackKey));
    return false;
  }
};
