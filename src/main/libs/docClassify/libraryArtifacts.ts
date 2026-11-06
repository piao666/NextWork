/**
 * 读资料库「本地产物」表（library_local_artifacts，由资料库模块维护，这里只读）。
 * 「从本地产物导入」和自动收录用同一个查询。
 */
import { LibraryAvailability, LibraryOrigin } from '../../../shared/library/constants';
import type { SqliteStore } from '../../sqliteStore';

export interface LocalArtifactSource {
  filePath: string;
  /**
   * Produced by an agent: the artifact was found in a conversation (origin conversation, backfill or share).
   * origin manual means the user added the file in 「我的文件」 by hand.
   */
  agent: boolean;
}

/** Local artifacts that are currently available, newest first. */
export function listAvailableLocalArtifacts(store: SqliteStore): LocalArtifactSource[] {
  const rows = store.getDatabase()
    .prepare('SELECT file_path, origin FROM library_local_artifacts WHERE availability = ? ORDER BY sort_time_ms DESC')
    .all(LibraryAvailability.Available) as Array<{ file_path: string; origin: string | null }>;
  return rows.map((r) => ({ filePath: r.file_path, agent: r.origin !== LibraryOrigin.Manual }));
}
