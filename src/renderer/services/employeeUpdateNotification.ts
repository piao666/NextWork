export const EmployeeNotificationType = { Update: 'EMPLOYEE_UPDATE' } as const;

export function employeeUpdateDedupKey(message: {
  data?: { employeeId?: number; id?: number; employeeIds?: number[]; updateTime?: unknown; version?: unknown };
  timestamp?: unknown;
}): string | null {
  const data = message.data;
  const identity = data?.employeeId ?? data?.id ?? data?.employeeIds;
  const version = data?.updateTime ?? data?.version ?? message.timestamp;
  if (identity == null || version == null || version === '') return null;
  return JSON.stringify([EmployeeNotificationType.Update, identity, version]);
}
