import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  LOCAL_KB_NEW_CATEGORY_ID,
  LocalKbDocOrigin,
  LocalKbDocStatus,
  type LocalKbDocument,
  type LocalKbJob,
  LocalKbJobKind,
  LocalKbJobStatus,
  LocalKbJobStep,
  LocalKbModelSource,
  LocalKbPlaceAction,
  type LocalKbState,
} from '../../../shared/docClassify/constants';
import type { SqliteStore } from '../../sqliteStore';
import type { ChatClient, ChatRequest, EmbedClient, EmbedOptions } from './core/llm';
import { SPLIT_MODEL_TAG } from './core/split';
import { LocalKbService, type LocalKbTiming, normalizeSourcePath } from './localKbService';
import { initializeLocalKbTables, LocalKbStore } from './localKbStore';
import type { DocClassifyModelConfig } from './modelConfig';
import { OTHER_CATEGORY_NAME } from './newEventCategory';

// ---------------------------------------------------------------- fakes

const MODEL_CONFIG: DocClassifyModelConfig = {
  baseUrl: 'http://model.invalid/v1',
  apiKey: 'placeholder',
  chatModel: 'chat',
  embedModel: 'embed',
  source: LocalKbModelSource.Env,
};

const docIds = (prompt: string): number[] => [...prompt.matchAll(/^\[(\d+)\] 文件名：/gm)].map((m) => Number(m[1]));

/** Valid JSON replies for every step of organize and placement. */
function fakeReply(req: ChatRequest): unknown {
  switch (req.tag) {
    case 'm1_refine':
      return { 目录: [{ 名称: '事一', 说明: '同一件事', 文档: docIds(req.prompt), 调整: '保持' }] };
    case SPLIT_MODEL_TAG:
      return { 决定: '不拆' };
    case 'm1_sub':
      return { 目录: [{ 名称: '子事', 文档: docIds(req.prompt) }] };
    case 'm1_top':
      return { 类目: [{ 名称: '类目一', 事: [...req.prompt.matchAll(/^\[(\d+)\] /gm)].map((m) => Number(m[1])) }] };
    case 'types':
      return docIds(req.prompt).map((id) => ({ id, 类型: '方案', 理由: '看起来是方案' }));
    case 'place_b':
      return req.prompt.includes('LoRA')
        ? { 选择: 0, 新目录名: '模型微调', 理由: '和现有的事都不同' }
        : { 选择: 1, 新目录名: '', 理由: '同一件事' };
    case 'place_category':
      return [...req.prompt.split('新建的事')[1].matchAll(/^\[(\d+)\] /gm)]
        .map((m) => ({ id: Number(m[1]), 类目: 0, 新类目名: '', 说明: '训练模型的笔记' }));
    default:
      throw new Error(`unexpected tag ${req.tag}`);
  }
}

class FakeChat implements ChatClient {
  readonly calls: ChatRequest[] = [];
  reply = fakeReply;
  /** Runs before replying; tests use it to block a call or make it fail. */
  hold: ((req: ChatRequest, nth: number) => Promise<void>) | null = null;

  async chat(req: ChatRequest): Promise<string> {
    this.calls.push(req);
    const nth = this.calls.filter((c) => c.tag === req.tag).length;
    if (this.hold) await this.hold(req, nth);
    req.signal?.throwIfAborted();
    return JSON.stringify(this.reply(req));
  }
}

/**
 * Every text gets the same vector, so every similarity is 1 and placement goes straight in.
 * Texts mentioning LoRA point elsewhere, so placement may create a new folder for them.
 */
class FakeEmbed implements EmbedClient {
  calls = 0;
  async embed(texts: string[], opts: EmbedOptions = {}): Promise<number[][]> {
    this.calls += 1;
    opts.signal?.throwIfAborted();
    opts.onProgress?.(texts.length, texts.length);
    return texts.map((t) => (t.includes('LoRA') ? [0, 1, 0, 0] : [1, 0, 0, 0]));
  }
}

/** Blocks until the request is cancelled. */
const untilAborted = (req: ChatRequest): Promise<void> => new Promise((_resolve, reject) => {
  req.signal?.addEventListener('abort', () => reject(req.signal?.reason), { once: true });
});

// ---------------------------------------------------------------- harness

const tmpDirs: string[] = [];
const services: LocalKbService[] = [];
const databases: Database.Database[] = [];

function tmpDir(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(d);
  return d;
}

/** 本地知识库不存副本：测试里也只需一个"能给出 database"的 store 壳。 */
function makeDb(): Database.Database {
  const db = new Database(':memory:');
  initializeLocalKbTables(db);
  databases.push(db);
  return db;
}

const stubStore = (db: Database.Database): SqliteStore => ({ getDatabase: () => db }) as unknown as SqliteStore;

const vectorIds = (db: Database.Database): string[] => (
  db.prepare('SELECT document_id FROM local_kb_vectors').all() as Array<{ document_id: string }>
).map((row) => row.document_id);

