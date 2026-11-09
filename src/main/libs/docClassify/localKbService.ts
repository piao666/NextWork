/**
 * 本地知识库：文档副本、两层目录（一级类目 → 事）、逐篇归位。
 *
 * 数据放在 userData/local-knowledge/ 下，不放在工作目录里（避免被资料库的本地产物巡检重复收录）：
 *   files/      文档副本
 *   state.json  文档列表、类目、事目录、设置（LocalKbState 去掉 job），外加用户移除过的来源路径和移除时的内容 hash
 *   vectors.json 每篇文档的归一化向量，逐篇归位时算目录相似度用
 *
 * 分类算法在 ./core（由预研原型改写，输入输出见 core/organize.ts、core/place.ts）。
 *
 * 后台行为：
 *   - 自动收录（默认关）：settings.autoSync 开着时，启动时和之后每 30 秒查一次资料库「本地产物」，
 *     把还没收录过、能读正文的文件复制进来（按来源路径判重）。用户移除过的不再收，除非内容和移除时不同
 *     （AI 又改过）；手动「添加文档」加同一个文件时去掉移除记录。收进来的按本地产物表的 origin 记谁产生的。
 *   - 自动归位：settings.autoPlace 开着、整理过、模型配置可用、没有任务在跑时，加了新文档 3 秒后自动归位；
 *     归位失败后 5 分钟内不再自动开始。
 *   - 取消：整理被取消时不应用结果，原来的目录不动；归位被取消时已经归好的保留，剩下的还是「新加入」。
 */
import { createHash, randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';

import {
  LOCAL_KB_NEW_CATEGORY_ID,
  type LocalKbAddResult,
  type LocalKbCategory,
  LocalKbDocOrigin,
  LocalKbDocStatus,
  type LocalKbDocument,
  type LocalKbEvent,
  type LocalKbJob,
  LocalKbJobKind,
  LocalKbJobStatus,
  LocalKbJobStep,
  LocalKbPlaceAction,
  type LocalKbSettings,
  type LocalKbState,
} from '../../../shared/docClassify/constants';
import { type ChatClient, type EmbedClient, OpenAICompatChatClient, OpenAICompatEmbedClient } from './core/llm';
import { DEFAULT_MAX_TOKENS, embedDocs, organize, prepareDocs, tagTypes } from './core/organize';
import { placeOne } from './core/place';
import { DEFAULT_TYPE_VOCAB } from './core/prompts';
import type { DocInput, OrganizeResult, PlaceAction, PlaceDir } from './core/types';
import type { LocalArtifactSource } from './libraryArtifacts';
import type { DocClassifyModelConfig } from './modelConfig';
import { chooseCategories, nearestCategory, OTHER_CATEGORY_NAME } from './newEventCategory';
import { extractText, fileExt, isTextExtractable, readDocumentDateSync } from './textExtract';

/** 文档数超过这个值时第 2 步和划子事给更大的输出上限（原型在 230 篇上用 32000）。 */
const LARGE_SET_THRESHOLD = 100;
const LARGE_SET_MAX_TOKENS = 32000;

function hashFile(filePath: string): string {
  return createHash('sha1').update(fs.readFileSync(filePath)).digest('hex');
}

function tryHashFile(filePath: string): string | null {
  try {
    return hashFile(filePath);
  } catch {
    return null;
  }
}
const MAX_FOLDER_DEPTH = 6;
const MAX_FILES_PER_ADD = 2000;
/** 读正文时每读几篇推一次进度（每篇都推会把整份状态发几百次）。 */
const READ_PROGRESS_EMIT_EVERY = 10;

/** 自动收录默认关：文档先过冲突检查，放行的由冲突检查侧调 addFiles 加入，不直接从本地产物收。 */
export const DEFAULT_LOCAL_KB_SETTINGS: LocalKbSettings = { autoSync: false, autoPlace: true };

export interface LocalKbTiming {
  /** 加了新文档后等多久自动归位。 */
  autoPlaceDelayMs: number;
  /** 归位失败后多久之内不再自动开始。 */
  autoPlaceFailureBackoffMs: number;
  /** 多久查一次本地产物。 */
  syncIntervalMs: number;
}

export const DEFAULT_LOCAL_KB_TIMING: LocalKbTiming = {
  autoPlaceDelayMs: 3000,
  autoPlaceFailureBackoffMs: 5 * 60_000,
  syncIntervalMs: 30_000,
};

const STEP_BY_CORE_TAG: Record<string, LocalKbJobStep> = {
  embed: LocalKbJobStep.Embed,
  m1_refine: LocalKbJobStep.Refine,
  m1_sub: LocalKbJobStep.Subdivide,
  m1_top: LocalKbJobStep.TopLevel,
  types: LocalKbJobStep.Types,
};

const ACTION_BY_CORE: Record<PlaceAction, LocalKbPlaceAction> = {
  自动归入: LocalKbPlaceAction.AutoPlace,
  自动新建: LocalKbPlaceAction.AutoCreate,
  待整理: LocalKbPlaceAction.NeedsReview,
};

interface PersistedState extends Omit<LocalKbState, 'job'> {
  /** 用户移除过的来源路径；自动收录跳过这些，手动再加时去掉。不发给渲染层。 */
  removedSourcePaths: string[];
  /**
   * 移除时来源文件内容的 hash（和 contentHash 同一算法），按来源路径。内容变了的可以再自动收录；
   * 早于这个字段的移除记录没有 hash，照旧不再收。
   */
  removedSourceHashes: Record<string, string>;
}

export interface DocClassifyClients {
  chat: ChatClient;
  embed: EmbedClient;
}

export interface LocalKbServiceDeps {
  rootDir: string;
  getModelConfig: () => DocClassifyModelConfig | null;
  /** 状态变了（进度、结果），推给渲染层。 */
  onChanged: (state: LocalKbState) => void;
  /**
   * 用户把文档从本地知识库删除后的钩子：删除是明确意图信号，
   * 下游（知识审计）据此清理该文档的入库足迹（任务、事实缓存、冲突关系）。
   */
  onDocumentRemoved?: (doc: LocalKbDocument) => void;
  /** 按模型配置建对话、向量客户端；默认是 OpenAI 兼容客户端，测试里传假的。 */
  createClients?: (cfg: DocClassifyModelConfig) => DocClassifyClients;
  /** 资料库里当前可用的本地产物（路径和是不是 agent 产生的）；不传就没有自动收录。 */
  listLocalArtifacts?: () => LocalArtifactSource[];
  timing?: Partial<LocalKbTiming>;
}

export function createDefaultDocClassifyClients(cfg: DocClassifyModelConfig): DocClassifyClients {
  return {
    chat: new OpenAICompatChatClient({ baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, model: cfg.chatModel }),
    embed: new OpenAICompatEmbedClient({ baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, model: cfg.embedModel }),
  };
}

/** 旧 state 没有设置或字段不对时补默认值。 */
export function normalizeLocalKbSettings(raw: unknown): LocalKbSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof LocalKbSettings, unknown>>;
  return {
    autoSync: typeof r.autoSync === 'boolean' ? r.autoSync : DEFAULT_LOCAL_KB_SETTINGS.autoSync,
    autoPlace: typeof r.autoPlace === 'boolean' ? r.autoPlace : DEFAULT_LOCAL_KB_SETTINGS.autoPlace,
  };
}

