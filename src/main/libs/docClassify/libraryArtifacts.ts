/**
 * 读资料库「本地产物」表（library_local_artifacts，由资料库模块维护，这里只读）。
 * 「从本地产物导入」和自动收录用同一个查询。
 */
import { LibraryAvailability, LibraryOrigin } from '../../../shared/library/constants';
import type { SqliteStore } from '../../sqliteStore';

export interface LocalArtifactSource {
  filePath: string;
  /**
   * Produced by an agent: the artifact was found in a conversation (origin conversation, backfill or share),
   * or it is linked to a conversation in library_artifact_sessions. The workspace scan re-indexes files in the
   * agent's working directory with origin manual, so the session link is the signal that survives that scan.
   */
  agent: boolean;
}

/** Local artifacts that are currently available, newest first. */
export function listAvailableLocalArtifacts(store: SqliteStore): LocalArtifactSource[] {
  const rows = store.getDatabase()
    .prepare(`
      SELECT a.file_path, a.origin,
        EXISTS (SELECT 1 FROM library_artifact_sessions r WHERE r.artifact_id = a.id) AS has_session
      FROM library_local_artifacts a
      WHERE a.availability = ?
      ORDER BY a.sort_time_ms DESC
    `)
    .all(LibraryAvailability.Available) as Array<{ file_path: string; origin: string | null; has_session: number }>;
  return rows.map((r) => ({
    filePath: r.file_path,
    agent: r.origin !== LibraryOrigin.Manual || r.has_session === 1,
  }));
}
