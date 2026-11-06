import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { LibraryCategory } from '../../../shared/library/constants';
import { initializeLibraryTables } from '../../library/libraryMigrations';
import type { SqliteStore } from '../../sqliteStore';
import { listAvailableLocalArtifacts } from './libraryArtifacts';

describe('listAvailableLocalArtifacts', () => {
  let db: Database.Database;
  const store = () => ({ getDatabase: () => db }) as unknown as SqliteStore;

  const addArtifact = (
    id: string,
    filePath: string,
    origin: string,
    sortTime: number,
    availability = 'available',
    category: LibraryCategory = LibraryCategory.Document,
  ) => {
    db.prepare(`
      INSERT INTO library_local_artifacts (
        id, path_key, file_path, file_name, artifact_type, category, sort_time_ms,
        availability, origin, first_seen_at, last_seen_at, last_verified_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'document', ?, ?, ?, ?, 0, 0, 0, 0, 0)
    `).run(id, filePath, filePath, filePath.split('/').pop(), category, sortTime, availability, origin);
  };

  const linkSession = (artifactId: string, sessionId: string) => {
    db.prepare(`INSERT OR IGNORE INTO cowork_sessions (id, title, cwd, created_at, updated_at) VALUES (?, '', '', 0, 0)`)
      .run(sessionId);
    db.prepare(`
      INSERT INTO library_artifact_sessions (
        artifact_id, session_id, relation_kind, first_related_at, last_related_at, created_at, updated_at
      ) VALUES (?, ?, 'produced', 0, 0, 0, 0)
    `).run(artifactId, sessionId);
  };

  beforeEach(() => {
    db = new Database(':memory:');
    db.exec(`
      CREATE TABLE cowork_sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        cwd TEXT NOT NULL,
        agent_id TEXT,
        owner_account_key TEXT NOT NULL DEFAULT 'local',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
    initializeLibraryTables(db);
  });

  afterEach(() => {
    db.close();
  });

  test('marks conversation artifacts and session-linked files as agent, hand-added files as user', () => {
    addArtifact('a1', '/w/report.docx', 'conversation', 3);
    addArtifact('a2', '/w/invite.md', 'manual', 2);
    linkSession('a2', 's1');
    addArtifact('a3', '/home/notes.md', 'manual', 1);

    expect(listAvailableLocalArtifacts(store())).toEqual([
      { filePath: '/w/report.docx', agent: true },
      { filePath: '/w/invite.md', agent: true },
      { filePath: '/home/notes.md', agent: false },
    ]);
  });

  test('skips artifacts that are not available', () => {
    addArtifact('a1', '/w/gone.md', 'conversation', 1, 'missing');
    expect(listAvailableLocalArtifacts(store())).toEqual([]);
  });

  test('collects documents, spreadsheets and slides but not files an agent leaves behind', () => {
    addArtifact('a1', '/w/leads.xlsx', 'manual', 7, 'available', LibraryCategory.Spreadsheet);
    addArtifact('a2', '/w/package.json', 'manual', 6, 'available', LibraryCategory.Other);
    addArtifact('a3', '/w/deck.pptx', 'conversation', 5, 'available', LibraryCategory.Slides);
    addArtifact('a4', '/w/chart.png', 'conversation', 4, 'available', LibraryCategory.Image);
    addArtifact('a5', '/w/page.html', 'conversation', 3, 'available', LibraryCategory.Web);
    addArtifact('a6', '/w/report.docx', 'conversation', 2, 'available', LibraryCategory.Document);
    addArtifact('a7', '/w/demo.mp4', 'conversation', 1, 'available', LibraryCategory.Media);

    expect(listAvailableLocalArtifacts(store()).map((a) => a.filePath)).toEqual([
      '/w/leads.xlsx',
      '/w/deck.pptx',
      '/w/report.docx',
    ]);
  });
});
