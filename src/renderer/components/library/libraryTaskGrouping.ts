import { LibraryLocalFilesSessionId } from '../../../shared/library/constants';
import { compareLibraryLocalItems } from '../../../shared/library/localOrdering';
import type { LocalArtifactItem } from '../../../shared/library/types';
import {
  getLibraryDateGroupKey,
  type LibraryDateSessionBucket,
} from './libraryDateGrouping';

/**
 * 无会话归属产物（手动添加 / 磁盘导入）的日期桶标识。它们的时间戳是哨兵 0，
 * 落进真实日期桶会显示成 1970 年，所以单独成桶；排序上哨兵时间最小，
 * 这个桶自然排在最后。
 */
export const LIBRARY_LOCAL_FILES_DATE_KEY = 'local-files';

/** Input is a validated snapshot. Task ordering precedes file/date grouping. */
export const groupLibraryItemsByTask = (
  items: readonly LocalArtifactItem[],
): LibraryDateSessionBucket<LocalArtifactItem>[] => {
  const dates = new Map<string, LibraryDateSessionBucket<LocalArtifactItem>>();
  const tasks = new Map<string, LibraryDateSessionBucket<LocalArtifactItem>['sessionBuckets'][number]>();
  for (const item of [...items].sort(compareLibraryLocalItems)) {
    const session = item.latestSession;
    let task = tasks.get(session.sessionId);
    if (!task) {
      const dateKey = session.sessionId === LibraryLocalFilesSessionId
        ? LIBRARY_LOCAL_FILES_DATE_KEY
        : getLibraryDateGroupKey(session.updatedAt);
      let date = dates.get(dateKey);
      if (!date) {
        date = { dateKey, representativeTime: session.updatedAt, sessionBuckets: [] };
        dates.set(dateKey, date);
      }
      task = {
        sessionKey: session.sessionId,
        representativeTime: session.updatedAt,
        items: [],
      };
      tasks.set(session.sessionId, task);
      date.sessionBuckets.push(task);
    }
    task.items.push(item);
  }
  return [...dates.values()];
};
