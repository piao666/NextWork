import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  LibraryChangeReason,
  LibraryLocalFilesSessionId,
  LibraryOrigin,
} from '../../shared/library/constants';
import type { LibraryChangedPayload } from '../../shared/library/types';
import { LibraryIndexService } from './libraryIndexService';
import { LibraryLocalStore } from './libraryLocalStore';
import { initializeLibraryTables } from './libraryMigrations';

describe('LibraryIndexService.importLocalDirectory', () => {
  let db: Database.Database;
  let store: LibraryLocalStore;
  let service: LibraryIndexService;
  let root: string;
  let changes: LibraryChangedPayload[];
  let workspaceDirectories: string[];

  const writeFile = (relativePath: string, contents = 'x'): void => {
    const target = path.join(root, relativePath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, contents);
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
    store = new LibraryLocalStore(db);
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'library-import-'));
    changes = [];
    workspaceDirectories = [];
    service = new LibraryIndexService({
      store,
      userDataPath: path.join(root, 'user-data'),
      onChanged: payload => { changes.push(payload); },
      getMetadata: () => undefined,
      setMetadata: () => {},
      getWorkspaceDirectories: () => workspaceDirectories,
    });
  });

  afterEach(() => {
    service.stop();
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('imports previewable files recursively and prunes excluded directories', async () => {
    writeFile('report.pdf');
    writeFile(path.join('nested', 'sheet.xlsx'));
    writeFile('notes.unknown-extension');
    writeFile(path.join('node_modules', 'skipped.pdf'));
    writeFile(path.join('.cowork-temp', 'skipped.pdf'));
    writeFile(path.join('user-data', 'library', 'skipped.pdf'));

    const result = await service.importLocalDirectory(root);

    expect(result.truncated).toBe(false);
    expect(result.items.map(item => item.title).sort()).toEqual(['report.pdf', 'sheet.xlsx']);
    // 导入的产物没有会话归属，一律挂到哨兵分组上。
    expect(result.items.every(item => item.origin === LibraryOrigin.Manual)).toBe(true);
    expect(result.items.every(
      item => item.latestSession.sessionId === LibraryLocalFilesSessionId,
    )).toBe(true);
    expect(changes.filter(payload => payload.reason === LibraryChangeReason.Recorded)).toHaveLength(1);
    expect(store.list().list.map(item => item.title).sort()).toEqual(['report.pdf', 'sheet.xlsx']);
    expect(store.listTaskGroups().groups.map(group => group.session.sessionId))
      .toEqual([LibraryLocalFilesSessionId]);
  });

  test('reports an unreadable directory instead of failing the whole import', async () => {
    writeFile('report.pdf');
    const result = await service.importLocalDirectory(path.join(root, 'missing-directory'));

    expect(result.items).toEqual([]);
    expect(result.ignoredPaths).toEqual([path.join(root, 'missing-directory')]);
  });

  test('syncs the workspace directories when the library view opens', async () => {
    workspaceDirectories = ['', '  ', root, root];
    writeFile('report.pdf');
    writeFile(path.join('nested', 'sheet.xlsx'));

    service.syncWorkspaceFiles();

    await vi.waitFor(() => {
      expect(store.list().list.map(item => item.title).sort()).toEqual(['report.pdf', 'sheet.xlsx']);
    });
    expect(store.listTaskGroups().groups.map(group => group.session.sessionId))
      .toEqual([LibraryLocalFilesSessionId]);
  });

  test('throttles repeated workspace syncs within the interval', async () => {
    workspaceDirectories = [root];
    writeFile('first.pdf');
    service.syncWorkspaceFiles();
    await vi.waitFor(() => {
      expect(store.list().list).toHaveLength(1);
    });

    // 节流窗口内的第二次调用必须原样返回，不再扫出新文件。
    writeFile('second.pdf');
    service.syncWorkspaceFiles();
    await new Promise(resolve => { setTimeout(resolve, 50); });
    expect(store.list().list.map(item => item.title)).toEqual(['first.pdf']);
  });
});