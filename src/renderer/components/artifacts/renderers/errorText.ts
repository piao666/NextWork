import { i18nService } from '@/services/i18n';

const FILE_NOT_FOUND_RE = /ENOENT|no such file or directory/i;
const PERMISSION_RE = /EACCES|EPERM|permission denied/i;

/**
 * Normalize raw filesystem error text to a localized, user-facing message.
 *
 * The main process readFile/readFileAsDataUrl/stat handlers return Node.js
 * `error.message` verbatim (English, e.g. `ENOENT: no such file or directory,
 * stat '...'`). Renderers that show artifact backups / local files used to leak
 * that raw text. Map the common filesystem failure codes to Chinese i18n keys;
 * anything else is returned unchanged so we never hide an unexpected error.
 */
export function localizeArtifactErrorText(raw: string | null | undefined): string | null {
  const message = raw?.trim();
  if (!message) return raw ?? null;
  if (FILE_NOT_FOUND_RE.test(message)) {
    return i18nService.t('localFileNotFound');
  }
  if (PERMISSION_RE.test(message)) {
    return i18nService.t('localFilePermissionDenied');
  }
  return message;
}