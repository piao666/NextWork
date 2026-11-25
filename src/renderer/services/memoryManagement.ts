import { MemoryErrorCode } from '../../shared/memory/constants';
import type { CoworkUserMemoryEntry } from '../types/cowork';
import { i18nService } from './i18n';

export function sortMemoryEntriesNewestFirst(
  entries: readonly CoworkUserMemoryEntry[],
): CoworkUserMemoryEntry[] {
  return entries
    .map((entry, originalIndex) => ({ entry, originalIndex }))
    .sort((left, right) => {
      const leftRef = Number.isSafeInteger(left.entry.entryRef) ? left.entry.entryRef as number : -1;
      const rightRef = Number.isSafeInteger(right.entry.entryRef) ? right.entry.entryRef as number : -1;
      return rightRef - leftRef || left.originalIndex - right.originalIndex;
    })
    .map(({ entry }) => entry);
}

function failure(code?: string): Error {
  const key = code === MemoryErrorCode.Conflict || code === MemoryErrorCode.LockBusy
    ? 'coworkMemoryConflict'
    : code === MemoryErrorCode.Disabled ? 'coworkMemoryWriteDisabled'
      : code === MemoryErrorCode.Unauthorized ? 'coworkMemoryWriteUnauthorized'
        : code === MemoryErrorCode.TooLarge ? 'coworkMemoryTooLarge'
          : code === MemoryErrorCode.UnsafePath ? 'coworkMemoryUnsafePath' : 'coworkMemoryOperationFailed';
  return new Error(i18nService.t(key));
}

function api() {
  const bridge = window.electron?.cowork;
  if (!bridge) throw failure();
  return bridge;
}

function requireSuccess(result: { success: boolean; code?: string } | undefined) {
  if (!result?.success) throw failure(result?.code);
}

export const memoryManagement = {
  async list(input: { query?: string; limit?: number; offset?: number }) {
    const result = await api().listMemoryEntries(input);
    requireSuccess(result);
    if (!result.entries) throw failure();
    return result.entries;
  },
  async create(input: { text: string }) {
    const result = await api().createMemoryEntry(input);
    requireSuccess(result);
    if (!result.entry) throw failure();
    return result.entry;
  },
  async update(input: Pick<CoworkUserMemoryEntry, 'id' | 'text' | 'revision' | 'entryRef'>) {
    const result = await api().updateMemoryEntry(input);
    requireSuccess(result);
    if (!result.entry) throw failure();
    return result.entry;
  },
  async remove(input: Pick<CoworkUserMemoryEntry, 'id' | 'revision' | 'entryRef'>) {
    const result = await api().deleteMemoryEntry(input);
    requireSuccess(result);
    return true;
  },
  async stats() {
    const result = await api().getMemoryStats();
    requireSuccess(result);
    if (!result.stats) throw failure();
    return result.stats;
  },
  async readRaw() {
    const result = await api().readMemoryFileRaw();
    requireSuccess(result);
    if (typeof result.content !== 'string' || !result.revision) throw failure();
    return { content: result.content, revision: result.revision };
  },
  async writeRaw(content: string, revision: string) {
    const result = await api().writeMemoryFileRaw({ content, revision });
    requireSuccess(result);
    return result;
  },
};
