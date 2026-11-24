import { afterEach, describe, expect, test, vi } from 'vitest';

import { MemoryErrorCode } from '../../shared/memory/constants';
import { memoryManagement } from './memoryManagement';

vi.mock('./i18n', () => ({ i18nService: { t: (key: string) => key } }));
afterEach(() => vi.unstubAllGlobals());

describe('memory management errors', () => {
  test('never turns missing bridge or failed reads into empty success', async () => {
    vi.stubGlobal('window', {});
    await expect(memoryManagement.list({})).rejects.toThrow('coworkMemoryOperationFailed');
    vi.stubGlobal('window', { electron: { cowork: { listMemoryEntries: async () => ({ success: false }) } } });
    await expect(memoryManagement.list({})).rejects.toThrow('coworkMemoryOperationFailed');
  });

  test('propagates conflicts and sends the captured raw revision', async () => {
    const writeMemoryFileRaw = vi.fn().mockResolvedValue({ success: false, code: MemoryErrorCode.Conflict });
    vi.stubGlobal('window', { electron: { cowork: { writeMemoryFileRaw } } });
    await expect(memoryManagement.writeRaw('draft', 'revision')).rejects.toThrow('coworkMemoryConflict');
    expect(writeMemoryFileRaw).toHaveBeenCalledWith({ content: 'draft', revision: 'revision' });
  });

  test('forwards edit identity and retains the duplicate result for the editor', async () => {
    const updateMemoryEntry = vi.fn().mockResolvedValue({ success: true, entry: { duplicate: true } });
    vi.stubGlobal('window', { electron: { cowork: { updateMemoryEntry } } });
    const input = { id: 'id', text: 'draft', revision: 'revision', entryRef: 2 };
    await expect(memoryManagement.update(input)).resolves.toEqual({ duplicate: true });
    expect(updateMemoryEntry).toHaveBeenCalledWith(input);
  });
});