afterEach(() => {
  for (const s of services.splice(0)) s.dispose();
  for (const db of databases.splice(0)) db.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

interface Harness {
  service: LocalKbService;
  db: Database.Database;
  chat: FakeChat;
  embed: FakeEmbed;
  /** Snapshot of every job pushed through onChanged. */
  jobs: Array<LocalKbJob | null>;
  changes: () => number;
  waitFor: (pred: (s: LocalKbState) => boolean) => Promise<void>;
  waitJobEnd: () => Promise<LocalKbJob>;
}

function makeService(opts: {
  db?: Database.Database;
  modelConfig?: () => DocClassifyModelConfig | null;
  timing?: Partial<LocalKbTiming>;
  /** Tests that drive placement by hand keep the automatic run far away. */
  autoPlace?: boolean;
  onDocumentRemoved?: (doc: LocalKbDocument) => void;
} = {}): Harness {
  const db = opts.db ?? makeDb();
  const chat = new FakeChat();
  const embed = new FakeEmbed();
  const jobs: Array<LocalKbJob | null> = [];
  let count = 0;
  let waiters: Array<() => void> = [];
  const timing: Partial<LocalKbTiming> = {
    ...(opts.autoPlace === false ? { autoPlaceDelayMs: 60 * 60 * 1000 } : {}),
    ...opts.timing,
  };
  const service = new LocalKbService({
    getStore: () => stubStore(db),
    getModelConfig: opts.modelConfig ?? (() => MODEL_CONFIG),
    createClients: () => ({ chat, embed }),
    timing,
    onDocumentRemoved: opts.onDocumentRemoved,
    onChanged: (s) => {
      count += 1;
      jobs.push(s.job);
      for (const w of [...waiters]) w();
    },
  });
  services.push(service);
  const waitFor = (pred: (s: LocalKbState) => boolean): Promise<void> => new Promise((resolve) => {
    if (pred(service.getState())) {
      resolve();
      return;
    }
    const w = (): void => {
      if (!pred(service.getState())) return;
      waiters = waiters.filter((x) => x !== w);
      resolve();
    };
    waiters.push(w);
  });
  const waitJobEnd = async (): Promise<LocalKbJob> => {
    await waitFor((s) => s.job !== null && s.job.status !== LocalKbJobStatus.Running);
    return service.getState().job!;
  };
  return { service, db, chat, embed, jobs, changes: () => count, waitFor, waitJobEnd };
}

/** Writes source files with distinct modification times (oldest first). */
function writeSources(dir: string, files: Record<string, string>, baseMs = Date.UTC(2024, 0, 1)): string[] {
  return Object.entries(files).map(([name, content], i) => {
    const p = path.join(dir, name);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
    const t = new Date(baseMs + i * 86_400_000);
    fs.utimesSync(p, t, t);
    return p;
  });
}

async function organizeLibrary(h: Harness): Promise<LocalKbJob> {
  h.service.startOrganize();
  const job = await h.waitJobEnd();
  expect(job.status).toBe(LocalKbJobStatus.Done);
  return job;
}

const docByName = (h: Harness, name: string) => h.service.getState().documents.find((d) => d.name === name)!;

// ---------------------------------------------------------------- tests

describe('adding documents', () => {
  test('records the source path without copying, keeps dateMs, and skips the same path again', () => {
    const src = tmpDir('localkb-src-');
    const [plain, exported] = writeSources(src, {
      'a.md': '普通文档',
      'b.md': '> 钉钉原文：https://alidocs.dingtalk.com/x  最后更新：2023-06-07\n导出的文档',
    });
    const h = makeService();
    const res = h.service.addFiles([plain, exported]);
    expect(res).toEqual({ added: 2, skipped: 0, failed: [] });
    const a = docByName(h, 'a.md');
    const b = docByName(h, 'b.md');
    // 指向源文件本身：知识库里没有第二份文件。
    expect(a.filePath).toBe(normalizeSourcePath(plain));
    expect(fs.existsSync(a.filePath)).toBe(true);
    expect(a.status).toBe(LocalKbDocStatus.New);
    expect(a.dateMs).toBe(a.mtimeMs);
    expect(b.dateMs).toBe(new Date(2023, 5, 7).getTime());
    expect(h.changes()).toBe(1);

    expect(h.service.addFiles([plain])).toEqual({ added: 0, skipped: 1, failed: [] });
    expect(h.changes()).toBe(1);
  });

  test('recurses into folders, keeps only supported formats, and disambiguates same-named files', () => {
    const src = tmpDir('localkb-src-');
    writeSources(src, { 'x/报告.md': '一', 'y/报告.md': '二', 'y/图.png': 'png', 'y/.hidden.md': '隐藏' });
    const h = makeService();
    const res = h.service.addFiles([src]);
    expect(res.added).toBe(2);
    // 显示名在库内唯一（整理/归位与云端配对都按文件名索引），两个不同目录的同名文件各自留名。
    expect(h.service.getState().documents.map((d) => d.name).sort()).toEqual(['报告 (2).md', '报告.md']);
    const paths = h.service.getState().documents.map((d) => d.filePath);
    expect(new Set(paths).size).toBe(2);
  });

  test('identical content from two different paths becomes two independent records', () => {
    const src = tmpDir('localkb-src-');
    const [a, duplicate] = writeSources(src, { 'x/原件.md': '同样的内容', 'y/副本.md': '同样的内容' });
    const h = makeService();
    // 判重口径是路径，不是内容：内容相同也各自入库，由冲突检查的「文档重复」让用户选择保留哪份。
    expect(h.service.addFiles([a, duplicate])).toEqual({ added: 2, skipped: 0, failed: [] });
    const [first, second] = h.service.getState().documents;
    expect(first.contentHash).toBe(second.contentHash);
    expect(first.filePath).not.toBe(second.filePath);
    expect([first.name, second.name]).toEqual(['原件.md', '副本.md']);
  });

  test('adding 230 documents stays fast', () => {
    const src = tmpDir('localkb-src-');
    const files: Record<string, string> = {};
    for (let i = 0; i < 230; i += 1) {
      files[`doc-${i}.md`] = `> 钉钉原文：https://alidocs.dingtalk.com/${i}  最后更新：2024-01-02\n${'正文'.repeat(500)}`;
    }
    writeSources(src, files);
    const h = makeService();
    const t0 = Date.now();
    expect(h.service.addFiles([src]).added).toBe(230);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(h.service.getState().documents.every((d) => d.dateMs === new Date(2024, 0, 2).getTime())).toBe(true);
  });
});

describe('refreshing a document from its source', () => {
  test('updates hash and metadata in place, keeps identity and placement, and skips unchanged bytes', () => {
    const src = tmpDir('localkb-src-');
    const [a] = writeSources(src, { 'a.md': '第一版内容' });
    const h = makeService();
    h.service.addFiles([a]);
    const original = docByName(h, 'a.md');
    const originalHash = original.contentHash;
    h.service.moveDocument(original.id, null, '日常整理');
    const eventAfterMove = docByName(h, 'a.md').eventId;
    expect(eventAfterMove).toBeTruthy();

    // 未变化的内容：no-op，不推送。
    const changesBefore = h.changes();
    expect(h.service.refreshDocumentFromSource(original.id, a)).toBeNull();
    expect(h.changes()).toBe(changesBefore);

    fs.writeFileSync(a, '第二版内容，与第一版不同。');
    const updated = h.service.refreshDocumentFromSource(original.id, a);
    expect(updated).not.toBeNull();
    expect(updated?.id).toBe(original.id); // 身份不变 → 分类不被破坏
    // 读到的就是源文件本身（没有副本要覆盖）。
    expect(fs.readFileSync(updated!.filePath, 'utf8')).toBe('第二版内容，与第一版不同。');
    const after = docByName(h, 'a.md');
    expect(after.eventId).toBe(eventAfterMove);
    expect(after.contentHash).not.toBe(originalHash);
    expect(after.sizeBytes).toBe(fs.statSync(a).size);
    expect(h.changes()).toBeGreaterThan(changesBefore);

    // 未知文档与缺失来源：no-op。
    expect(h.service.refreshDocumentFromSource('missing', a)).toBeNull();
    expect(h.service.refreshDocumentFromSource(original.id, path.join(src, 'gone.md'))).toBeNull();
    expect(h.service.refreshDocumentFromSource(original.id, src)).toBeNull();
  });
});

describe('removing documents', () => {
  test('removes the record, keeps the source file, drops empty folders and reports unknown ids', async () => {
    const src = tmpDir('localkb-src-');
    const paths = writeSources(src, { 'a.md': '一', 'b.md': '二' });
    const h = makeService();
    h.service.addFiles(paths);
    await organizeLibrary(h);
    const a = docByName(h, 'a.md');
    expect(h.service.getState().events).toHaveLength(1);

    expect(h.service.removeDocument(a.id)).toBe(true);
    expect(fs.existsSync(paths[0])).toBe(true); // 源文件不动
    expect(h.service.getState().documents.map((d) => d.name)).toEqual(['b.md']);
    expect(vectorIds(h.db)).toEqual([docByName(h, 'b.md').id]);

    h.service.removeDocument(docByName(h, 'b.md').id);
    expect(h.service.getState().events).toEqual([]);
    expect(h.service.getState().categories).toEqual([]);
    expect(h.service.removeDocument('missing')).toBe(false);
  });

  test('notifies the document-removed hook only for actually deleted documents', async () => {
    const src = tmpDir('localkb-src-');
    const paths = writeSources(src, { 'a.md': '一', 'b.md': '二' });
    const removed: LocalKbDocument[] = [];
    const h = makeService({ onDocumentRemoved: (doc) => removed.push(doc) });
    h.service.addFiles(paths);
    const a = docByName(h, 'a.md');

    expect(h.service.removeDocument('missing')).toBe(false);
    expect(removed).toHaveLength(0);

    expect(h.service.removeDocument(a.id)).toBe(true);
    expect(removed).toHaveLength(1);
    expect(removed[0]).toMatchObject({ id: a.id, name: 'a.md', contentHash: a.contentHash });

    h.service.removeDocument(docByName(h, 'b.md').id);
    expect(removed).toHaveLength(2);
    expect(removed[1].name).toBe('b.md');
  });
});

describe('persistence', () => {
  test('documents, folders and the organized time survive a restart on the same database', async () => {
    const src = tmpDir('localkb-src-');
    const h = makeService();
    h.service.addFiles(writeSources(src, { 'a.md': '一', 'b.md': '二' }));
    await organizeLibrary(h);
    const before = h.service.getState();

    const reopened = makeService({ db: h.db });
    const after = reopened.service.getState();
    expect(after.documents.map((d) => d.name)).toEqual(before.documents.map((d) => d.name));
    expect(after.documents[0].filePath).toBe(before.documents[0].filePath);
    expect(after.events.map((e) => e.name)).toEqual(before.events.map((e) => e.name));
    expect(after.categories.map((c) => c.name)).toEqual(before.categories.map((c) => c.name));
    expect(after.organizedAt).toBe(before.organizedAt);
  });

  test('a library never organized stays unorganized after a restart, so new documents wait instead of going to 其他', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const src = tmpDir('localkb-src-');
    const h = makeService();
    h.service.addFiles(writeSources(src, { 'a.md': '一' }));
    h.service.removeDocument(docByName(h, 'a.md').id);

    const reopened = makeService({ db: h.db });
    expect(reopened.service.getState().organizedAt).toBeNull();
    reopened.service.addFiles(writeSources(src, { 'b.md': '二', 'c.md': '三' }));
    vi.advanceTimersByTime(10_000);
    expect(reopened.service.getState().job).toBeNull();
    expect(reopened.service.getState().categories).toEqual([]);
    expect(reopened.service.getState().documents.map((d) => d.status)).toEqual([LocalKbDocStatus.New, LocalKbDocStatus.New]);
  });

  test('an unorganized time saved as an empty string by older builds reads back as never organized', () => {
    const h = makeService();
    h.db.prepare('INSERT INTO local_kb_meta (key, value) VALUES (?, ?)').run('organizedAt', '');
    expect(makeService({ db: h.db }).service.getState().organizedAt).toBeNull();
  });

  test('removing every document of an organized library returns it to never organized', async () => {
    const src = tmpDir('localkb-src-');
    const h = makeService();
    h.service.addFiles(writeSources(src, { 'a.md': '一', 'b.md': '二' }));
    await organizeLibrary(h);
    expect(h.service.getState().organizedAt).not.toBeNull();

    h.service.removeDocument(docByName(h, 'a.md').id);
    expect(h.service.getState().organizedAt).not.toBeNull();
    h.service.removeDocument(docByName(h, 'b.md').id);
    expect(h.service.getState().organizedAt).toBeNull();
    expect(makeService({ db: h.db }).service.getState().organizedAt).toBeNull();

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    h.service.addFiles(writeSources(src, { 'c.md': '三' }));
    vi.advanceTimersByTime(10_000);
    expect(h.service.getState().job?.kind).toBe(LocalKbJobKind.Organize);
    expect(docByName(h, 'c.md').status).toBe(LocalKbDocStatus.New);
  });

  test('a fresh database starts empty and stays empty until something is added', () => {
    const h = makeService();
    expect(h.service.getState()).toEqual({
      documents: [], categories: [], events: [], organizedAt: null, job: null, canUndoOrganize: false, splitSuggestions: [],
    });
    expect(h.changes()).toBe(0);
  });
});

describe('who produced a document', () => {
  test('documents added by hand are the user\'s; an explicit origin is honoured', () => {
    const src = tmpDir('localkb-src-');
    const [picked, agentFile] = writeSources(src, { 'picked.md': '一', 'agent.md': '二' });
    const h = makeService();
    expect(h.service.addFiles([picked]).added).toBe(1);
    expect(h.service.addFiles([agentFile], () => LocalKbDocOrigin.Agent).added).toBe(1);
    expect(docByName(h, 'picked.md').origin).toBe(LocalKbDocOrigin.User);
    expect(docByName(h, 'agent.md').origin).toBe(LocalKbDocOrigin.Agent);
  });
});

describe('renaming', () => {
  test('trims names, rejects empty or unknown ones, persists and pushes', async () => {
    const src = tmpDir('localkb-src-');
    const h = makeService();
    h.service.addFiles(writeSources(src, { 'a.md': '一', 'b.md': '二' }));
    await organizeLibrary(h);
    const ev = h.service.getState().events[0];
    const cat = h.service.getState().categories[0];
    const before = h.changes();

    h.service.renameEvent(ev.id, '  新名字  ');
    h.service.renameCategory(cat.id, '\t新类目 ');
    expect(h.service.getState().events[0].name).toBe('新名字');
    expect(h.service.getState().categories[0].name).toBe('新类目');
    expect(h.changes()).toBe(before + 2);

    expect(() => h.service.renameEvent(ev.id, '   ')).toThrow('名称不能为空');
    expect(() => h.service.renameCategory(cat.id, '')).toThrow('名称不能为空');
    expect(() => h.service.renameEvent('nope', '名字')).toThrow();
    expect(() => h.service.renameCategory('nope', '名字')).toThrow();
    expect(h.service.getState().events[0].name).toBe('新名字');

    const reopened = makeService({ db: h.db });
    expect(reopened.service.getState().events[0].name).toBe('新名字');
    expect(reopened.service.getState().categories[0].name).toBe('新类目');
  });
});

describe('organize and place', () => {
  test('organize reports countable progress and places every document', async () => {
    const src = tmpDir('localkb-src-');
    const files: Record<string, string> = {};
    for (let i = 0; i < 12; i += 1) files[`d${i}.md`] = `第 ${i} 篇`;
    const h = makeService();
    h.service.addFiles(writeSources(src, files));
    const job = await organizeLibrary(h);
    expect(job.progress).toBeNull();
    expect(job.step).toBeNull();

    const seen = (step: string) => h.jobs.filter((j) => j?.step === step && j.progress).map((j) => j!.progress);
    expect(seen(LocalKbJobStep.ReadText).at(-1)).toEqual({ done: 12, total: 12 });
    expect(seen(LocalKbJobStep.Embed).at(-1)).toEqual({ done: 12, total: 12 });
    expect(seen(LocalKbJobStep.Subdivide)).toEqual([{ done: 0, total: 1 }, { done: 1, total: 1 }]);
    expect(seen(LocalKbJobStep.Types)).toEqual([{ done: 0, total: 1 }, { done: 1, total: 1 }]);

    const state = h.service.getState();
    expect(state.organizedAt).not.toBeNull();
    expect(state.documents.every((d) => d.status === LocalKbDocStatus.Placed && d.type === '方案')).toBe(true);
    expect(state.events.map((e) => e.name)).toEqual(['事一']);
    expect(state.categories.map((c) => c.name)).toEqual(['类目一']);
  });

  test('placement uses dateMs, the same date organize used', async () => {
    const src = tmpDir('localkb-src-');
    const h = makeService({ autoPlace: false });
    h.service.addFiles(writeSources(src, {
      'a.md': '> 钉钉原文：https://x  最后更新：2021-02-03\n一',
      'b.md': '> 钉钉原文：https://x  最后更新：2021-04-05\n二',
    }));
    await organizeLibrary(h);
    expect(h.chat.calls.find((c) => c.tag === 'types')!.prompt).toContain('修改时间：2021-02-03');
    h.service.addFiles(writeSources(src, { 'c.md': '三' }));
    h.service.startPlacePending();
    expect((await h.waitJobEnd()).status).toBe(LocalKbJobStatus.Done);
    const prompt = h.chat.calls.find((c) => c.tag === 'place_b')!.prompt;
    expect(prompt).toContain('修改时间 2021-02-03 到 2021-04-05');
    expect(docByName(h, 'c.md').status).toBe(LocalKbDocStatus.Placed);
    const placeJobs = h.jobs.filter((j) => j?.kind === LocalKbJobKind.Place && j.step === LocalKbJobStep.Place);
    expect(placeJobs.at(-1)?.progress).toEqual({ done: 1, total: 1 });
  });

  test('documents whose source file is gone are skipped and reported', async () => {
    const src = tmpDir('localkb-src-');
    const h = makeService({ autoPlace: false });
    const [a, b] = writeSources(src, { 'a.md': '一', 'b.md': '二' });
    h.service.addFiles([a, b]);
    fs.rmSync(b);

    h.service.startOrganizeAll();
    const job = await h.waitJobEnd();
    expect(job.status).toBe(LocalKbJobStatus.Done);
    expect(job.missingSourceCount).toBe(1);
    // 记录仍然留着：删不删由用户决定。
    expect(h.service.getState().documents).toHaveLength(2);
  });
});

describe('folders created after organize', () => {
  async function placeLora(h: Harness): Promise<void> {
    const src = tmpDir('localkb-src-');
    h.service.addFiles(writeSources(src, { 'a.md': '一', 'b.md': '二' }));
    await organizeLibrary(h);
    h.service.addFiles(writeSources(src, { 'lora.md': 'LoRA 微调笔记' }, Date.UTC(2024, 5, 1)));
    h.service.startPlacePending();
    expect((await h.waitJobEnd()).status).toBe(LocalKbJobStatus.Done);
  }

  test('a folder created during placement gets a category and a description', async () => {
    const h = makeService({ autoPlace: false });
    await placeLora(h);
    const state = h.service.getState();
    const ev = state.events.find((e) => e.id === docByName(h, 'lora.md').eventId)!;
    expect(ev.name).toBe('模型微调');
    expect(ev.categoryId).toBe(state.categories.find((c) => c.name === '类目一')!.id);
    expect(ev.desc).toBe('训练模型的笔记');
    expect(state.categories.some((c) => c.id === LOCAL_KB_NEW_CATEGORY_ID)).toBe(false);
    expect(h.chat.calls.find((c) => c.tag === 'place_category')!.prompt).toContain('[0] 模型微调：lora.md');
  });

  test('without a model answer the folder goes to the nearest category', async () => {
    const h = makeService({ autoPlace: false });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    h.chat.hold = async (req) => {
      if (req.tag === 'place_category') throw new Error('gateway down');
    };
    await placeLora(h);
    const state = h.service.getState();
    const ev = state.events.find((e) => e.id === docByName(h, 'lora.md').eventId)!;
    expect(ev.categoryId).toBe(state.categories.find((c) => c.name === '类目一')!.id);
    expect(ev.desc).toBe('');
    expect(state.categories.some((c) => c.id === LOCAL_KB_NEW_CATEGORY_ID)).toBe(false);
  });

  test('a folder created by hand in 「移到」 stays in the category the document came from', async () => {
    const src = tmpDir('localkb-src-');
    const h = makeService({ autoPlace: false });
    h.service.addFiles(writeSources(src, { 'a.md': '一', 'b.md': '二' }));
    await organizeLibrary(h);
    const a = docByName(h, 'a.md');
    const from = h.service.getState().events.find((e) => e.id === a.eventId)!;
    expect(h.service.moveDocument(a.id, null, '新的事')).toBe(true);
    const state = h.service.getState();
    const ev = state.events.find((e) => e.name === '新的事')!;
    expect(ev.categoryId).toBe(from.categoryId);
    expect(state.categories.some((c) => c.id === LOCAL_KB_NEW_CATEGORY_ID)).toBe(false);
  });
});

describe('cancelling', () => {
  test('a cancelled organize leaves the existing folders untouched', async () => {
    const src = tmpDir('localkb-src-');
    const h = makeService({ autoPlace: false });
    h.service.addFiles(writeSources(src, { 'a.md': '一', 'b.md': '二', 'c.md': '三' }));
    await organizeLibrary(h);
    const c = docByName(h, 'c.md');
    h.service.moveDocument(c.id, null, '手动建的');
    const before = JSON.stringify(h.service.getState().documents) + JSON.stringify(h.service.getState().events)
      + JSON.stringify(h.service.getState().categories);
    const organizedAt = h.service.getState().organizedAt;

    let entered!: () => void;
    const refineStarted = new Promise<void>((r) => { entered = r; });
    h.chat.hold = (req) => {
      if (req.tag !== 'm1_refine') return Promise.resolve();
      entered();
      return untilAborted(req);
    };
    h.service.startOrganizeAll();
    await refineStarted;
    expect(h.service.cancelJob()).toBe(true);
    const job = await h.waitJobEnd();
    expect(job.status).toBe(LocalKbJobStatus.Cancelled);
    expect(job.error).toBeNull();
    const after = JSON.stringify(h.service.getState().documents) + JSON.stringify(h.service.getState().events)
      + JSON.stringify(h.service.getState().categories);
    expect(after).toBe(before);
    expect(h.service.getState().organizedAt).toBe(organizedAt);
    expect(h.chat.calls.filter((r) => r.tag === 'm1_top')).toHaveLength(1);
    expect(h.service.cancelJob()).toBe(false);
  });

  test('a cancelled placement keeps the documents already placed; the rest stay new', async () => {
    const src = tmpDir('localkb-src-');
    const h = makeService({ autoPlace: false });
    h.service.addFiles(writeSources(src, { 'a.md': '一', 'b.md': '二' }));
    await organizeLibrary(h);
    h.service.addFiles(writeSources(src, { 'n1.md': '新一', 'n2.md': '新二', 'n3.md': '新三' }, Date.UTC(2025, 0, 1)));

    let entered!: () => void;
    const secondStarted = new Promise<void>((r) => { entered = r; });
    h.chat.hold = (req, nth) => {
      if (req.tag !== 'place_b' || nth < 2) return Promise.resolve();
      entered();
      return untilAborted(req);
    };
    h.service.startPlacePending();
    await secondStarted;
    h.service.cancelJob();
    const job = await h.waitJobEnd();
    expect(job.status).toBe(LocalKbJobStatus.Cancelled);
    const status = (name: string) => docByName(h, name).status;
    expect([status('n1.md'), status('n2.md'), status('n3.md')])
      .toEqual([LocalKbDocStatus.Placed, LocalKbDocStatus.New, LocalKbDocStatus.New]);
    expect(h.chat.calls.filter((r) => r.tag === 'place_b')).toHaveLength(2);

    const reopened = makeService({ db: h.db });
    expect(reopened.service.getState().documents.filter((d) => d.status === LocalKbDocStatus.New).map((d) => d.name))
      .toEqual(['n2.md', 'n3.md']);
  });
});

describe('auto placement', () => {
  const fakeTimers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });

  async function organizedHarness(opts: Parameters<typeof makeService>[0] = {}) {
    const src = tmpDir('localkb-src-');
    const h = makeService(opts);
    h.service.addFiles(writeSources(src, { 'a.md': '一', 'b.md': '二' }));
    await organizeLibrary(h);
    return { h, src };
  }

  test('starts 3 seconds after new documents are added', async () => {
    fakeTimers();
    const { h, src } = await organizedHarness();
    h.service.addFiles(writeSources(src, { 'c.md': '三' }));
    vi.advanceTimersByTime(2999);
    expect(h.service.getState().job?.kind).toBe(LocalKbJobKind.Organize);
    vi.advanceTimersByTime(1);
    expect(h.service.getState().job).toMatchObject({ kind: LocalKbJobKind.Place, status: LocalKbJobStatus.Running });
    expect((await h.waitJobEnd()).status).toBe(LocalKbJobStatus.Done);
    expect(docByName(h, 'c.md').status).toBe(LocalKbDocStatus.Placed);
  });

  test('does not start before the first organize, or without a model config', async () => {
    fakeTimers();
    const src = tmpDir('localkb-src-');
    let cfg: DocClassifyModelConfig | null = MODEL_CONFIG;
    const h = makeService({ modelConfig: () => cfg });
    h.service.addFiles(writeSources(src, { 'a.md': '一' }));
    vi.advanceTimersByTime(10_000);
    expect(h.service.getState().job).toBeNull();

    await organizeLibrary(h);
    cfg = null;
    h.service.addFiles(writeSources(src, { 'b.md': '二' }));
    vi.advanceTimersByTime(10_000);
    expect(h.service.getState().job?.kind).toBe(LocalKbJobKind.Organize);

    // 模型配置回来后，等待中的新文档会被自动归位。
    cfg = MODEL_CONFIG;
    h.service.addFiles(writeSources(src, { 'c.md': '三' }));
    vi.advanceTimersByTime(3000);
    expect(h.service.getState().job?.kind).toBe(LocalKbJobKind.Place);
    await h.waitJobEnd();
    expect(docByName(h, 'c.md').status).toBe(LocalKbDocStatus.Placed);
  });

  test('documents added while a job runs are placed after it finishes', async () => {
    fakeTimers();
    const { h, src } = await organizedHarness();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    h.chat.hold = (req) => (req.tag === 'm1_refine' ? gate : Promise.resolve());
    h.service.startOrganizeAll();
    h.service.addFiles(writeSources(src, { 'late.md': '晚到的' }, Date.UTC(2025, 0, 1)));
    vi.advanceTimersByTime(3000);
    expect(h.service.getState().job?.kind).toBe(LocalKbJobKind.Rebuild);
    release();
    await h.waitJobEnd();
    expect(docByName(h, 'late.md').status).toBe(LocalKbDocStatus.New);
    vi.advanceTimersByTime(3000);
    expect(h.service.getState().job).toMatchObject({ kind: LocalKbJobKind.Place, status: LocalKbJobStatus.Running });
    await h.waitJobEnd();
    expect(docByName(h, 'late.md').status).toBe(LocalKbDocStatus.Placed);
  });

  test('a failed placement is not retried right away', async () => {
    fakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { h, src } = await organizedHarness();
    h.chat.hold = (req) => (req.tag === 'place_b' ? Promise.reject(new Error('gateway down')) : Promise.resolve());
    h.service.addFiles(writeSources(src, { 'c.md': '三' }));
    vi.advanceTimersByTime(3000);
    expect((await h.waitJobEnd()).status).toBe(LocalKbJobStatus.Failed);
    const placeCalls = h.chat.calls.filter((c) => c.tag === 'place_b').length;

    h.service.addFiles(writeSources(src, { 'd.md': '四' }));
    vi.advanceTimersByTime(60_000);
    expect(h.service.getState().job?.status).toBe(LocalKbJobStatus.Failed);
    expect(h.chat.calls.filter((c) => c.tag === 'place_b')).toHaveLength(placeCalls);

    // A manual run is still allowed and clears the back-off.
    h.chat.hold = null;
    h.service.startPlacePending();
    expect((await h.waitJobEnd()).status).toBe(LocalKbJobStatus.Done);
    expect(docByName(h, 'd.md').status).toBe(LocalKbDocStatus.Placed);
  });
});