/** 文档日期：钉钉导出头里的日期优先，否则用文件修改时间。 */
function documentDateMs(filePath: string, mtimeMs: number): number {
  return readDocumentDateSync(filePath)?.getTime() ?? mtimeMs;
}

export class LocalKbService {
  private readonly rootDir: string;
  private readonly filesDir: string;
  private readonly statePath: string;
  private readonly vectorsPath: string;
  private readonly timing: LocalKbTiming;
  private readonly createClients: (cfg: DocClassifyModelConfig) => DocClassifyClients;
  private state: PersistedState;
  private vectors: Record<string, number[]>;
  private vectorsDirty = false;
  private job: LocalKbJob | null = null;
  private jobAbort: AbortController | null = null;
  private disposed = false;

  private syncTimer: ReturnType<typeof setInterval> | null = null;
  private syncKickTimer: ReturnType<typeof setTimeout> | null = null;
  /** 本次运行里复制失败的来源路径，不再每 30 秒重试、刷日志。 */
  private readonly syncFailed = new Set<string>();
  /** 移除过的来源文件的内容 hash，按大小和修改时间缓存，不用每 30 秒重读。 */
  private readonly removedHashCache = new Map<string, { size: number; mtimeMs: number; hash: string | null }>();
  private lastSyncError: string | null = null;

  private autoPlaceTimer: ReturnType<typeof setTimeout> | null = null;
  private autoPlaceBlockedUntil = 0;

  constructor(private readonly deps: LocalKbServiceDeps) {
    this.rootDir = deps.rootDir;
    this.filesDir = path.join(this.rootDir, 'files');
    this.statePath = path.join(this.rootDir, 'state.json');
    this.vectorsPath = path.join(this.rootDir, 'vectors.json');
    this.timing = { ...DEFAULT_LOCAL_KB_TIMING, ...(deps.timing ?? {}) };
    this.createClients = deps.createClients ?? createDefaultDocClassifyClients;
    const { state, migrated } = this.loadState();
    this.state = state;
    this.vectors = this.readJson<Record<string, number[]>>(this.vectorsPath) ?? {};
    if (migrated) this.persist();
  }

  getState(): LocalKbState {
    const { documents, categories, events, organizedAt, settings } = this.state;
    return { documents, categories, events, organizedAt, settings: { ...settings }, job: this.job };
  }

  getSettings(): LocalKbSettings {
    return { ...this.state.settings };
  }

  isBusy(): boolean {
    return this.job?.status === LocalKbJobStatus.Running;
  }

  /** 开始后台行为（自动收录）。注册 IPC 后调一次。 */
  start(): void {
    this.applyAutoSync();
  }

