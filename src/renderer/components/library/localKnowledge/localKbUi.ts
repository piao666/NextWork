/**
 * Shared presentation helpers for the 本地知识库 tab: i18n shortcuts, class names that
 * match the other library tabs, and the safe IPC wrapper.
 */

import {
  type DocClassifyResult,
  LOCAL_KB_NEW_CATEGORY_ID,
} from '../../../../shared/docClassify/constants';
import { i18nService } from '../../../services/i18n';
import { splitDuration } from './localKbModel';

export const t = (key: string): string => i18nService.t(key);

/** Translate and fill `{name}` placeholders. */
export const tf = (key: string, params: Record<string, string | number>): string => (
  Object.entries(params).reduce(
    (text, [name, value]) => text.split(`{${name}}`).join(String(value)),
    i18nService.t(key),
  )
);

export const HINT_TEXT = 'text-xs text-secondary';
export const BUTTON = 'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 text-xs text-foreground transition-colors hover:bg-surface-raised focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 disabled:cursor-not-allowed disabled:opacity-50';
export const PRIMARY_BUTTON = 'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-white transition-colors hover:bg-primary-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:cursor-not-allowed disabled:opacity-50';
export const ICON_BUTTON = 'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-secondary transition-colors hover:bg-surface-raised hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 disabled:cursor-not-allowed disabled:opacity-50';
export const BANNER_WARNING = 'flex items-center gap-2 rounded-lg border border-amber-500/25 bg-amber-500/5 px-3 py-2 text-xs text-amber-700 dark:text-amber-300';

/** How much of a document's location the list shows next to it. */
export const LocalKbLocationMode = {
  /** 类目 › 事 (全部文档, search results). */
  Full: 'full',
  /** Only the event (inside a category). */
  EventOnly: 'eventOnly',
  /** Nothing (inside an event). */
  None: 'none',
} as const;
export type LocalKbLocationMode = typeof LocalKbLocationMode[keyof typeof LocalKbLocationMode];

export const NoticeTone = {
  Info: 'info',
  Success: 'success',
  Error: 'error',
} as const;
export type NoticeTone = typeof NoticeTone[keyof typeof NoticeTone];

/** Display name of a category; the 「新建的目录」 placeholder and unnamed categories get a label. */
export const getCategoryLabel = (id: string, name: string): string => {
  if (name.trim()) return name;
  return t(id === LOCAL_KB_NEW_CATEGORY_ID ? 'localKbNewCategory' : 'localKbUncategorized');
};

export const formatDuration = (ms: number): string => {
  const { hours, minutes, seconds } = splitDuration(ms);
  if (hours > 0) return tf('localKbDurationHours', { h: hours, m: minutes });
  if (minutes > 0) return tf('localKbDurationMinutes', { m: minutes, s: seconds });
  return tf('localKbDurationSeconds', { s: seconds });
};

export const getRevealLabel = (): string => (
  window.electron?.platform === 'darwin' ? t('localKbRevealFinder') : t('localKbRevealFolder')
);

/**
 * Call a docClassify IPC method without letting a missing handler or a thrown error escape;
 * the backend is still being built, so some methods may not exist yet.
 */
export async function callDocClassify<T>(
  call: () => Promise<DocClassifyResult<T>>,
): Promise<DocClassifyResult<T>> {
  try {
    const result = await call();
    return result ?? { success: false, error: t('unknownError') };
  } catch (error) {
    console.error('[LocalKb] docClassify call failed:', error);
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}
