import { describe, expect, test } from 'vitest';

import { employeeUpdateDedupKey } from './employeeUpdateNotification';

describe('employee update notification deduplication', () => {
  test('does not suppress later updates for the same backend employee id', () => {
    const first = { data: { id: 1001, updateTime: '2026-11-03T10:00:00' } };
    expect(employeeUpdateDedupKey(first)).toBe(employeeUpdateDedupKey(first));
    expect(employeeUpdateDedupKey(first)).not.toBe(employeeUpdateDedupKey({ data: { id: 1001, updateTime: '2026-11-03T10:01:00' } }));
  });

  test('supports employeeId, batches and timestamp fallback', () => {
    expect(employeeUpdateDedupKey({ data: { employeeId: 2 }, timestamp: [2026, 11, 3] })).not.toBeNull();
    expect(employeeUpdateDedupKey({ data: { employeeIds: [2, 3] }, timestamp: 123 })).not.toBeNull();
  });

  test('does not cache unversioned employee notifications by id alone', () => {
    expect(employeeUpdateDedupKey({ data: { id: 1001 } })).toBeNull();
    expect(employeeUpdateDedupKey({})).toBeNull();
  });
});