const directory = (h: Harness) => structuredClone(new LocalKbStore(h.db).load());

const eventReply = (name: string, ids: number[]) => ({ 名称: name, 说明: name, 文档: ids, 调整: '保持' });

async function withInbox(): Promise<{ h: Harness; src: string; before: ReturnType<typeof directory> }> {
  const src = tmpDir('localkb-inbox-');
  const h = makeService({ autoPlace: false });
  h.service.addFiles(writeSources(src, { 'a.md': '项目', 'b.md': '项目' }));
  await organizeLibrary(h);
  h.service.addFiles(writeSources(src, { 'new.md': '项目' }));
  return { h, src, before: directory(h) };
}

describe('incremental organizing', () => {
  test('routes only New, rejected and Other documents through placement and preserves existing and Manual entries', async () => {
    const src = tmpDir('localkb-m2-');
    const h = makeService({ autoPlace: false });
    h.service.addFiles(writeSources(src, {
      'kept-a.md': '保留', 'kept-b.md': '保留', 'other.md': '归错类目', 'manual.md': '手动',
    }));
    h.chat.reply = (req) => {
      if (req.tag === 'm1_refine') {
        return { 目录: [eventReply('项目', [0, 1]), eventReply('原事', [2, 3])] };
      }
      if (req.tag === 'm1_top') return { 类目: [{ 名称: '工作', 事: [0] }, { 名称: OTHER_CATEGORY_NAME, 事: [1] }] };
      return fakeReply(req);
    };
    await organizeLibrary(h);
    const manual = docByName(h, 'manual.md');
    h.service.moveDocument(manual.id, manual.eventId);
    h.service.addFiles(writeSources(src, { 'rejected.md': '未给出选择' }));
    h.chat.reply = (req) => req.tag === 'place_b' ? '无法判断' : fakeReply(req);
    h.service.startPlacePending();
    expect((await h.waitJobEnd()).status).toBe(LocalKbJobStatus.Done);
    expect(docByName(h, 'rejected.md')).toMatchObject({
      status: LocalKbDocStatus.Pending, suggestion: { action: LocalKbPlaceAction.AutoCreate },
    });
    h.service.addFiles(writeSources(src, { 'new.md': '项目' }));

    const before = directory(h);
    h.chat.calls.length = 0;
    h.chat.reply = fakeReply;
    const job = await organizeLibrary(h);
    expect(job.organizeSummary).toEqual({ placed: 3, created: 0, suggestions: 0 });
    expect(h.chat.calls.filter((call) => call.tag === 'm1_refine')).toHaveLength(0);
    const asked = h.chat.calls.filter((call) => call.tag === 'place_b')
      .map((call) => /^文件名：(.+)$/m.exec(call.prompt)?.[1]).sort();
    expect(asked).toEqual(['new.md', 'other.md', 'rejected.md']);
    expect(directory(h).categories).toEqual(before.categories);
    expect(directory(h).events).toEqual(before.events);
    for (const doc of before.documents.filter((d) => ['kept-a.md', 'kept-b.md', 'manual.md'].includes(d.name))) {
      expect(docByName(h, doc.name)).toEqual(doc);
    }
    for (const name of asked) {
      expect(docByName(h, name!)).toMatchObject({ eventId: docByName(h, 'kept-a.md').eventId, status: LocalKbDocStatus.Placed });
    }
  });

  test('one leftover becomes its own named folder in a model-selected new category', async () => {
    const { h } = await withInbox();
    h.chat.calls.length = 0;
    h.chat.reply = (req) => {
      if (req.tag === 'place_b') return { 选择: 0, 新目录名: '独立项目', 理由: '另一件事' };
      if (req.tag === 'place_category') return [{ id: 0, 类目: -1, 新类目名: '新类目', 说明: '单篇项目' }];
      return fakeReply(req);
    };
    const job = await organizeLibrary(h);
    const { events, categories } = h.service.getState();
    const created = events.find((e) => e.id === docByName(h, 'new.md').eventId);
    expect(job.organizeSummary).toEqual({ placed: 0, created: 1, suggestions: 0 });
    expect(created).toMatchObject({ name: '独立项目', direct: false, desc: '单篇项目' });
    expect(categories.find((c) => c.id === created?.categoryId)?.name).toBe('新类目');
    expect(h.chat.calls.filter((call) => call.tag === 'm1_refine')).toHaveLength(0);
  });

  test('groups two leftovers together, including a refusal, and falls back to vector categories', async () => {
    const { h, src, before } = await withInbox();
    h.service.addFiles(writeSources(src, { 'refuse.md': 'LoRA' }));
    h.chat.calls.length = 0;
    h.chat.reply = (req) => {
      if (req.tag !== 'place_b') return fakeReply(req);
      return req.prompt.includes('文件名：refuse.md')
        ? '无法判断' : { 选择: 0, 新目录名: '组前的名称', 理由: '另一件事' };
    };
    h.chat.hold = async (req) => {
      if (req.tag === 'place_category') throw new Error('model unavailable');
    };
    const job = await organizeLibrary(h);
    expect(job.organizeSummary).toEqual({ placed: 0, created: 1, suggestions: 0 });
    const refine = h.chat.calls.filter((call) => call.tag === 'm1_refine');
    expect(refine).toHaveLength(1);
    expect(docIds(refine[0].prompt)).toEqual([0, 1]);
    expect(refine[0].prompt).not.toContain('文件名：a.md');
    const a = docByName(h, 'new.md');
    expect(a.eventId).toBe(docByName(h, 'refuse.md').eventId);
    expect(h.service.getState().events.find((e) => e.id === a.eventId)).toMatchObject({
      name: '事一', categoryId: before.categories[0].id,
    });
  });

  test('with no candidates, leaves the tree, documents, timestamp and vectors untouched', async () => {
    const { h } = await withInbox();
    await organizeLibrary(h);
    const before = directory(h);
    const calls = h.chat.calls.length;
    const embeds = h.embed.calls;
    const job = await organizeLibrary(h);
    expect(job.organizeSummary).toEqual({ placed: 0, created: 0, suggestions: 0 });
    expect(directory(h)).toEqual(before);
    expect(h.chat.calls).toHaveLength(calls);
    expect(h.embed.calls).toBe(embeds);
  });

  test('uses full organizing if a previous timestamp exists but no real category exists', async () => {
    const h = makeService({ autoPlace: false });
    const src = tmpDir('localkb-no-category-');
    h.service.addFiles(writeSources(src, { 'a.md': '新文档' }));
    const store = new LocalKbStore(h.db);
    const state = store.load();
    store.save({ ...state, organizedAt: Date.now(), categories: [{ id: LOCAL_KB_NEW_CATEGORY_ID, name: '' }] }, store.loadReview());
    h.service.dispose();
    const restarted = makeService({ db: h.db, autoPlace: false });
    expect((await organizeLibrary(restarted)).organizeSummary).toBeUndefined();
    expect(restarted.service.getState().categories.map((c) => c.name)).toEqual(['类目一']);
    expect(restarted.chat.calls.some((call) => call.tag === 'm1_refine')).toBe(true);
  });

  test('keeps concurrent manual edits and applies no partial incremental result', async () => {
    const { h } = await withInbox();
    let entered!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    h.chat.hold = (req) => {
      if (req.tag !== 'place_b') return Promise.resolve();
      entered();
      return gate;
    };
    h.service.startOrganize();
    await started;
    h.service.renameEvent(docByName(h, 'a.md').eventId!, '手动改名');
    const afterEdit = directory(h);
    release();
    expect((await h.waitJobEnd()).status).toBe(LocalKbJobStatus.Failed);
    expect(directory(h)).toEqual(afterEdit);
    expect(h.service.getState().canUndoOrganize).toBe(false);
  });
});

