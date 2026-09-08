import { describe, expect, test } from 'vitest';

// 数据分析暂未开放（后端无此功能），2026-09-02 相关组件与用例已注释。
// 下方原始用例保留在注释中，重新开放时恢复并删除本段占位描述。
/*
import { libraryShareAnalyticsDateValues } from './LibraryShareAnalyticsView';

describe('libraryShareAnalyticsDateValues', () => {
  test('builds inclusive 7-day and 30-day local ranges', () => {
    const today = new Date(2026, 7, 19, 12, 0, 0);

    expect(libraryShareAnalyticsDateValues(7, today)).toEqual({
      from: '2026-08-13',
      to: '2026-08-19',
    });
    expect(libraryShareAnalyticsDateValues(30, today)).toEqual({
      from: '2026-07-21',
      to: '2026-08-19',
    });
  });
});
*/

describe('LibraryShareAnalyticsView（暂未开放）', () => {
  test('数据分析功能已下线，待后端支持后恢复', () => {
    expect(true).toBe(true);
  });
});