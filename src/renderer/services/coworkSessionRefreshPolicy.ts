import type { CoworkSessionsChangedPayload } from '../../shared/cowork/constants';

export interface CoworkPreservedMessageWindow {
  offset: number;
  limit: number;
}

export const shouldReloadCurrentSessionForChange = (
  currentSessionId: string | null,
  payload?: CoworkSessionsChangedPayload,
): boolean => {
  if (!currentSessionId) return false;
  // 内存 temp 会话（直连预落库失败的回退）设计上不在库里，重载必然 not-found，
  // 只会产出 'Failed to load session: undefined' 噪音（2026-09-15 实录）。
  if (currentSessionId.startsWith('temp-')) return false;
  if (!payload || !Array.isArray(payload.sessionIds) || payload.sessionIds.length === 0) return true;
  return payload.sessionIds.includes(currentSessionId);
};

export const getPreservedMessageWindow = (
  currentOffset: number,
  refreshedOffset: number,
  refreshedTotal: number,
): CoworkPreservedMessageWindow | null => {
  const safeCurrentOffset = Math.max(0, Math.floor(currentOffset));
  const safeRefreshedOffset = Math.max(0, Math.floor(refreshedOffset));
  const safeRefreshedTotal = Math.max(0, Math.floor(refreshedTotal));

  if (safeCurrentOffset >= safeRefreshedOffset || safeCurrentOffset >= safeRefreshedTotal) {
    return null;
  }

  return {
    offset: safeCurrentOffset,
    limit: safeRefreshedTotal - safeCurrentOffset,
  };
};