describe('rebuilding everything', () => {
  test('rebuild reorganizes every document, including manual placements, as its own job kind', async () => {
    const { h } = await withInbox();
    await organizeLibrary(h);
    const manual = docByName(h, 'a.md');
    h.service.moveDocument(manual.id, null, '手动文件夹');
    expect(docByName(h, 'a.md').status).toBe(LocalKbDocStatus.Manual);
    h.chat.calls.length = 0;
    h.service.startOrganizeAll();
    const job = await h.waitJobEnd();
    expect(job).toMatchObject({ kind: LocalKbJobKind.Rebuild, status: LocalKbJobStatus.Done });
    expect(job.organizeSummary).toBeUndefined();
    expect(h.chat.calls.some((call) => call.tag === 'm1_refine')).toBe(true);
    const { documents, events } = h.service.getState();
    expect(documents.every((doc) => doc.status === LocalKbDocStatus.Placed)).toBe(true);
    expect(events.map((e) => e.name)).not.toContain('手动文件夹');
  });

});

const splitReply = (req: ChatRequest) => {
  const ids = docIds(req.prompt);
  return { 决定: '拆', 新事: [{ 名称: '第一期', 说明: '第一期的材料', 文档: ids.slice(0, 2) }], 保留: ids.slice(2) };
};

