import { LibraryLocalFilesSessionId } from '../../../shared/library/constants';
import { compareLibraryLocalItems } from '../../../shared/library/localOrdering';
import type { LocalArtifactItem } from '../../../shared/library/types';
import {
  getLibraryDateGroupKey,
  type LibraryDateSessionBucket,
} from './libraryDateGrouping';

/**
 * 无会话归属产物（手动添加 / 磁盘导入）的日期桶标识，独立归组并排在最后。
 */
export const LIBRARY_LOCAL_FILES_DATE_KEY = 'local-files';

export const groupLibraryItemsByTask = (
  items: readonly LocalArtifactItem[],
): LibraryDateSessionBucket<LocalArtifactItem>[] => {
  const dates = new Map<string, LibraryDateSessionBucket<LocalArtifactItem>>();
  const tasksByDate = new Map<string, Map<string, LibraryDateSessionBucket<LocalArtifactItem>['sessionBuckets'][number]>>();
  for (const item of [...items].sort((left, right) => (
    right.sortTime - left.sortTime || compareLibraryLocalItems(left, right)
  ))) {
    const session = item.latestSession;
    const dateKey = session.sessionId === LibraryLocalFilesSessionId
      ? LIBRARY_LOCAL_FILES_DATE_KEY
      : getLibraryDateGroupKey(item.sortTime);
    let date = dates.get(dateKey);
    if (!date) {
      date = { dateKey, representativeTime: item.sortTime, sessionBuckets: [] };
      dates.set(dateKey, date);
      tasksByDate.set(dateKey, new Map());
    }
    const tasks = tasksByDate.get(dateKey)!;
    let task = tasks.get(session.sessionId);
    if (!task) {
      task = {
        sessionKey: session.sessionId,
        representativeTime: item.sortTime,
        items: [],
      };
      tasks.set(session.sessionId, task);
      date.sessionBuckets.push(task);
    }
    task.items.push(item);
  }
  return [
    ...[...dates.values()].filter(date => date.dateKey !== LIBRARY_LOCAL_FILES_DATE_KEY),
    ...(dates.has(LIBRARY_LOCAL_FILES_DATE_KEY) ? [dates.get(LIBRARY_LOCAL_FILES_DATE_KEY)!] : []),
  ];
};
