import { describe, expect, test } from 'vitest';

import {
  LibraryArtifactType,
  LibraryAvailability,
  LibraryCategory,
  LibraryItemKind,
  LibraryLocalFilesSessionId,
  LibraryOrigin,
  LibraryViewMode,
} from '../../../shared/library/constants';
import type { LocalArtifactItem } from '../../../shared/library/types';
import { formatLibraryDateGroupTitle, getLibraryDateGroupKey } from './libraryDateGrouping';
import { captureLibraryScrollAnchor,clampLibraryScrollTop } from './libraryScrollAnchor';
import { groupLibraryItemsByTask, LIBRARY_LOCAL_FILES_DATE_KEY } from './libraryTaskGrouping';
import { createVirtualRows, getLibraryItemRowIndices } from './LibraryVirtualizedGroups';

const item = (id: string, sessionId: string, updatedAt: number, sortTime = 1): LocalArtifactItem => ({
  itemKind: LibraryItemKind.LocalArtifact,
  itemId: id,
  title: `${id}.txt`,
  category: LibraryCategory.Other,
  sortTime,
  createdAt: 1,
  isFavorite: false,
  latestSession: { sessionId, title: sessionId, agentId: 'main', createdAt: 1, updatedAt, lastRelatedAt: 1 },
  filePath: `/tmp/${id}.txt`,
  artifactType: LibraryArtifactType.Text,
  extension: '.txt',
  availability: LibraryAvailability.Available,
  origin: LibraryOrigin.Conversation,
  relatedSessionCount: 1,
});

describe('file-date library presentation', () => {
  test('keeps October 8 and 13 files out of today even when their task was updated today', () => {
    const today = new Date(2026, 9, 15, 15, 34).getTime();
    const october13 = new Date(2026, 9, 13, 14, 58).getTime();
    const october8 = new Date(2026, 9, 8, 20, 50).getTime();
    const result = groupLibraryItemsByTask([
      item('report-8', 'reports', today, october8),
      item('report-13', 'reports', today, october13),
      item('today-file', 'another-task', october8, today),
    ]);
    expect(result.map(date => date.dateKey)).toEqual(['2026-10-15', '2026-10-13', '2026-10-08']);
    expect(result[0].sessionBuckets).toHaveLength(1);
    expect(result[0].sessionBuckets[0].representativeTime).toBe(today);
    expect(result[0].sessionBuckets[0].items.map(value => value.itemId))
      .toEqual(['today-file']);
    expect(result.map(date => formatLibraryDateGroupTitle(date.representativeTime, {
      locale: 'zh-CN', todayLabel: '今天', yesterdayLabel: '昨天', now: today,
    }))).toEqual(['今天', '10月13日', '10月8日']);
    for (const date of result) {
      for (const task of date.sessionBuckets) {
        expect(task.items.every(file => getLibraryDateGroupKey(file.sortTime) === date.dateKey)).toBe(true);
      }
    }
  });

  test('merges a task within the same date across pages and orders tasks by newest file', () => {
    const result = groupLibraryItemsByTask([
      item('a-new', 'a', 1.5, 999),
      item('z-old', 'z', 1.5, 0),
      item('a-old', 'a', 1.5, 2),
    ]);
    expect(result[0].sessionBuckets.map(task => task.sessionKey)).toEqual(['a', 'z']);
    expect(result[0].sessionBuckets[0].items.map(value => value.itemId)).toEqual(['a-new', 'a-old']);
  });

  test('keeps unassigned local files in their own final bucket', () => {
    const result = groupLibraryItemsByTask([
      item('imported', LibraryLocalFilesSessionId, 0, new Date(2026, 9, 15).getTime()),
      item('report', 'reports', Date.now(), new Date(2026, 9, 8).getTime()),
    ]);
    expect(result.map(date => date.dateKey)).toEqual(['2026-10-08', LIBRARY_LOCAL_FILES_DATE_KEY]);
  });

  test('splits a task at local midnight without changing the input snapshot', () => {
    const items = [
      item('before-midnight', 'task', 1, new Date(2026, 9, 13, 23, 59).getTime()),
      item('after-midnight', 'task', 1, new Date(2026, 9, 14, 0, 1).getTime()),
    ];
    const result = groupLibraryItemsByTask(items);
    expect(result.map(date => date.dateKey)).toEqual(['2026-10-14', '2026-10-13']);
    expect(result.map(date => date.sessionBuckets[0].sessionKey)).toEqual(['task', 'task']);
    expect(items.map(file => file.itemId)).toEqual(['before-midnight', 'after-midnight']);
  });

  test.each([LibraryViewMode.List, LibraryViewMode.Grid])('locates unmounted %s items using virtual row indices', viewMode => {
    const items = Array.from({ length: 120 }, (_, index) => item(`file-${index}`, 'task', 1));
    const dates = [{ key: 'date', title: 'Today', sessionGroups: [{ key: 'task', title: 'Task', sortTime: 1, items }] }];
    const rows = createVirtualRows(dates, viewMode, 3);
    const indices = getLibraryItemRowIndices(rows);
    expect(indices.size).toBe(120);
    expect(indices.get(`${LibraryItemKind.LocalArtifact}:file-119`))
      .toBe(2 + (viewMode === LibraryViewMode.Grid ? 39 : 119));
    const resized = getLibraryItemRowIndices(createVirtualRows(dates, viewMode, 2));
    expect(resized.get(`${LibraryItemKind.LocalArtifact}:file-119`))
      .toBe(2 + (viewMode === LibraryViewMode.Grid ? 59 : 119));
  });

  test('captures visible keys and pixel offsets without depending on all DOM rows', () => {
    const root = {
      scrollTop: 200,
      getBoundingClientRect: () => ({ top: 100 }),
      querySelectorAll: () => Array.from({ length: 12 }, (_, index) => ({
        dataset: { libraryItemKey: `file:${index}` },
        getBoundingClientRect: () => ({ top: 80 + index * 30, bottom: 110 + index * 30 }),
      })),
    } as unknown as HTMLElement;
    const anchor = captureLibraryScrollAnchor(root, 7);
    expect(anchor.userGeneration).toBe(7);
    expect(anchor.scrollTop).toBe(200);
    expect(anchor.candidates).toHaveLength(8);
    expect(anchor.candidates[0]).toEqual({ itemKey: 'file:0', offsetTop: -20 });
  });

  test('top and empty captures need no extra reads; fallback is clamped', () => {
    expect(captureLibraryScrollAnchor(null, 1).candidates).toEqual([]);
    expect(captureLibraryScrollAnchor({ scrollTop: 24 } as HTMLElement, 1).candidates).toEqual([]);
    expect(clampLibraryScrollTop(500, { scrollHeight: 200, clientHeight: 100 })).toBe(100);
    expect(clampLibraryScrollTop(-50, { scrollHeight: 200, clientHeight: 100 })).toBe(0);
    expect(clampLibraryScrollTop(20, { scrollHeight: 20, clientHeight: 100 })).toBe(0);
  });
});