/** Library whose first organize makes `count` folders of `size` documents; `firstRun` is the split review answer. */
function largeFolders(firstRun: 'keep' | 'split' | 'fail' = 'keep', count = 1, size = 26): { h: Harness; src: string } {
  const src = tmpDir('localkb-large-');
  const h = makeService({ autoPlace: false });
  const files = Object.fromEntries(Array.from({ length: count * size }, (_, i) => [`doc-${i}.md`, `文档 ${i}`]));
  h.service.addFiles(writeSources(src, files));
  if (firstRun === 'fail') vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  h.chat.reply = (req) => {
    if (req.tag === SPLIT_MODEL_TAG && firstRun === 'split') return splitReply(req);
    if (req.tag === SPLIT_MODEL_TAG && firstRun === 'fail') throw new Error('model unavailable');
    if (req.tag !== 'm1_refine') return fakeReply(req);
    const ids = docIds(req.prompt);
    return { 目录: Array.from({ length: count }, (_, i) => eventReply(`项目 ${i}`, ids.slice(i * size, (i + 1) * size))) };
  };
  return { h, src };
}

/** The first review fails, so the next organize on the same folders produces one suggestion per folder. */
async function withSplitSuggestions(count = 1): Promise<{ h: Harness; src: string }> {
  const { h, src } = largeFolders('fail', count);
  await organizeLibrary(h);
  h.chat.reply = (req) => req.tag === SPLIT_MODEL_TAG ? splitReply(req) : fakeReply(req);
  const job = await organizeLibrary(h);
  expect(job.organizeSummary).toEqual({ placed: 0, created: 0, suggestions: count });
  expect(h.service.getState().splitSuggestions).toHaveLength(count);
  return { h, src };
}