  /** 应用退出时调：清掉定时器，停掉正在跑的任务。 */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopAutoSync();
    this.clearAutoPlaceTimer();
    this.jobAbort?.abort();
  }

  // ------------------------------------------------------------ 加文档

  /**
   * 复制文件进本地知识库；传文件夹时递归收集里面支持的文档。加进来了才存盘、推送，并排自动归位。
   * originOf 给出谁产生的，默认是用户自己加的。
   * 用户加的照常加入，并清掉移除标记；agent 产生的按删除规则处理：用户移除过、内容没变的跳过，内容变了才重新收。
   */
  addFiles(paths: string[], originOf?: (sourcePath: string) => LocalKbDocOrigin): LocalKbAddResult {
    return this.addFilesWithFailures(paths, originOf).result;
  }

  private addFilesWithFailures(
    paths: string[],
    originOf: (sourcePath: string) => LocalKbDocOrigin = () => LocalKbDocOrigin.User,
  ): { result: LocalKbAddResult; failedPaths: string[] } {
    const result: LocalKbAddResult = { added: 0, skipped: 0, failed: [] };
    const failedPaths: string[] = [];
    const files: string[] = [];
    for (const p of paths) this.collectFiles(p, 0, files);
    fs.mkdirSync(this.filesDir, { recursive: true });
    const removed = new Set(this.state.removedSourcePaths);
    const known = this.knownContentHashes();
    for (const src of files) {
      try {
        const st = fs.statSync(src);
        const origin = originOf(src);
        // Agent output the user removed stays out until its content changes; only a manual add brings it back.
        if (origin === LocalKbDocOrigin.Agent && removed.has(src) && !this.removedSourceChanged(src, st)) {
          result.skipped += 1;
          (result.skippedRemovedPaths ??= []).push(src);
          continue;
        }
        const baseName = path.basename(src);
        // Same content already here (any name, any source folder): skip.
        const contentHash = hashFile(src);
        if (known.has(contentHash)) {
          result.skipped += 1;
          continue;
        }
        const name = this.uniqueName(baseName);
        const dest = path.join(this.filesDir, name);
        fs.copyFileSync(src, dest);
        fs.utimesSync(dest, st.atime, st.mtime);
        this.state.documents.push({
          id: randomUUID(),
          name,
          ext: fileExt(name),
          filePath: dest,
          sourcePath: src,
          mtimeMs: st.mtimeMs,
          dateMs: documentDateMs(dest, st.mtimeMs),
          sizeBytes: st.size,
          contentHash,
          addedAt: Date.now(),
          origin,
          status: LocalKbDocStatus.New,
          eventId: null,
          type: '',
          reason: '',
          suggestion: null,
        });
        removed.delete(src);
        delete this.state.removedSourceHashes[src];
        known.add(contentHash);
        result.added += 1;
      } catch (error) {
        console.warn('[DocClassify] failed to add file:', path.basename(src), error);
        result.failed.push(path.basename(src));
        failedPaths.push(src);
      }
    }
    if (result.added > 0) {
      this.state.removedSourcePaths = [...removed];
      this.persist();
      this.emit();
      this.scheduleAutoPlace();
    }
    return { result, failedPaths };
  }

  /**
   * 已入库文档的来源内容更新（agent 修改了来源文件）：把新内容覆盖到库内副本，
   * 更新内容哈希/大小/时间元数据。文档身份（id）、分类（eventId）与 organize 状态
   * 全部保留 —— 更新事实不改变文档在目录树里的位置。
   * 内容与现存副本一致时视为未更新；但副本文件缺失时会按源内容**重建副本**
   * （修复损坏态），返回该文档。来源缺失或读不动时返回 null。
   */
  updateDocumentContentFromSource(docId: string, sourcePath: string): LocalKbDocument | null {
    const doc = this.state.documents.find((d) => d.id === docId);
    if (!doc) return null;
    const contentHash = tryHashFile(sourcePath);
    if (!contentHash) return null;
    const copyMissing = !fs.existsSync(doc.filePath);
    // 完全一致才视为无事可做：磁盘副本被外部改写（copyHash 漂移）或缺失都按损坏修复。
    const copyHash = copyMissing ? null : tryHashFile(doc.filePath);
    if (contentHash === doc.contentHash && copyHash === doc.contentHash) return null;
    let st: fs.Stats;
    try {
      st = fs.statSync(sourcePath);
      if (!st.isFile()) return null;
      if (copyMissing) fs.mkdirSync(path.dirname(doc.filePath), { recursive: true });
      fs.copyFileSync(sourcePath, doc.filePath);
      fs.utimesSync(doc.filePath, st.atime, st.mtime);
    } catch (error) {
      console.warn('[DocClassify] failed to refresh document copy from source:', path.basename(sourcePath), error);
      return null;
    }
    doc.contentHash = contentHash;
    doc.mtimeMs = st.mtimeMs;
    doc.sizeBytes = st.size;
    doc.dateMs = documentDateMs(doc.filePath, st.mtimeMs);
    this.persist();
    this.emit();
    return { ...doc };
  }

  removeDocument(docId: string): boolean {
    const doc = this.state.documents.find((d) => d.id === docId);
    if (!doc) return false;
    this.state.documents = this.state.documents.filter((d) => d.id !== docId);
    if (doc.sourcePath) {
      if (!this.state.removedSourcePaths.includes(doc.sourcePath)) this.state.removedSourcePaths.push(doc.sourcePath);
      // What auto-collect would see now; the copy's content when the source is gone.
      const hash = tryHashFile(doc.sourcePath) ?? doc.contentHash ?? tryHashFile(doc.filePath);
      if (hash) this.state.removedSourceHashes[doc.sourcePath] = hash;
      else delete this.state.removedSourceHashes[doc.sourcePath];
      this.removedHashCache.delete(doc.sourcePath);
    }
    if (docId in this.vectors) {
      delete this.vectors[docId];
      this.vectorsDirty = true;
    }
    if (doc.filePath.startsWith(this.filesDir + path.sep)) {
      fs.rmSync(doc.filePath, { force: true });
    }
    this.dropEmptyEvents();
    this.persist();
    this.emit();
    this.deps.onDocumentRemoved?.({ ...doc });
    return true;
  }

  /** 把文档挪到某个事目录；eventId 为 null 且给了 newEventName 时新建一个事。 */
  moveDocument(docId: string, eventId: string | null, newEventName?: string): boolean {
    const doc = this.state.documents.find((d) => d.id === docId);
    if (!doc) return false;
    let target = eventId;
    if (!target) {
      const name = newEventName?.trim();
      if (!name) return false;
      target = this.createEvent(name, this.categoryForManualEvent(doc)).id;
    } else if (!this.state.events.some((e) => e.id === target)) {
      return false;
    }
    doc.eventId = target;
    doc.status = LocalKbDocStatus.Manual;
    doc.suggestion = null;
    this.dropEmptyEvents();
    this.persist();
    this.emit();
    return true;
  }

  // ------------------------------------------------------------ 改名、设置

  /** 给一件事改名；名字去首尾空格后不能为空。 */
  renameEvent(eventId: string, name: string): void {
    const next = this.requireName(name);
    const ev = this.state.events.find((e) => e.id === eventId);
    if (!ev) throw new Error('Folder not found.');
    ev.name = next;
    // 待整理文档的建议里记着目录名，跟着改
    for (const d of this.state.documents) {
      if (d.suggestion?.eventId === eventId) d.suggestion = { ...d.suggestion, eventName: next };
    }
    this.persist();
    this.emit();
  }

  /** 给一级类目改名；名字去首尾空格后不能为空。 */
  renameCategory(categoryId: string, name: string): void {
    const next = this.requireName(name);
    const cat = this.state.categories.find((c) => c.id === categoryId);
    if (!cat) throw new Error('Category not found.');
    cat.name = next;
    this.persist();
    this.emit();
  }

  /** 合并设置、存盘、推送；返回新设置。 */
  setSettings(patch: Partial<LocalKbSettings>): LocalKbSettings {
    const prev = this.state.settings;
    const next: LocalKbSettings = { ...prev };
    if (typeof patch?.autoSync === 'boolean') next.autoSync = patch.autoSync;
    if (typeof patch?.autoPlace === 'boolean') next.autoPlace = patch.autoPlace;
    this.state.settings = next;
    this.persist();
    this.emit();
    if (next.autoSync !== prev.autoSync) this.applyAutoSync();
    if (!next.autoPlace) this.clearAutoPlaceTimer();
    else if (!prev.autoPlace) this.scheduleAutoPlace();
    return { ...next };
  }

  // ------------------------------------------------------------ 一键整理

  /** 对全部文档重新整理，后台执行；进度通过 onChanged 推送。取消时不应用结果。 */
  startOrganizeAll(): void {
    const cfg = this.requireIdle();
    const clients = this.createClients(cfg);
    this.runJob(LocalKbJobKind.Organize, async (signal) => {
      const docs = [...this.state.documents];
      if (docs.length === 0) throw new Error('知识库里还没有文档');
      const inputs = await this.readInputs(docs, signal);
      const large = docs.length > LARGE_SET_THRESHOLD;
      const res = await organize(inputs.map((x) => x.input), {
        chat: clients.chat,
        embed: clients.embed,
        maxTokens: large
          ? { ...DEFAULT_MAX_TOKENS, refine: LARGE_SET_MAX_TOKENS, sub: LARGE_SET_MAX_TOKENS }
          : DEFAULT_MAX_TOKENS,
        signal,
        onStep: (tag, detail) => this.setStep(STEP_BY_CORE_TAG[tag] ?? null, detail ?? ''),
        onProgress: (tag, done, total) => this.setProgress(STEP_BY_CORE_TAG[tag] ?? null, done, total),
      });
      // 结果要么整份应用，要么不动；取消之后到这里也不应用
      signal.throwIfAborted();
      this.applyOrganizeResult(docs, res);
    });
  }

  private applyOrganizeResult(docs: LocalKbDocument[], res: OrganizeResult): void {
    const idByName = new Map(docs.map((d) => [d.name, d.id]));
    // 整理期间被移除的文档不再写回
    const present = new Map(this.state.documents.map((d) => [d.id, d]));
    const categories: LocalKbCategory[] = res.categories.map((c) => ({ id: `cat-${c.index}`, name: c.name }));
    const events: LocalKbEvent[] = [];
    for (const c of res.categories) {
      for (const ev of c.events) {
        events.push({ id: ev.id, name: ev.name, desc: ev.desc, categoryId: `cat-${c.index}`, direct: false });
      }
    }
    const known = new Set(events.map((e) => e.id));
    for (const r of res.perDoc) {
      if (known.has(r.eventId)) continue;
      // 只有 1 篇的事：不建目录，文档直接显示在类目下
      const ev = res.events.find((e) => e.id === r.eventId);
      events.push({
        id: r.eventId, name: ev?.name ?? r.eventName, desc: ev?.desc ?? '', categoryId: `cat-${r.categoryIndex}`,
        direct: true,
      });
      known.add(r.eventId);
    }
    for (const r of res.perDoc) {
      const doc = present.get(idByName.get(r.name) ?? '');
      if (!doc) continue;
      doc.eventId = r.eventId;
      doc.status = LocalKbDocStatus.Placed;
      doc.type = r.type;
      doc.reason = r.typeReason;
      doc.suggestion = null;
    }
    const organizedIds = new Set(docs.map((d) => d.id));
    const vectors: Record<string, number[]> = {};
    for (const [name, vec] of res.vectors) {
      const id = idByName.get(name);
      if (id && present.has(id)) vectors[id] = Array.from(vec);
    }
    // 整理期间新加的文档不在这次结果里，留着它们已有的向量
    for (const d of this.state.documents) {
      if (!organizedIds.has(d.id) && this.vectors[d.id]) vectors[d.id] = this.vectors[d.id];
    }
    this.vectors = vectors;
    this.vectorsDirty = true;
    this.state.categories = categories;
    this.state.events = events;
    this.state.organizedAt = Date.now();
    this.dropEmptyEvents();
  }

  // ------------------------------------------------------------ 逐篇归位

  /** 把还没归位的新文档逐篇归到已有的事或新建；拿不准的标「待整理」。 */
  startPlacePending(): void {
    this.autoPlaceBlockedUntil = 0;
    this.startPlace();
  }

  private startPlace(): void {
    const cfg = this.requireIdle();
    if (this.state.organizedAt === null) throw new Error('请先一键整理');
    const clients = this.createClients(cfg);
    this.runJob(LocalKbJobKind.Place, async (signal) => {
      const pending = this.state.documents.filter((d) => d.status === LocalKbDocStatus.New);
      if (pending.length === 0) {
        // Folders left uncategorized by an earlier version or an interrupted job still get one.
        await this.categorizeNewEvents(clients.chat, signal);
        return;
      }
      const inputs = await this.readInputs(pending, signal);
      const prepared = prepareDocs(inputs.map((x) => x.input));
      const n = prepared.length;
      this.setStep(LocalKbJobStep.Embed, `${n}`, { done: 0, total: n });
      const newVecs = await embedDocs(prepared, clients.embed, {
        signal,
        onProgress: (_tag, done, total) => this.setProgress(LocalKbJobStep.Embed, done, total),
      });
      const byName = new Map(this.state.documents.map((d) => [d.name, d]));
      for (const [name, vec] of newVecs) {
        const doc = byName.get(name);
        if (doc) this.vectors[doc.id] = Array.from(vec);
      }
      this.vectorsDirty = true;
      const vecOf = (name: string): Float64Array => Float64Array.from(this.vectors[byName.get(name)?.id ?? ''] ?? []);
      // 和整理时一样用文档日期（钉钉导出头里的日期优先）
      const mtimeOf = (name: string): Date => new Date(byName.get(name)?.dateMs ?? 0);
      const stillNew = (doc: LocalKbDocument): boolean =>
        doc.status === LocalKbDocStatus.New && this.state.documents.includes(doc);

      for (let i = 0; i < n; i += 1) {
        signal.throwIfAborted();
        const doc = byName.get(prepared[i].name);
        // 归位期间被移除或手动挪走的跳过
        if (!doc || !stillNew(doc)) continue;
        this.setStep(LocalKbJobStep.Place, `${i + 1}/${n}`, { done: i, total: n });
        const dec = await placeOne(prepared[i], this.placeDirs(), vecOf, mtimeOf, { chat: clients.chat, signal });
        if (!stillNew(doc)) continue;
        const action = ACTION_BY_CORE[dec.action];
        if (action === LocalKbPlaceAction.AutoPlace && dec.targetId) {
          doc.eventId = dec.targetId;
          doc.status = LocalKbDocStatus.Placed;
          doc.suggestion = null;
        } else if (action === LocalKbPlaceAction.AutoCreate) {
          doc.eventId = this.createEvent(dec.newDirName || prepared[i].stem).id;
          doc.status = LocalKbDocStatus.Placed;
          doc.suggestion = null;
        } else {
          doc.eventId = null;
          doc.status = LocalKbDocStatus.Pending;
          doc.suggestion = {
            action: dec.targetId ? LocalKbPlaceAction.AutoPlace : LocalKbPlaceAction.AutoCreate,
            eventId: dec.targetId,
            eventName: dec.targetId ? dec.targetName : dec.newDirName,
            reason: dec.reason,
            similarity: dec.similarity,
          };
        }
        doc.reason = dec.reason;
        this.setProgress(LocalKbJobStep.Place, i + 1, n, false);
        this.persist();
        this.emit();
      }

      await this.categorizeNewEvents(clients.chat, signal);

      // Placement gives no document type; tag the new documents with the same vocabulary as organize.
      try {
        const types = await tagTypes(prepared, DEFAULT_TYPE_VOCAB, {
          chat: clients.chat,
          maxTokens: DEFAULT_MAX_TOKENS.types,
          signal,
          onStep: (tag, detail) => this.setStep(STEP_BY_CORE_TAG[tag] ?? null, detail ?? ''),
          onProgress: (tag, done, total) => this.setProgress(STEP_BY_CORE_TAG[tag] ?? null, done, total),
        });
        for (const [name, [type]] of types) {
          const doc = byName.get(name);
          if (doc) doc.type = type;
        }
        this.persist();
        this.emit();
      } catch (error) {
        if (signal.aborted) throw error;
        console.warn('[DocClassify] type tagging after placement failed:', error);
      }
    });
  }

  // ------------------------------------------------------------ 取消

  /** 让正在跑的任务尽快停；没有任务在跑时返回 false。 */
  cancelJob(): boolean {
    if (!this.isBusy() || !this.jobAbort) return false;
    if (!this.jobAbort.signal.aborted) {
      console.log('[DocClassify] cancelling job:', this.job?.kind);
      this.jobAbort.abort();
    }
    return true;
  }

  // ------------------------------------------------------------ 自动收录本地产物

  /** 查一次本地产物，把还没收录过、能读正文的文件加进来。返回加了几篇。 */
  syncLocalArtifacts(): number {
    const list = this.deps.listLocalArtifacts;
    if (!list || this.disposed || !this.state.settings.autoSync) return 0;
    let sources: LocalArtifactSource[];
    try {
      sources = list();
      this.lastSyncError = null;
    } catch (error) {
      // 每 30 秒一次，同样的错只记一次
      const message = error instanceof Error ? error.message : String(error);
      if (message !== this.lastSyncError) console.warn('[DocClassify] local artifact query failed:', error);
      this.lastSyncError = message;
      return 0;
    }
    const agentByPath = new Map(sources.filter((s) => s.filePath).map((s) => [s.filePath, s.agent]));
    this.fillMissingOrigins(agentByPath);
    const known = new Set(this.state.documents.map((d) => d.sourcePath));
    const removed = new Set(this.state.removedSourcePaths);
    const ownPrefix = this.rootDir + path.sep;
    const candidates: string[] = [];
    for (const p of agentByPath.keys()) {
      if (known.has(p) || this.syncFailed.has(p)) continue;
      if (p.startsWith(ownPrefix) || !isTextExtractable(p)) continue;
      known.add(p);
      let st: fs.Stats;
      try {
        st = fs.statSync(p);
      } catch {
        continue;
      }
      if (!st.isFile()) continue;
      if (removed.has(p) && !this.removedSourceChanged(p, st)) continue;
      candidates.push(p);
    }
    if (candidates.length === 0) return 0;
    const originOf = (p: string): LocalKbDocOrigin => (agentByPath.get(p) ? LocalKbDocOrigin.Agent : LocalKbDocOrigin.User);
    const { result, failedPaths } = this.addFilesWithFailures(candidates, originOf);
    for (const p of failedPaths) this.syncFailed.add(p);
    if (result.added > 0) console.log(`[DocClassify] auto-synced ${result.added} local artifact(s)`);
    return result.added;
  }

  /** Whether a removed source now has different content from when it was removed; unknown counts as unchanged. */
  private removedSourceChanged(sourcePath: string, st: fs.Stats): boolean {
    const recorded = this.state.removedSourceHashes[sourcePath];
    if (!recorded) return false;
    const cached = this.removedHashCache.get(sourcePath);
    let hash: string | null;
    if (cached && cached.size === st.size && cached.mtimeMs === st.mtimeMs) {
      hash = cached.hash;
    } else {
      hash = tryHashFile(sourcePath);
      this.removedHashCache.set(sourcePath, { size: st.size, mtimeMs: st.mtimeMs, hash });
    }
    return hash !== null && hash !== recorded;
  }

  /** Documents from before the origin field: take it from the local artifact list when their source is there. */
  private fillMissingOrigins(agentByPath: ReadonlyMap<string, boolean>): void {
    let filled = false;
    for (const d of this.state.documents) {
      if (d.origin || !agentByPath.has(d.sourcePath)) continue;
      d.origin = agentByPath.get(d.sourcePath) ? LocalKbDocOrigin.Agent : LocalKbDocOrigin.User;
      filled = true;
    }
    if (!filled) return;
    this.persist();
    this.emit();
  }

  private applyAutoSync(): void {
    if (this.disposed || !this.state.settings.autoSync || !this.deps.listLocalArtifacts) {
      this.stopAutoSync();
      return;
    }
    if (this.syncTimer) return;
    // 第一次放到下一轮事件循环，不挡住启动和 IPC 回复
    this.syncKickTimer = setTimeout(() => {
      this.syncKickTimer = null;
      this.syncLocalArtifacts();
    }, 0);
    this.syncTimer = setInterval(() => this.syncLocalArtifacts(), this.timing.syncIntervalMs);
    this.syncKickTimer.unref?.();
    this.syncTimer.unref?.();
  }

  private stopAutoSync(): void {
    if (this.syncKickTimer) clearTimeout(this.syncKickTimer);
    if (this.syncTimer) clearInterval(this.syncTimer);
    this.syncKickTimer = null;
    this.syncTimer = null;
  }

  // ------------------------------------------------------------ 自动归位

  private autoPlaceWanted(): boolean {
    return !this.disposed
      && this.state.settings.autoPlace
      && this.state.organizedAt !== null
      && Date.now() >= this.autoPlaceBlockedUntil
      && this.state.documents.some((d) => d.status === LocalKbDocStatus.New);
  }

  private scheduleAutoPlace(): void {
    if (!this.autoPlaceWanted()) return;
    this.clearAutoPlaceTimer();
    this.autoPlaceTimer = setTimeout(() => this.fireAutoPlace(), this.timing.autoPlaceDelayMs);
    this.autoPlaceTimer.unref?.();
  }

  private clearAutoPlaceTimer(): void {
    if (this.autoPlaceTimer) clearTimeout(this.autoPlaceTimer);
    this.autoPlaceTimer = null;
  }

  private fireAutoPlace(): void {
    this.autoPlaceTimer = null;
    // 有任务在跑时不排队：任务正常结束后 afterJob 会再看一次有没有新加入的
    if (!this.autoPlaceWanted() || this.isBusy()) return;
    if (!this.deps.getModelConfig()) return;
    try {
      console.log('[DocClassify] auto placement started');
      this.startPlace();
    } catch (error) {
      console.warn('[DocClassify] auto placement could not start:', error);
    }
  }

  private afterJob(kind: LocalKbJobKind, status: LocalKbJobStatus): void {
    if (kind === LocalKbJobKind.Place && status === LocalKbJobStatus.Failed) {
      // 失败了不立刻重试：一段时间内不再自动开始，手动「归位」不受影响
      this.autoPlaceBlockedUntil = Date.now() + this.timing.autoPlaceFailureBackoffMs;
    }
    // 正常结束时，任务期间新加进来的文档还是「新加入」，再排一次（每次都要有新加的文档，不会自己循环）；
    // 取消或失败后不自动接着跑
    if (status === LocalKbJobStatus.Done) this.scheduleAutoPlace();
  }

  // ------------------------------------------------------------ 内部

  private requireIdle(): DocClassifyModelConfig {
    if (this.isBusy()) throw new Error('上一项整理还没完成');
    const cfg = this.deps.getModelConfig();
    if (!cfg) throw new Error('没有可用的模型配置，请先登录');
    return cfg;
  }

  private requireName(name: string): string {
    const next = typeof name === 'string' ? name.trim() : '';
    if (!next) throw new Error('名称不能为空');
    return next;
  }

  private runJob(kind: LocalKbJobKind, work: (signal: AbortSignal) => Promise<void>): void {
    const controller = new AbortController();
    this.jobAbort = controller;
    this.job = {
      kind, status: LocalKbJobStatus.Running, step: LocalKbJobStep.ReadText, detail: '', progress: null,
      startedAt: Date.now(), finishedAt: null, error: null,
    };
    this.emit();
    let status: LocalKbJobStatus = LocalKbJobStatus.Done;
    void work(controller.signal).then(() => {
      this.job = {
        ...this.job!, status, step: null, detail: '', progress: null, finishedAt: Date.now(),
      };
    }).catch((error: unknown) => {
      if (controller.signal.aborted) {
        status = LocalKbJobStatus.Cancelled;
        console.log('[DocClassify] job cancelled:', kind);
        this.job = {
          ...this.job!, status, step: null, detail: '', progress: null, finishedAt: Date.now(), error: null,
        };
        return;
      }
      status = LocalKbJobStatus.Failed;
      console.error('[DocClassify] job failed:', kind, error);
      this.job = {
        ...this.job!, status, finishedAt: Date.now(),
        error: error instanceof Error ? error.message : String(error),
      };
    }).finally(() => {
      if (this.jobAbort === controller) this.jobAbort = null;
      this.persist();
      this.emit();
      this.afterJob(kind, status);
    });
  }

  private setStep(step: LocalKbJobStep | null, detail: string, progress: LocalKbJob['progress'] = null): void {
    if (!this.job || this.job.status !== LocalKbJobStatus.Running) return;
    this.job = { ...this.job, step, detail, progress };
    this.emit();
  }

  private setProgress(step: LocalKbJobStep | null, done: number, total: number, emit = true): void {
    if (!this.job || this.job.status !== LocalKbJobStatus.Running) return;
    this.job = { ...this.job, step: step ?? this.job.step, progress: { done, total } };
    if (emit) this.emit();
  }

  private emit(): void {
    this.deps.onChanged(this.getState());
  }

  private async readInputs(
    docs: LocalKbDocument[], signal: AbortSignal,
  ): Promise<Array<{ doc: LocalKbDocument; input: DocInput }>> {
    const out: Array<{ doc: LocalKbDocument; input: DocInput }> = [];
    const n = docs.length;
    this.setStep(LocalKbJobStep.ReadText, `0/${n}`, { done: 0, total: n });
    for (let i = 0; i < n; i += 1) {
      signal.throwIfAborted();
      const doc = docs[i];
      const r = await extractText(doc.filePath);
      out.push({ doc, input: { name: doc.name, ext: doc.ext, mtime: new Date(doc.dateMs), text: r.text } });
      const done = i + 1;
      if (done % READ_PROGRESS_EMIT_EVERY === 0 || done === n) {
        this.setStep(LocalKbJobStep.ReadText, `${done}/${n}`, { done, total: n });
      }
    }
    signal.throwIfAborted();
    return out;
  }

  /** 逐篇归位用的目录：每个事目录和里面已放好的文档（待整理、新加的不算）。 */
  private placeDirs(): PlaceDir[] {
    return this.state.events.map((e) => ({
      id: e.id,
      name: e.name,
      desc: e.desc,
      files: this.state.documents
        .filter((d) => d.eventId === e.id && d.status !== LocalKbDocStatus.Pending && d.status !== LocalKbDocStatus.New)
        .map((d) => d.name),
    })).filter((d) => d.files.length > 0);
  }

  /**
   * New folder. Placement leaves it under the placeholder category until categorizeNewEvents runs
   * at the end of the job; a manual move passes the category directly.
   */
  private createEvent(name: string, categoryId: string = LOCAL_KB_NEW_CATEGORY_ID): LocalKbEvent {
    if (
      categoryId === LOCAL_KB_NEW_CATEGORY_ID
      && !this.state.categories.some((c) => c.id === LOCAL_KB_NEW_CATEGORY_ID)
    ) {
      this.state.categories.push({ id: LOCAL_KB_NEW_CATEGORY_ID, name: '' });
    }
    let n = 1;
    while (this.state.events.some((e) => e.id === `N${n}`)) n += 1;
    const ev: LocalKbEvent = { id: `N${n}`, name, desc: '', categoryId, direct: false };
    this.state.events.push(ev);
    return ev;
  }

  private realCategories(): LocalKbCategory[] {
    return this.state.categories.filter((c) => c.id !== LOCAL_KB_NEW_CATEGORY_ID);
  }

  /** Id of the 「其他」 category, created when missing. */
  private otherCategoryId(): string {
    const existing = this.realCategories().find((c) => c.name === OTHER_CATEGORY_NAME);
    if (existing) return existing.id;
    return this.addCategory(OTHER_CATEGORY_NAME);
  }

  private addCategory(name: string): string {
    let n = this.state.categories.length;
    while (this.state.categories.some((c) => c.id === `cat-${n}`)) n += 1;
    const id = `cat-${n}`;
    this.state.categories.push({ id, name });
    return id;
  }

  /** Category by vector similarity to each category's documents; null when no vectors to compare. */
  private nearestCategoryFor(docIds: string[]): string | null {
    const vecs = docIds.map((id) => this.vectors[id] ?? []).filter((v) => v.length > 0);
    const categories = this.realCategories().map((c) => {
      const eventIds = new Set(this.state.events.filter((e) => e.categoryId === c.id).map((e) => e.id));
      const vectors = this.state.documents
        .filter((d) => d.eventId && eventIds.has(d.eventId) && !docIds.includes(d.id))
        .map((d) => this.vectors[d.id] ?? [])
        .filter((v) => v.length > 0);
      return { id: c.id, vectors };
    });
    return nearestCategory(vecs, categories);
  }

  /** A folder the user creates in 「移到」 goes where the document was, else to the nearest category. */
  private categoryForManualEvent(doc: LocalKbDocument): string {
    const from = this.state.events.find((e) => e.id === doc.eventId);
    if (from && from.categoryId !== LOCAL_KB_NEW_CATEGORY_ID) return from.categoryId;
    return this.nearestCategoryFor([doc.id]) ?? this.otherCategoryId();
  }

  /**
   * Gives every folder still under the placeholder category a real category and a one-line
   * description. One model call for all of them; if it fails, the nearest category by vectors.
   */
  private async categorizeNewEvents(chat: ChatClient, signal: AbortSignal): Promise<void> {
    const pending = this.state.events.filter((e) => e.categoryId === LOCAL_KB_NEW_CATEGORY_ID);
    if (pending.length === 0) return;
    const cats = this.realCategories();
    const docsOf = (eventId: string): LocalKbDocument[] => this.state.documents.filter((d) => d.eventId === eventId);
    this.setStep(LocalKbJobStep.TopLevel, `${pending.length}`, { done: 0, total: pending.length });
    let choices: Array<{ category: number; newCategoryName: string; desc: string }> | null = null;
    if (cats.length > 0) {
      try {
        choices = await chooseCategories({
          chat,
          categories: cats.map((c) => ({
            name: c.name,
            events: this.state.events.filter((e) => e.categoryId === c.id).map((e) => e.name),
          })),
          events: pending.map((e) => ({ name: e.name, files: docsOf(e.id).map((d) => d.name) })),
          signal,
        });
      } catch (error) {
        if (signal.aborted) throw error;
        console.warn('[DocClassify] choosing categories for new folders failed, using vectors:', error);
      }
    }
    pending.forEach((ev, i) => {
      const choice = choices?.[i];
      if (choice && choice.category >= 0) {
        ev.categoryId = cats[choice.category].id;
      } else if (choice) {
        const sameName = this.realCategories().find((c) => c.name === choice.newCategoryName);
        ev.categoryId = sameName ? sameName.id : this.addCategory(choice.newCategoryName);
      } else {
        ev.categoryId = this.nearestCategoryFor(docsOf(ev.id).map((d) => d.id)) ?? this.otherCategoryId();
      }
      if (choice?.desc && !ev.desc) ev.desc = choice.desc;
    });
    this.dropEmptyEvents();
    this.setProgress(LocalKbJobStep.TopLevel, pending.length, pending.length, false);
    this.persist();
    this.emit();
  }

  /** Content hashes of the documents already here; fills in hashes missing from older entries. */
  private knownContentHashes(): Set<string> {
    const known = new Set<string>();
    let filled = false;
    for (const d of this.state.documents) {
      if (!d.contentHash) {
        try {
          d.contentHash = hashFile(d.filePath);
          filled = true;
        } catch {
          continue;
        }
      }
      known.add(d.contentHash);
    }
    if (filled) this.persist();
    return known;
  }

  private dropEmptyEvents(): void {
    const used = new Set(this.state.documents.map((d) => d.eventId).filter(Boolean));
    this.state.events = this.state.events.filter((e) => used.has(e.id));
    const usedCats = new Set(this.state.events.map((e) => e.categoryId));
    this.state.categories = this.state.categories.filter((c) => usedCats.has(c.id));
  }

  private uniqueName(baseName: string): string {
    const taken = new Set(this.state.documents.map((d) => d.name));
    if (!taken.has(baseName)) return baseName;
    const ext = path.extname(baseName);
    const stem = baseName.slice(0, baseName.length - ext.length);
    let i = 2;
    while (taken.has(`${stem} (${i})${ext}`)) i += 1;
    return `${stem} (${i})${ext}`;
  }

  private collectFiles(p: string, depth: number, out: string[]): void {
    if (depth > MAX_FOLDER_DEPTH || out.length >= MAX_FILES_PER_ADD) return;
    let st: fs.Stats;
    try {
      st = fs.statSync(p);
    } catch {
      return;
    }
    if (st.isFile()) {
      if (isTextExtractable(p) || depth === 0) out.push(p);
      return;
    }
    if (!st.isDirectory()) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(p, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      this.collectFiles(path.join(p, e.name), depth + 1, out);
    }
  }

  /** 读 state.json；旧文件没有 dateMs、settings 时补上，补过就返回 migrated。 */
  private loadState(): { state: PersistedState; migrated: boolean } {
    const raw = this.readJson<Partial<PersistedState>>(this.statePath);
    if (!raw || typeof raw !== 'object') {
      return {
        state: {
          documents: [], categories: [], events: [], organizedAt: null,
          settings: { ...DEFAULT_LOCAL_KB_SETTINGS }, removedSourcePaths: [], removedSourceHashes: {},
        },
        migrated: false,
      };
    }
    let migrated = false;
    const documents = Array.isArray(raw.documents) ? raw.documents : [];
    for (const d of documents) {
      if (typeof d.dateMs !== 'number' || !Number.isFinite(d.dateMs)) {
        d.dateMs = documentDateMs(d.filePath, typeof d.mtimeMs === 'number' ? d.mtimeMs : 0);
        migrated = true;
      }
    }
    const settings = normalizeLocalKbSettings(raw.settings);
    if (raw.settings?.autoSync !== settings.autoSync || raw.settings?.autoPlace !== settings.autoPlace) migrated = true;
    const removedSourcePaths = Array.isArray(raw.removedSourcePaths)
      ? raw.removedSourcePaths.filter((p): p is string => typeof p === 'string')
      : [];
    const removedSourceHashes: Record<string, string> = {};
    if (raw.removedSourceHashes && typeof raw.removedSourceHashes === 'object') {
      for (const [p, hash] of Object.entries(raw.removedSourceHashes)) {
        if (typeof hash === 'string' && hash && removedSourcePaths.includes(p)) removedSourceHashes[p] = hash;
      }
    }
    return {
      state: {
        documents,
        categories: Array.isArray(raw.categories) ? raw.categories : [],
        events: Array.isArray(raw.events) ? raw.events : [],
        organizedAt: typeof raw.organizedAt === 'number' ? raw.organizedAt : null,
        settings,
        removedSourcePaths,
        removedSourceHashes,
      },
      migrated,
    };
  }

  private persist(): void {
    fs.mkdirSync(this.rootDir, { recursive: true });
    this.writeJsonAtomic(this.statePath, this.state);
    if (this.vectorsDirty) {
      this.writeJsonAtomic(this.vectorsPath, this.vectors);
      this.vectorsDirty = false;
    }
  }

  private writeJsonAtomic(file: string, value: unknown): void {
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value), 'utf8');
    fs.renameSync(tmp, file);
  }

  private readJson<T>(file: string): T | null {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
    } catch {
      return null;
    }
  }
}
