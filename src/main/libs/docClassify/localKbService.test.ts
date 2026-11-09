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
  type LocalKbState,
} from '../../../shared/docClassify/constants';
import type { ChatClient, ChatRequest, EmbedClient, EmbedOptions } from './core/llm';
import type { LocalArtifactSource } from './libraryArtifacts';
import { DEFAULT_LOCAL_KB_SETTINGS, LocalKbService, type LocalKbTiming } from './localKbService';
import type { DocClassifyModelConfig } from './modelConfig';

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
  /** Runs before replying; tests use it to block a call or make it fail. */
  hold: ((req: ChatRequest, nth: number) => Promise<void>) | null = null;

  async chat(req: ChatRequest): Promise<string> {
    this.calls.push(req);
    const nth = this.calls.filter((c) => c.tag === req.tag).length;
    if (this.hold) await this.hold(req, nth);
    req.signal?.throwIfAborted();
    return JSON.stringify(fakeReply(req));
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

function tmpDir(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(d);
  return d;
}

afterEach(() => {
  for (const s of services.splice(0)) s.dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

interface Harness {
  service: LocalKbService;
  rootDir: string;
  chat: FakeChat;
  embed: FakeEmbed;
  /** Snapshot of every job pushed through onChanged. */
  jobs: Array<LocalKbJob | null>;
  changes: () => number;
  waitFor: (pred: (s: LocalKbState) => boolean) => Promise<void>;
  waitJobEnd: () => Promise<LocalKbJob>;
}

/** Auto-collect is off by default; turn it on in state.json before the service loads it. */
function enableAutoSync(rootDir: string): void {
  const file = path.join(rootDir, 'state.json');
  const saved = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  saved.settings = { ...DEFAULT_LOCAL_KB_SETTINGS, ...saved.settings, autoSync: true };
  fs.mkdirSync(rootDir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(saved));
}

function makeService(opts: {
  rootDir?: string;
  modelConfig?: () => DocClassifyModelConfig | null;
  listLocalArtifacts?: () => LocalArtifactSource[];
  timing?: Partial<LocalKbTiming>;
  /** Defaults to on when local artifacts are fed in: those tests are about auto-collect. */
  autoSync?: boolean;
  onDocumentRemoved?: (doc: LocalKbDocument) => void;
} = {}): Harness {
  const rootDir = opts.rootDir ?? tmpDir('localkb-root-');
  if (opts.autoSync ?? Boolean(opts.listLocalArtifacts)) enableAutoSync(rootDir);
  const chat = new FakeChat();
  const embed = new FakeEmbed();
  const jobs: Array<LocalKbJob | null> = [];
  let count = 0;
  let waiters: Array<() => void> = [];
  const service = new LocalKbService({
    rootDir,
    getModelConfig: opts.modelConfig ?? (() => MODEL_CONFIG),
    createClients: () => ({ chat, embed }),
    listLocalArtifacts: opts.listLocalArtifacts,
    timing: opts.timing,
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
  return { service, rootDir, chat, embed, jobs, changes: () => count, waitFor, waitJobEnd };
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

async function organizeAll(h: Harness): Promise<LocalKbJob> {
  h.service.startOrganizeAll();
  const job = await h.waitJobEnd();
  expect(job.status).toBe(LocalKbJobStatus.Done);
  return job;
}

const docByName = (h: Harness, name: string) => h.service.getState().documents.find((d) => d.name === name)!;

/** Local artifacts as the library table lists them; agent-made unless said otherwise. */
const asArtifacts = (paths: string[], agent = true): LocalArtifactSource[] => paths.map((filePath) => ({ filePath, agent }));

const readSaved = (rootDir: string): { removedSourcePaths: string[]; removedSourceHashes: Record<string, string> } => (
  JSON.parse(fs.readFileSync(path.join(rootDir, 'state.json'), 'utf8'))
);

// ---------------------------------------------------------------- tests

describe('adding documents', () => {
  test('copies files, records dateMs and skips the same source with the same size', () => {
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
    expect(fs.existsSync(a.filePath)).toBe(true);
    expect(a.filePath.startsWith(path.join(h.rootDir, 'files'))).toBe(true);
    expect(a.status).toBe(LocalKbDocStatus.New);
    expect(a.dateMs).toBe(a.mtimeMs);
    expect(b.dateMs).toBe(new Date(2023, 5, 7).getTime());
    expect(h.changes()).toBe(1);

    expect(h.service.addFiles([plain])).toEqual({ added: 0, skipped: 1, failed: [] });
    expect(h.changes()).toBe(1);
  });

  test('recurses into folders, keeps only supported formats and renames clashes', () => {
    const src = tmpDir('localkb-src-');
    writeSources(src, { 'x/报告.md': '一', 'y/报告.md': '二', 'y/图.png': 'png', 'y/.hidden.md': '隐藏' });
    const h = makeService();
    const res = h.service.addFiles([src]);
    expect(res.added).toBe(2);
    expect(h.service.getState().documents.map((d) => d.name).sort()).toEqual(['报告 (2).md', '报告.md']);
  });

  test('skips a file whose content is already here under another name or folder', () => {
    const src = tmpDir('localkb-src-');
    const [a, b, c] = writeSources(src, { 'x/a.md': '同样的内容', 'y/副本.md': '同样的内容', 'y/c.md': '别的内容' });
    const h = makeService();
    expect(h.service.addFiles([a])).toEqual({ added: 1, skipped: 0, failed: [] });
    expect(h.service.addFiles([b, c])).toEqual({ added: 1, skipped: 1, failed: [] });
    expect(h.service.getState().documents.map((d) => d.name).sort()).toEqual(['a.md', 'c.md']);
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

describe('updating document content from source', () => {
  test('overwrites the copy in place, keeps identity and placement, and skips unchanged bytes', () => {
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
    expect(h.service.updateDocumentContentFromSource(original.id, a)).toBeNull();
    expect(h.changes()).toBe(changesBefore);

    fs.writeFileSync(a, '第二版内容，与第一版不同。');
    const updated = h.service.updateDocumentContentFromSource(original.id, a);
    expect(updated).not.toBeNull();
    expect(updated?.id).toBe(original.id); // 身份不变 → 分类不被破坏
    expect(fs.readFileSync(updated!.filePath, 'utf8')).toBe('第二版内容，与第一版不同。');
    const after = docByName(h, 'a.md');
    expect(after.eventId).toBe(eventAfterMove);
    expect(after.contentHash).not.toBe(originalHash);
    expect(after.sizeBytes).toBe(fs.statSync(a).size);
    expect(h.changes()).toBeGreaterThan(changesBefore);

    // 未知文档与缺失来源：no-op。
    expect(h.service.updateDocumentContentFromSource('missing', a)).toBeNull();
    expect(h.service.updateDocumentContentFromSource(original.id, path.join(src, 'gone.md'))).toBeNull();
    expect(h.service.updateDocumentContentFromSource(original.id, src)).toBeNull();
  });
});

describe('removing documents', () => {
  test('deletes the copy, drops empty folders and reports unknown ids', async () => {
    const src = tmpDir('localkb-src-');
    const paths = writeSources(src, { 'a.md': '一', 'b.md': '二' });
    const h = makeService();
    h.service.addFiles(paths);
    await organizeAll(h);
    const a = docByName(h, 'a.md');
    expect(h.service.getState().events).toHaveLength(1);

    expect(h.service.removeDocument(a.id)).toBe(true);
    expect(fs.existsSync(a.filePath)).toBe(false);
    expect(fs.existsSync(paths[0])).toBe(true);
    expect(h.service.getState().documents.map((d) => d.name)).toEqual(['b.md']);
    const vectors = JSON.parse(fs.readFileSync(path.join(h.rootDir, 'vectors.json'), 'utf8')) as Record<string, number[]>;
    expect(Object.keys(vectors)).toEqual([docByName(h, 'b.md').id]);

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

describe('legacy state', () => {
  test('fills in dateMs and default settings, and writes them back', () => {
    const rootDir = tmpDir('localkb-root-');
    const filesDir = path.join(rootDir, 'files');
    fs.mkdirSync(filesDir, { recursive: true });
    fs.writeFileSync(path.join(filesDir, 'a.md'), '> 钉钉原文：https://x  最后更新：2022-12-31\n正文');
    fs.writeFileSync(path.join(filesDir, 'b.txt'), '正文');
    const legacyDoc = (name: string, mtimeMs: number) => ({
      id: name, name, ext: path.extname(name).slice(1), filePath: path.join(filesDir, name), sourcePath: `/src/${name}`,
      mtimeMs, sizeBytes: 1, addedAt: 1, status: LocalKbDocStatus.New, eventId: null, type: '', reason: '', suggestion: null,
    });
    fs.writeFileSync(path.join(rootDir, 'state.json'), JSON.stringify({
      documents: [legacyDoc('a.md', 111), legacyDoc('b.txt', 222)], categories: [], events: [], organizedAt: null,
    }));

    const h = makeService({ rootDir });
    const state = h.service.getState();
    expect(state.settings).toEqual(DEFAULT_LOCAL_KB_SETTINGS);
    expect(state.documents.map((d) => d.dateMs)).toEqual([new Date(2022, 11, 31).getTime(), 222]);
    expect('removedSourcePaths' in state).toBe(false);
    const saved = JSON.parse(fs.readFileSync(path.join(rootDir, 'state.json'), 'utf8'));
    expect(saved.settings).toEqual(DEFAULT_LOCAL_KB_SETTINGS);
    expect(saved.documents[0].dateMs).toBe(new Date(2022, 11, 31).getTime());
  });

  test('a missing state file starts empty with default settings', () => {
    const h = makeService();
    expect(h.service.getState()).toEqual({
      documents: [], categories: [], events: [], organizedAt: null, job: null, settings: DEFAULT_LOCAL_KB_SETTINGS,
    });
    expect(fs.existsSync(path.join(h.rootDir, 'state.json'))).toBe(false);
  });
});

describe('settings', () => {
  test('merges, persists and pushes the new settings; ignores non-boolean values', () => {
    const h = makeService();
    const next = h.service.setSettings({ autoSync: false });
    expect(next).toEqual({ autoSync: false, autoPlace: true });
    expect(h.changes()).toBe(1);
    expect(h.service.setSettings({ autoPlace: 'no' as unknown as boolean })).toEqual({ autoSync: false, autoPlace: true });
    expect(h.service.setSettings({ autoPlace: false })).toEqual({ autoSync: false, autoPlace: false });

    const reopened = makeService({ rootDir: h.rootDir });
    expect(reopened.service.getState().settings).toEqual({ autoSync: false, autoPlace: false });
  });
});

describe('renaming', () => {
  test('trims names, rejects empty or unknown ones, persists and pushes', async () => {
    const src = tmpDir('localkb-src-');
    const h = makeService();
    h.service.addFiles(writeSources(src, { 'a.md': '一', 'b.md': '二' }));
    await organizeAll(h);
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

    const reopened = makeService({ rootDir: h.rootDir });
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
    const job = await organizeAll(h);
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
    const h = makeService();
    h.service.addFiles(writeSources(src, {
      'a.md': '> 钉钉原文：https://x  最后更新：2021-02-03\n一',
      'b.md': '> 钉钉原文：https://x  最后更新：2021-04-05\n二',
    }));
    await organizeAll(h);
    expect(h.chat.calls.find((c) => c.tag === 'types')!.prompt).toContain('修改时间：2021-02-03');
    h.service.setSettings({ autoPlace: false });
    h.service.addFiles(writeSources(src, { 'c.md': '三' }));
    h.service.startPlacePending();
    expect((await h.waitJobEnd()).status).toBe(LocalKbJobStatus.Done);
    const prompt = h.chat.calls.find((c) => c.tag === 'place_b')!.prompt;
    expect(prompt).toContain('修改时间 2021-02-03 到 2021-04-05');
    expect(docByName(h, 'c.md').status).toBe(LocalKbDocStatus.Placed);
    const placeJobs = h.jobs.filter((j) => j?.kind === LocalKbJobKind.Place && j.step === LocalKbJobStep.Place);
    expect(placeJobs.at(-1)?.progress).toEqual({ done: 1, total: 1 });
  });
});

describe('folders created after organize', () => {
  async function placeLora(h: Harness): Promise<void> {
    const src = tmpDir('localkb-src-');
    h.service.addFiles(writeSources(src, { 'a.md': '一', 'b.md': '二' }));
    await organizeAll(h);
    h.service.setSettings({ autoPlace: false });
    h.service.addFiles(writeSources(src, { 'lora.md': 'LoRA 微调笔记' }, Date.UTC(2024, 5, 1)));
    h.service.startPlacePending();
    expect((await h.waitJobEnd()).status).toBe(LocalKbJobStatus.Done);
  }

  test('a folder created during placement gets a category and a description', async () => {
    const h = makeService();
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
    const h = makeService();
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
    const h = makeService();
    h.service.addFiles(writeSources(src, { 'a.md': '一', 'b.md': '二' }));
    await organizeAll(h);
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
    const h = makeService();
    h.service.addFiles(writeSources(src, { 'a.md': '一', 'b.md': '二', 'c.md': '三' }));
    await organizeAll(h);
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
    const h = makeService();
    h.service.addFiles(writeSources(src, { 'a.md': '一', 'b.md': '二' }));
    await organizeAll(h);
    h.service.setSettings({ autoPlace: false });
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

    const reopened = makeService({ rootDir: h.rootDir });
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
    await organizeAll(h);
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

  test('does not start when switched off, before the first organize, or without a model config', async () => {
    fakeTimers();
    const src = tmpDir('localkb-src-');
    let cfg: DocClassifyModelConfig | null = MODEL_CONFIG;
    const h = makeService({ modelConfig: () => cfg });
    h.service.addFiles(writeSources(src, { 'a.md': '一' }));
    vi.advanceTimersByTime(10_000);
    expect(h.service.getState().job).toBeNull();

    await organizeAll(h);
    h.service.setSettings({ autoPlace: false });
    h.service.addFiles(writeSources(src, { 'b.md': '二' }));
    vi.advanceTimersByTime(10_000);
    expect(h.service.getState().job?.kind).toBe(LocalKbJobKind.Organize);

    cfg = null;
    h.service.setSettings({ autoPlace: true });
    vi.advanceTimersByTime(10_000);
    expect(h.service.getState().job?.kind).toBe(LocalKbJobKind.Organize);

    // Switching it back on with a working config places what is waiting.
    cfg = MODEL_CONFIG;
    h.service.setSettings({ autoPlace: false });
    h.service.setSettings({ autoPlace: true });
    vi.advanceTimersByTime(3000);
    expect(h.service.getState().job?.kind).toBe(LocalKbJobKind.Place);
    await h.waitJobEnd();
    expect(docByName(h, 'b.md').status).toBe(LocalKbDocStatus.Placed);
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
    expect(h.service.getState().job?.kind).toBe(LocalKbJobKind.Organize);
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

describe('auto-sync of local artifacts', () => {
  test('is off by default: artifacts reach the knowledge base only through addFiles', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const src = tmpDir('localkb-src-');
    const [a] = writeSources(src, { 'a.md': '一' });
    const h = makeService({ listLocalArtifacts: () => asArtifacts([a]), autoSync: false });
    expect(h.service.getState().settings.autoSync).toBe(false);
    h.service.start();
    vi.advanceTimersByTime(90_000);
    expect(vi.getTimerCount()).toBe(0);
    expect(h.service.getState().documents).toHaveLength(0);
  });

  test('adds new readable artifacts at start and every 30 seconds, deduplicated by source path', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const src = tmpDir('localkb-src-');
    const [a, png] = writeSources(src, { 'a.md': '一', 'pic.png': 'png' });
    fs.mkdirSync(path.join(src, 'folder.md'));
    const artifacts = [a, png, path.join(src, 'missing.md'), path.join(src, 'folder.md')];
    const h = makeService({ listLocalArtifacts: () => asArtifacts(artifacts) });
    h.service.start();
    expect(h.service.getState().documents).toHaveLength(0);
    vi.advanceTimersByTime(0);
    expect(h.service.getState().documents.map((d) => d.name)).toEqual(['a.md']);
    expect(log.mock.calls.filter((c) => String(c[0]).includes('auto-synced'))).toHaveLength(1);

    // Nothing new: no push, no log. A changed size of a known source is still the same document.
    const pushes = h.changes();
    fs.writeFileSync(a, '内容变长了很多很多');
    vi.advanceTimersByTime(30_000);
    expect(h.changes()).toBe(pushes);
    expect(log.mock.calls.filter((c) => String(c[0]).includes('auto-synced'))).toHaveLength(1);

    const [b] = writeSources(src, { 'b.md': '二' });
    artifacts.push(b);
    vi.advanceTimersByTime(30_000);
    expect(h.service.getState().documents.map((d) => d.name)).toEqual(['a.md', 'b.md']);
    expect(h.changes()).toBe(pushes + 1);
  });

  test('a removed document is not brought back, but can be added by hand again', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const src = tmpDir('localkb-src-');
    const [a] = writeSources(src, { 'a.md': '一' });
    const h = makeService({ listLocalArtifacts: () => asArtifacts([a]) });
    h.service.start();
    vi.advanceTimersByTime(0);
    h.service.removeDocument(docByName(h, 'a.md').id);
    vi.advanceTimersByTime(60_000);
    expect(h.service.getState().documents).toHaveLength(0);

    expect(h.service.addFiles([a]).added).toBe(1);
    h.service.removeDocument(docByName(h, 'a.md').id);
    expect(h.service.syncLocalArtifacts()).toBe(0);
  });

  test('stops when switched off or disposed; query errors are logged once', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const src = tmpDir('localkb-src-');
    const [a] = writeSources(src, { 'a.md': '一' });
    let fail = true;
    const h = makeService({
      listLocalArtifacts: () => {
        if (fail) throw new Error('database is closed');
        return asArtifacts([a]);
      },
    });
    h.service.start();
    vi.advanceTimersByTime(90_000);
    expect(warn).toHaveBeenCalledTimes(1);

    h.service.setSettings({ autoSync: false });
    expect(vi.getTimerCount()).toBe(0);
    fail = false;
    vi.advanceTimersByTime(90_000);
    expect(h.service.getState().documents).toHaveLength(0);

    h.service.setSettings({ autoSync: true });
    vi.advanceTimersByTime(0);
    expect(h.service.getState().documents).toHaveLength(1);

    h.service.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('who produced a document', () => {
  test('auto-collected artifacts follow the library origin; documents added by hand are the user\'s', () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const src = tmpDir('localkb-src-');
    const [agentFile, manualFile, picked] = writeSources(src, { 'agent.md': '一', 'manual.md': '二', 'picked.md': '三' });
    const h = makeService({ listLocalArtifacts: () => [...asArtifacts([agentFile]), ...asArtifacts([manualFile], false)] });
    expect(h.service.syncLocalArtifacts()).toBe(2);
    expect(h.service.addFiles([picked]).added).toBe(1);
    expect(docByName(h, 'agent.md').origin).toBe(LocalKbDocOrigin.Agent);
    expect(docByName(h, 'manual.md').origin).toBe(LocalKbDocOrigin.User);
    expect(docByName(h, 'picked.md').origin).toBe(LocalKbDocOrigin.User);
  });

  test('documents from before the field get it from the artifact list and keep it', () => {
    const src = tmpDir('localkb-src-');
    const [a, b] = writeSources(src, { 'a.md': '一', 'b.md': '二' });
    const rootDir = tmpDir('localkb-root-');
    const first = makeService({ rootDir });
    first.service.addFiles([a, b]);
    const saved = JSON.parse(fs.readFileSync(path.join(rootDir, 'state.json'), 'utf8'));
    for (const d of saved.documents) delete d.origin;
    fs.writeFileSync(path.join(rootDir, 'state.json'), JSON.stringify(saved));

    const h = makeService({ rootDir, listLocalArtifacts: () => asArtifacts([a]) });
    const pushes = h.changes();
    expect(h.service.syncLocalArtifacts()).toBe(0);
    expect(docByName(h, 'a.md').origin).toBe(LocalKbDocOrigin.Agent);
    expect(docByName(h, 'b.md').origin).toBeUndefined();
    expect(h.changes()).toBe(pushes + 1);
    expect(makeService({ rootDir }).service.getState().documents.find((d) => d.name === 'a.md')?.origin)
      .toBe(LocalKbDocOrigin.Agent);
  });
});

describe('removal marks', () => {
  test('removing records the source path and its content hash in state.json; a restart keeps them', () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const src = tmpDir('localkb-src-');
    const [a] = writeSources(src, { 'a.md': '一' });
    const h = makeService({ listLocalArtifacts: () => asArtifacts([a]) });
    expect(h.service.syncLocalArtifacts()).toBe(1);
    const { contentHash } = docByName(h, 'a.md');
    h.service.removeDocument(docByName(h, 'a.md').id);

    const saved = readSaved(h.rootDir);
    expect(saved.removedSourcePaths).toEqual([a]);
    expect(saved.removedSourceHashes).toEqual({ [a]: contentHash });
    expect(fs.existsSync(a)).toBe(true);
    expect(h.service.syncLocalArtifacts()).toBe(0);

    const reopened = makeService({ rootDir: h.rootDir, listLocalArtifacts: () => asArtifacts([a]) });
    expect(reopened.service.syncLocalArtifacts()).toBe(0);
    expect(reopened.service.getState().documents).toHaveLength(0);
  });

  test('a removed artifact comes back once its content changes, and the mark is cleared', () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const src = tmpDir('localkb-src-');
    const [a] = writeSources(src, { 'a.md': '第一版' });
    const h = makeService({ listLocalArtifacts: () => asArtifacts([a]) });
    h.service.syncLocalArtifacts();
    h.service.removeDocument(docByName(h, 'a.md').id);
    expect(h.service.syncLocalArtifacts()).toBe(0);

    fs.writeFileSync(a, 'AI 改过的第二版');
    expect(h.service.syncLocalArtifacts()).toBe(1);
    expect(docByName(h, 'a.md').origin).toBe(LocalKbDocOrigin.Agent);
    expect(fs.readFileSync(docByName(h, 'a.md').filePath, 'utf8')).toBe('AI 改过的第二版');
    expect(readSaved(h.rootDir)).toMatchObject({ removedSourcePaths: [], removedSourceHashes: {} });
  });

  test('adding the same file by hand clears the mark and adds it as usual', () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const src = tmpDir('localkb-src-');
    const [a] = writeSources(src, { 'a.md': '一' });
    const h = makeService({ listLocalArtifacts: () => asArtifacts([a]) });
    h.service.syncLocalArtifacts();
    h.service.removeDocument(docByName(h, 'a.md').id);

    expect(h.service.addFiles([a])).toEqual({ added: 1, skipped: 0, failed: [] });
    expect(docByName(h, 'a.md').origin).toBe(LocalKbDocOrigin.User);
    expect(readSaved(h.rootDir)).toMatchObject({ removedSourcePaths: [], removedSourceHashes: {} });
  });

  test('agent output added through addFiles stays out after removal until its content changes', () => {
    const src = tmpDir('localkb-src-');
    const [a] = writeSources(src, { 'a.md': '第一版' });
    const h = makeService();
    const byAgent = () => LocalKbDocOrigin.Agent;
    expect(h.service.addFiles([a], byAgent).added).toBe(1);
    h.service.removeDocument(docByName(h, 'a.md').id);

    expect(h.service.addFiles([a], byAgent)).toEqual({ added: 0, skipped: 1, skippedRemovedPaths: [a], failed: [] });
    expect(h.service.getState().documents).toHaveLength(0);
    expect(readSaved(h.rootDir).removedSourcePaths).toEqual([a]);

    fs.writeFileSync(a, 'AI 改过的第二版');
    expect(h.service.addFiles([a], byAgent).added).toBe(1);
    expect(docByName(h, 'a.md').origin).toBe(LocalKbDocOrigin.Agent);
    expect(readSaved(h.rootDir)).toMatchObject({ removedSourcePaths: [], removedSourceHashes: {} });
  });

  test('a removed agent file the user adds by hand comes back', () => {
    const src = tmpDir('localkb-src-');
    const [a] = writeSources(src, { 'a.md': '一' });
    const h = makeService();
    h.service.addFiles([a], () => LocalKbDocOrigin.Agent);
    h.service.removeDocument(docByName(h, 'a.md').id);

    expect(h.service.addFiles([a], () => LocalKbDocOrigin.User).added).toBe(1);
    expect(docByName(h, 'a.md').origin).toBe(LocalKbDocOrigin.User);
    expect(readSaved(h.rootDir)).toMatchObject({ removedSourcePaths: [], removedSourceHashes: {} });
  });

  test('a source deleted before removal is marked with the copy\'s content', () => {
    const src = tmpDir('localkb-src-');
    const [a] = writeSources(src, { 'a.md': '一' });
    const h = makeService();
    h.service.addFiles([a]);
    const { id, contentHash } = docByName(h, 'a.md');
    fs.rmSync(a);
    h.service.removeDocument(id);
    expect(readSaved(h.rootDir).removedSourceHashes).toEqual({ [a]: contentHash });
  });

  test('marks from before hashes were kept never let the file back in', () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const src = tmpDir('localkb-src-');
    const [a] = writeSources(src, { 'a.md': '一' });
    const rootDir = tmpDir('localkb-root-');
    fs.writeFileSync(path.join(rootDir, 'state.json'), JSON.stringify({
      documents: [], categories: [], events: [], organizedAt: null, removedSourcePaths: [a],
      removedSourceHashes: { '/not/removed.md': 'abc' },
    }));
    const h = makeService({ rootDir, listLocalArtifacts: () => asArtifacts([a]) });
    expect(h.service.syncLocalArtifacts()).toBe(0);
    fs.writeFileSync(a, '内容变了');
    expect(h.service.syncLocalArtifacts()).toBe(0);
    expect(h.service.addFiles([a]).added).toBe(1);
  });
});