const splitCalls = (h: Harness) => h.chat.calls.filter((req) => req.tag === SPLIT_MODEL_TAG).length;

describe('large folder split suggestions', () => {
  test('the first organize applies the split; a 25-document folder is never sent for review', async () => {
    const eligible = largeFolders('split');
    const job = await organizeLibrary(eligible.h);
    const { documents, events, categories, splitSuggestions } = eligible.h.service.getState();
    expect(job.organizeSummary).toBeUndefined();
    expect(splitSuggestions).toEqual([]);
    expect(events.map((e) => e.name)).toEqual(['第一期', '项目 0']);
    expect(events.every((event) => event.categoryId === categories[0].id)).toBe(true);
    expect(events.map((event) => documents.filter((doc) => doc.eventId === event.id).length)).toEqual([2, 24]);

    const threshold = largeFolders('split', 1, 25);
    await organizeLibrary(threshold.h);
    expect(splitCalls(threshold.h)).toBe(0);
  });

  test('explicit rebuild replaces manual placements and applies splits without a suggestion', async () => {
    const { h } = largeFolders();
    await organizeLibrary(h);
    h.service.moveDocument(docByName(h, 'doc-0.md').id, null, '手动文件夹');
    h.chat.reply = (req) => req.tag === SPLIT_MODEL_TAG ? splitReply(req) : fakeReply(req);
    h.service.startOrganizeAll();
    expect(await h.waitJobEnd()).toMatchObject({ kind: LocalKbJobKind.Rebuild, status: LocalKbJobStatus.Done });
    expect(docByName(h, 'doc-0.md').status).toBe(LocalKbDocStatus.Placed);
    expect(h.service.getState().events.map((e) => e.name)).toEqual(['第一期', '事一']);
    expect(h.service.getState().splitSuggestions).toEqual([]);
  });

  test('a folder the model keeps is not asked again until its documents change', async () => {
    const { h, src } = largeFolders();
    await organizeLibrary(h);
    expect(splitCalls(h)).toBe(1);
    await organizeLibrary(h);
    expect(splitCalls(h)).toBe(1);
    h.service.dispose();
    const restarted = makeService({ db: h.db, autoPlace: false });
    await organizeLibrary(restarted);
    expect(splitCalls(restarted)).toBe(0);
    restarted.service.addFiles(writeSources(src, { 'joins.md': '项目 0' }));
    await organizeLibrary(restarted);
    expect(docByName(restarted, 'joins.md').eventId).toBe(docByName(restarted, 'doc-0.md').eventId);
    expect(splitCalls(restarted)).toBe(1);
  });

  test('manual members protect a large folder from automatic split review', async () => {
    const { h } = largeFolders('fail');
    await organizeLibrary(h);
    const doc = docByName(h, 'doc-0.md');
    h.service.moveDocument(doc.id, doc.eventId);
    const before = directory(h);
    h.chat.calls.length = 0;
    h.chat.reply = (req) => req.tag === SPLIT_MODEL_TAG ? splitReply(req) : fakeReply(req);
    await organizeLibrary(h);
    expect(splitCalls(h)).toBe(0);
    expect(directory(h)).toEqual(before);
  });

  test('suggestions survive restart; accepting one keeps its category and can be undone', async () => {
    const { h } = await withSplitSuggestions(2);
    const before = directory(h);
    const { splitSuggestions } = h.service.getState();
    h.service.dispose();
    const restarted = makeService({ db: h.db, autoPlace: false });
    expect(restarted.service.getState().splitSuggestions).toEqual(splitSuggestions);
    const [suggestion, other] = splitSuggestions;
    const moved = suggestion.parts[0].documentIds;
    expect(restarted.service.acceptSplitSuggestions(suggestion.eventId)).toBe(true);
    const after = restarted.service.getState();
    const created = after.events.find((e) => e.name === '第一期');
    expect(created?.categoryId).toBe(before.events.find((e) => e.id === suggestion.eventId)?.categoryId);
    expect(after.documents.filter((d) => d.eventId === created?.id).map((d) => d.id).sort()).toEqual([...moved].sort());
    expect(after.splitSuggestions).toEqual([other]);
    expect(after.canUndoOrganize).toBe(true);
    expect(restarted.service.undoOrganize()).toBe(true);
    expect(directory(restarted)).toEqual(before);
    expect(restarted.service.getState().splitSuggestions).toEqual(splitSuggestions);
    expect(restarted.service.undoOrganize()).toBe(false);
  });

  test('accepts all suggestions in one undoable update', async () => {
    const { h } = await withSplitSuggestions(2);
    const before = directory(h);
    expect(h.service.acceptSplitSuggestions()).toBe(true);
    expect(h.service.getState().events).toHaveLength(4);
    expect(h.service.getState().splitSuggestions).toEqual([]);
    expect(h.service.undoOrganize()).toBe(true);
    expect(directory(h)).toEqual(before);
    expect(h.service.getState().splitSuggestions).toHaveLength(2);
  });

  test('ignoring a suggestion persists, keeps the folder unchanged and keeps the undo', async () => {
    const { h } = await withSplitSuggestions();
    const before = directory(h);
    const [suggestion] = h.service.getState().splitSuggestions;
    expect(h.service.ignoreSplitSuggestion(suggestion.eventId)).toBe(true);
    expect(h.service.ignoreSplitSuggestion(suggestion.eventId)).toBe(false);
    h.service.dispose();
    const restarted = makeService({ db: h.db, autoPlace: false });
    expect(restarted.service.getState().canUndoOrganize).toBe(true);
    await organizeLibrary(restarted);
    expect(restarted.chat.calls).toHaveLength(0);
    expect(directory(restarted)).toEqual(before);
    expect(restarted.service.acceptSplitSuggestions()).toBe(false);
    expect(restarted.service.getState().splitSuggestions).toEqual([]);
  });

  test('renaming the folder renames the part that stays in it', async () => {
    const { h } = await withSplitSuggestions();
    const [suggestion] = h.service.getState().splitSuggestions;
    h.service.renameEvent(suggestion.eventId, '改过的名字');
    const [renamed] = h.service.getState().splitSuggestions;
    expect(renamed.parts.find((part) => part.keepOriginal)?.name).toBe('改过的名字');
    expect(renamed.parts.find((part) => !part.keepOriginal)?.name).toBe('第一期');
  });

  test.each(['remove', 'manual move', 'automatic placement'])('membership change (%s) invalidates that suggestion', async (change) => {
    const { h, src } = await withSplitSuggestions(2);
    const [affected, unaffected] = h.service.getState().splitSuggestions;
    const docId = affected.parts[0].documentIds[0];
    if (change === 'remove') h.service.removeDocument(docId);
    if (change === 'manual move') h.service.moveDocument(docId, null, '另一个文件夹');
    if (change === 'automatic placement') {
      h.service.addFiles(writeSources(src, { 'newly-placed.md': '项目 0' }));
      h.service.startPlacePending();
      expect((await h.waitJobEnd()).status).toBe(LocalKbJobStatus.Done);
      expect(docByName(h, 'newly-placed.md').eventId).toBe(affected.eventId);
    }
    expect(h.service.getState().splitSuggestions).toEqual([unaffected]);
    expect(h.service.acceptSplitSuggestions(affected.eventId)).toBe(false);
    expect(h.service.getState().canUndoOrganize).toBe(false);
  });

  test('an invalid split is retried and can never drop or duplicate documents', async () => {
    const { h } = largeFolders('fail');
    await organizeLibrary(h);
    const before = directory(h);
    h.chat.calls.length = 0;
    h.chat.reply = (req) => req.tag === SPLIT_MODEL_TAG
      ? { 决定: '拆', 新事: [{ 名称: '重复', 说明: '重复编号', 文档: [0, 0] }], 保留: [1] }
      : fakeReply(req);
    await organizeLibrary(h);
    expect(splitCalls(h)).toBe(2);
    expect(h.service.getState().splitSuggestions).toEqual([]);
    expect(directory(h)).toEqual(before);
  });
});

