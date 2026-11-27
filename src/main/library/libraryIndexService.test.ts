import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  LibraryArtifactType,
  LibraryAvailability,
  LibraryCategory,
  LibraryChangeReason,
  LibraryLocalFilesSessionId,
  LibraryOrigin,
  LibraryRelationKind,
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

  test('excludes engine workspace skill assets and the SKILLs directory', async () => {
    // 报障形态：nextppt 参考图位于 userData 的引擎工作区（openclaw-8.1/state/
    // workspace-*/skills/…），mtime=技能安装日，入库后把当天任务组拖进旧日期桶。
    writeFile(path.join(
      'user-data', 'openclaw-8.1', 'state', 'workspace-main',
      'skills', 'nextppt', 'styles', 'whiteboard', 'pages', 'cover.jpg',
    ));
    // 老引擎布局（state 直属 userData）同样排除。
    writeFile(path.join('user-data', 'state', 'workspace-main', 'skills', 'nextppt', 'SKILL.md'));
    // 技能安装目录（老版物化位置，实测曾把 SKILL.md 报成本地产物）。
    writeFile(path.join('user-data', 'SKILLs', 'onboarding-assistant', 'SKILL.md'));
    // 用户目录里的正常产物必须保留。
    writeFile('report.pdf');

    const result = await service.importLocalDirectory(root);

    expect(result.items.map(item => item.title)).toEqual(['report.pdf']);
    expect(store.list().list.map(item => item.title)).toEqual(['report.pdf']);
  });
});

describe('LibraryIndexService.managedAssetPurge', () => {
  let db: Database.Database;
  let store: LibraryLocalStore;
  let root: string;
  let changes: LibraryChangedPayload[];
  let metadata: Map<string, unknown>;

  const buildService = (): LibraryIndexService => new LibraryIndexService({
    store,
    userDataPath: path.join(root, 'user-data'),
    onChanged: payload => { changes.push(payload); },
    getMetadata: key => metadata.get(key),
    setMetadata: (key, value) => { metadata.set(key, value); },
    getWorkspaceDirectories: () => [],
  });

  const insertTrackedFile = (filePath: string, mtime: number): void => {
    const normalized = path.normalize(filePath);
    const extension = path.extname(normalized).toLowerCase();
    store.upsertFile({
      pathKey: normalized.replace(/\\/g, '/').toLowerCase(),
      filePath: normalized,
      fileName: path.basename(normalized),
      extension,
      artifactType: LibraryArtifactType.Image,
      category: LibraryCategory.Image,
      sizeBytes: 128,
      fileMtimeMs: mtime,
      availability: LibraryAvailability.Available,
      origin: LibraryOrigin.Conversation,
      verifiedAt: mtime,
    });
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
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'library-purge-'));
    changes = [];
    metadata = new Map();
  });

  afterEach(() => {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('purges previously indexed engine workspace assets once at startup', () => {
    const skillAsset = path.join(
      root, 'user-data', 'openclaw-8.1', 'state', 'workspace-main',
      'skills', 'nextppt', 'styles', 'whiteboard', 'pages', 'cover.jpg',
    );
    const userFile = path.join(root, 'report.pdf');
    // 模拟历史误入库：两行都在库里（skill 资产 mtime=安装日，用户产物 mtime=今天）。
    insertTrackedFile(skillAsset, 1_000);
    insertTrackedFile(userFile, 2_000);

    const service = buildService();
    service.start();
    service.stop();

    // 用 listTracked 断言存量行本身：无会话关系行的 Conversation 产物不进可见列表，
    // 可见性口径与本次清理无关。
    expect(store.listTracked().map(item => item.filePath)).toEqual([userFile]);
    expect(changes.map(payload => payload.reason)).toEqual([LibraryChangeReason.Repair]);
    expect(metadata.get('library.index.managedAssetPurge.v1')).toBe(true);

    // 幂等：完成标记已置，第二次启动不再发清理事件，也不误删正常产物。
    changes = [];
    const again = buildService();
    again.start();
    again.stop();
    expect(changes).toEqual([]);
    expect(store.listTracked().map(item => item.filePath)).toEqual([userFile]);
  });

  // 2026-11-26 诊断包 5b27e039：模型自拟的 slideN-<slug>.html 漏过旧规则入库，
  // 「我的文件」与会话产物里显示成 9 个「单页 PPT」。
  test('purges previously indexed pptx slide html parts once at startup', () => {
    const slideDir = path.join(root, 'ai-intro-ppt', 'slides');
    const slideCover = path.join(slideDir, 'slide1-cover.html');
    const slidePlain = path.join(slideDir, 'slide5-ml-principle.html');
    const deck = path.join(root, '人工智能入门科普.pptx');
    const deliverablePage = path.join(root, 'slide-deck.html');
    insertTrackedFile(slideCover, 1_000);
    insertTrackedFile(slidePlain, 1_100);
    insertTrackedFile(deck, 1_200);
    insertTrackedFile(deliverablePage, 1_300);
    // 存量机器：v1 清理早已完成，新清理不能被它的完成标记挡住。
    metadata.set('library.index.managedAssetPurge.v1', true);

    const service = buildService();
    service.start();
    service.stop();

    expect(store.listTracked().map(item => item.filePath)).toEqual([deck, deliverablePage]);
    expect(changes.map(payload => payload.reason)).toEqual([LibraryChangeReason.Repair]);
    expect(metadata.get('library.index.pptxSlidePartPurge.v1')).toBe(true);

    // 幂等：完成标记已置，第二次启动不再发清理事件。
    changes = [];
    const again = buildService();
    again.start();
    again.stop();
    expect(changes).toEqual([]);
    expect(store.listTracked().map(item => item.filePath)).toEqual([deck, deliverablePage]);
  });

  test('does not index pptx slide html parts as session artifacts', async () => {
    const sessionId = 'a3f8c0d2-1111-4222-8333-444455556666';
    db.prepare(
      'INSERT INTO cowork_sessions (id, title, cwd, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    ).run(sessionId, 'ppt session', root, 1, 1);
    const slideDir = path.join(root, 'ai-intro-ppt', 'slides');
    const slidePart = path.join(slideDir, 'slide1-cover.html');
    const deck = path.join(root, '人工智能入门科普.pptx');
    fs.mkdirSync(slideDir, { recursive: true });
    fs.writeFileSync(slidePart, '<html><body><p>cover</p></body></html>');
    fs.writeFileSync(deck, 'deck');

    const service = buildService();
    const result = await service.recordCandidates([
      {
        sessionId,
        filePath: slidePart,
        detectedType: LibraryArtifactType.Html,
        relationKind: LibraryRelationKind.Referenced,
        relatedAt: 1,
      },
      {
        sessionId,
        filePath: deck,
        detectedType: LibraryArtifactType.Document,
        relationKind: LibraryRelationKind.Referenced,
        relatedAt: 1,
      },
    ]);

    expect(result).toEqual({ recorded: 1, ignored: 1 });
    expect(store.listTracked().map(item => item.filePath)).toEqual([deck]);
  });
});