describe('undoing an organize', () => {
  test('restores the directory, document states and vectors from before the organize, also after restart', async () => {
    const { h, before } = await withInbox();
    const beforeVectors = new LocalKbStore(h.db).loadVectors();
    await organizeLibrary(h);
    expect(docByName(h, 'new.md').status).toBe(LocalKbDocStatus.Placed);
    expect(new LocalKbStore(h.db).loadVectors()).not.toEqual(beforeVectors);
    h.service.dispose();
    const restarted = makeService({ db: h.db, autoPlace: false });
    expect(restarted.service.getState().canUndoOrganize).toBe(true);
    expect(restarted.service.undoOrganize()).toBe(true);
    expect(directory(restarted)).toEqual(before);
    expect(new LocalKbStore(h.db).loadVectors()).toEqual(beforeVectors);
    expect(restarted.service.getState().canUndoOrganize).toBe(false);
    expect(restarted.service.undoOrganize()).toBe(false);
  });

  test('the first organize and a rebuild leave nothing to undo, and a rebuild drops an earlier undo', async () => {
    const src = tmpDir('localkb-undo-');
    const h = makeService({ autoPlace: false });
    h.service.addFiles(writeSources(src, { 'a.md': '项目', 'b.md': '项目' }));
    await organizeLibrary(h);
    expect(h.service.getState().canUndoOrganize).toBe(false);
    h.service.addFiles(writeSources(src, { 'new.md': '项目' }));
    await organizeLibrary(h);
    expect(h.service.getState().canUndoOrganize).toBe(true);
    h.service.startOrganizeAll();
    expect(() => h.service.undoOrganize()).toThrow();
    expect((await h.waitJobEnd()).status).toBe(LocalKbJobStatus.Done);
    expect(h.service.getState().canUndoOrganize).toBe(false);
  });

  test('organizing again with nothing new keeps the undo for the organize that changed the folders', async () => {
    const { h, before } = await withInbox();
    await organizeLibrary(h);
    const job = await organizeLibrary(h);
    expect(job.organizeSummary).toEqual({ placed: 0, created: 0, suggestions: 0 });
    expect(h.service.undoOrganize()).toBe(true);
    expect(directory(h)).toEqual(before);
  });

  test('a later organize that changes the folders replaces the undo', async () => {
    const { h, src } = await withInbox();
    await organizeLibrary(h);
    h.service.addFiles(writeSources(src, { 'more.md': '项目' }));
    const beforeSecond = directory(h);
    await organizeLibrary(h);
    expect(h.service.undoOrganize()).toBe(true);
    expect(directory(h)).toEqual(beforeSecond);
    expect(docByName(h, 'new.md').status).toBe(LocalKbDocStatus.Placed);
    expect(docByName(h, 'more.md').status).toBe(LocalKbDocStatus.New);
  });

  test.each(['add', 'remove', 'move', 'rename folder', 'rename category', 'source updated'])(
    '%s after organizing makes the undo unavailable, also after restart', async (change) => {
      const { h, src } = await withInbox();
      await organizeLibrary(h);
      expect(h.service.getState().canUndoOrganize).toBe(true);
      const doc = docByName(h, 'new.md');
      if (change === 'add') h.service.addFiles(writeSources(src, { 'more.md': '更多' }));
      if (change === 'remove') h.service.removeDocument(doc.id);
      if (change === 'move') h.service.moveDocument(doc.id, null, '挪走');
      if (change === 'rename folder') h.service.renameEvent(doc.eventId!, '新事名');
      if (change === 'rename category') h.service.renameCategory(h.service.getState().categories[0].id, '新类目名');
      if (change === 'source updated') {
        fs.writeFileSync(doc.filePath, '改过的内容');
        expect(h.service.refreshDocumentFromSource(doc.id, doc.filePath)).not.toBeNull();
      }
      expect(h.service.getState().canUndoOrganize).toBe(false);
      expect(h.service.undoOrganize()).toBe(false);
      h.service.dispose();
      expect(makeService({ db: h.db, autoPlace: false }).service.getState().canUndoOrganize).toBe(false);
    },
  );
});
