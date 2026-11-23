/**
 * 本地知识库：文档记录 + 两层目录（一级类目 → 事）+ 逐篇归位。
 *
 * **不存数据副本**：只记录源文件的规范化绝对路径（`LocalKbDocument.filePath`），
 * 读正文、归位、上传天问一律回源文件。记录落 SQLite（见 ./localKbStore），
 * 不再有 userData/local-knowledge 目录。
 *
 * 分类算法在 ./core（由预研原型改写，输入输出见 core/organize.ts、core/place.ts）。
 *
 * 后台行为：
 *   - 自动归位：整理过、模型配置可用、没有任务在跑时，加了新文档 3 秒后自动归位；
 *     归位失败后 5 分钟内不再自动开始。
 *   - 取消：整理被取消时不应用结果，原来的目录不动；归位被取消时已经归好的保留，
 *     剩下的还是「新加入」。
 *   - 撤回：在现有目录上一键整理之后，只要目录没再被改过，就能整份退回整理前；
 *     加、删、挪文档，改名，自动归位都会让撤回作废。第一次整理和全部重新整理不留撤回。
 *   - 大文件夹：超过 25 篇的文件夹问模型能不能按期次、地区、年份等拆成几件事。第一次整理和
 *     全部重新整理时按回答直接拆；在现有目录上一键整理时只给建议，等用户接受或忽略。
 *     问过的文件夹记下来，里面的文档变了才再问。
 *   - 源文件缺失：不主动扫描；整理/归位读正文前检查存在性，缺失的跳过并计入任务结果，
 *     删记录或删天问解析由用户自己动手。
 */
import { createHash, randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';

import {
  LOCAL_KB_NEW_CATEGORY_ID,
  type LocalKbAddResult,
  LocalKbDocOrigin,
  LocalKbDocStatus,
  type LocalKbDocument,
  type LocalKbEvent,
  type LocalKbJob,
  LocalKbJobKind,
  LocalKbJobStatus,
  LocalKbJobStep,
  LocalKbPlaceAction,
  type LocalKbState,
} from '../../../shared/docClassify/constants';
import { t } from '../../i18n';
import type { SqliteStore } from '../../sqliteStore';
import { type ChatClient, type EmbedClient, OpenAICompatChatClient, OpenAICompatEmbedClient } from './core/llm';
import { DEFAULT_MAX_TOKENS, embedDocs, organize, prepareDocs, tagTypes } from './core/organize';
import { placeOne } from './core/place';
import { DEFAULT_TYPE_VOCAB } from './core/prompts';
import { type Doc, type DocInput, type PlaceAction, PlaceOutcome } from './core/types';
import {
  applySplits,
  buildFullOrganization,
  buildPlaceDirs,
  CATEGORY_SELECTION_STEP,
  INCREMENTAL_PLACE_STEP,
  incrementalCandidates,
  matchesSplit,
  organizeIncrementally,
  proposeSplits,
  realCategories,
  type SplitCandidate,
  splitCandidates,
  type VectorStore,
} from './localKbOrganize';
import {
  EMPTY_LOCAL_KB_REVIEW,
  type LocalKbReview,
  type LocalKbSnapshot,
  type LocalKbSplitReview,
  LocalKbStore,
  type LocalKbUndo,
} from './localKbStore';
import type { DocClassifyModelConfig } from './modelConfig';
import { nearestCategory, OTHER_CATEGORY_NAME, tryChooseCategories } from './newEventCategory';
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

/**
 * 文档身份用的路径口径 —— 知识库与知识审计**必须用同一个**，否则同一个文件
 * 在两边算出两个身份，入库绑定、事实行、不同步判定都会断掉。
 *
 * 只做 `path.resolve`：它把相对段的 `.`/`..` 解开、并在 Windows 上统一分隔符
 * （agent 产物走 `toAbsoluteArtifactPath` 会给出 `/`，文件选择框给 `\`）。
 * 刻意**不做** realpath 与大小写折叠：审计层存的就是传给它的字符串，
 * 多一层归一等于多一个身份；软链接/大小写的别名会变成两条记录，
 * 由冲突检查的「文档重复」关系提示用户选择保留哪份（这正是现在的产品语义）。
 *
 * 非绝对路径（理论上不该出现，agent 产物可能给相对路径）原样保留，
 * 避免 `path.resolve` 相对主进程 cwd 拼出一个假路径。
 */
export function normalizeSourcePath(sourcePath: string): string {
  const trimmed = sourcePath.trim();
  return path.isAbsolute(trimmed) ? path.resolve(trimmed) : trimmed;
}

const MAX_FOLDER_DEPTH = 6;
const MAX_FILES_PER_ADD = 2000;
/** 读正文时每读几篇推一次进度（每篇都推会把整份状态发几百次）。 */
const READ_PROGRESS_EMIT_EVERY = 10;

export interface LocalKbTiming {
  /** 加了新文档后等多久自动归位。 */
  autoPlaceDelayMs: number;
  /** 归位失败后多久之内不再自动开始。 */
  autoPlaceFailureBackoffMs: number;
}

export const DEFAULT_LOCAL_KB_TIMING: LocalKbTiming = {
  autoPlaceDelayMs: 3000,
  autoPlaceFailureBackoffMs: 5 * 60_000,
};

const STEP_BY_CORE_TAG: Record<string, LocalKbJobStep> = {
  embed: LocalKbJobStep.Embed,
  m1_refine: LocalKbJobStep.Refine,
  m1_sub: LocalKbJobStep.Subdivide,
  m1_top: LocalKbJobStep.TopLevel,
  types: LocalKbJobStep.Types,
  [INCREMENTAL_PLACE_STEP]: LocalKbJobStep.Place,
  [CATEGORY_SELECTION_STEP]: LocalKbJobStep.TopLevel,
};

const ACTION_BY_CORE: Record<PlaceAction, LocalKbPlaceAction> = {
  [PlaceOutcome.AutoPlace]: LocalKbPlaceAction.AutoPlace,
  [PlaceOutcome.AutoCreate]: LocalKbPlaceAction.AutoCreate,
  [PlaceOutcome.NeedsReview]: LocalKbPlaceAction.NeedsReview,
};

const EMPTY_SNAPSHOT: LocalKbSnapshot = {
  documents: [],
  categories: [],
  events: [],
  organizedAt: null,
};

export interface DocClassifyClients {
  chat: ChatClient;
  embed: EmbedClient;
}

export interface LocalKbServiceDeps {
  /** 惰性取 SQLite：IPC 注册时数据库可能还没初始化。 */
  getStore: () => SqliteStore | null;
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
  timing?: Partial<LocalKbTiming>;
}

export function createDefaultDocClassifyClients(cfg: DocClassifyModelConfig): DocClassifyClients {
  return {
    chat: new OpenAICompatChatClient({ baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, model: cfg.chatModel }),
    embed: new OpenAICompatEmbedClient({ baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, model: cfg.embedModel }),
  };
}

/** 文档日期：钉钉导出头里的日期优先，否则用文件修改时间。 */
function documentDateMs(filePath: string, mtimeMs: number): number {
  return readDocumentDateSync(filePath)?.getTime() ?? mtimeMs;
}

export class LocalKbService {
  private readonly timing: LocalKbTiming;
  private readonly createClients: (cfg: DocClassifyModelConfig) => DocClassifyClients;
  private state: LocalKbSnapshot = { ...EMPTY_SNAPSHOT };
  private vectors: VectorStore = {};
  private review: LocalKbReview = EMPTY_LOCAL_KB_REVIEW;
  /** 目录每变一次加一；整理跑模型期间目录被改过，就不写回这次的结果。 */
  private directoryRevision = 0;
  private vectorsDirty = false;
  /** 是否已经从 SQLite 读过一次；数据库没就绪前保持 false。 */
  private loaded = false;
  private store: LocalKbStore | null = null;
  private job: LocalKbJob | null = null;
  private jobAbort: AbortController | null = null;
  private disposed = false;

  private autoPlaceTimer: ReturnType<typeof setTimeout> | null = null;
  private autoPlaceBlockedUntil = 0;

  constructor(private readonly deps: LocalKbServiceDeps) {
    this.timing = { ...DEFAULT_LOCAL_KB_TIMING, ...(deps.timing ?? {}) };
    this.createClients = deps.createClients ?? createDefaultDocClassifyClients;
  }

  getState(): LocalKbState {
    this.ensureLoaded();
    const { documents, categories, events, organizedAt } = this.state;
    return {
      documents, categories, events, organizedAt, job: this.job,
      canUndoOrganize: this.review.undo !== null, splitSuggestions: this.review.suggestions,
    };
  }

  isBusy(): boolean {
    return this.job?.status === LocalKbJobStatus.Running;
  }

  /** 应用退出时调：清掉定时器，停掉正在跑的任务。 */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearAutoPlaceTimer();
    this.jobAbort?.abort();
  }

  // ------------------------------------------------------------ 加文档

  /**
   * 把文件收进本地知识库（只记路径，不复制）；传文件夹时递归收集里面支持的文档。
   * 加进来了才存盘、推送，并排自动归位。
   *
   * 判重口径是**规范化源路径**：同一个文件重复添加会跳过；内容相同但路径不同的两份文件
   * 各自成为独立记录，内容重复由冲突检查的「文档重复」关系交给用户选择保留哪一份。
   */
  addFiles(paths: string[], originOf?: (sourcePath: string) => LocalKbDocOrigin): LocalKbAddResult {
    return this.addFilesWithFailures(paths, originOf).result;
  }

  private addFilesWithFailures(
    paths: string[],
    originOf: (sourcePath: string) => LocalKbDocOrigin = () => LocalKbDocOrigin.User,
  ): { result: LocalKbAddResult; failedPaths: string[] } {
    this.requireStore();
    const result: LocalKbAddResult = { added: 0, skipped: 0, failed: [] };
    const failedPaths: string[] = [];
    const files: string[] = [];
    for (const p of paths) this.collectFiles(p, 0, files);
    const knownPaths = new Set(this.state.documents.map((d) => d.filePath));
    for (const src of files) {
      try {
        const st = fs.statSync(src);
        if (!st.isFile()) continue;
        const filePath = normalizeSourcePath(src);
        if (knownPaths.has(filePath)) {
          result.skipped += 1;
          continue;
        }
        const contentHash = hashFile(src);
        // 显示名在库内唯一：整理/归位算法与云端配对都按文件名索引，同名会让两边都分不清。
        // （旧方案靠副本目录里的重命名实现，现在记录里直接算。）
        const name = this.uniqueName(path.basename(src));
        this.state.documents.push({
          id: randomUUID(),
          name,
          ext: fileExt(name),
          filePath,
          mtimeMs: st.mtimeMs,
          dateMs: documentDateMs(src, st.mtimeMs),
          sizeBytes: st.size,
          contentHash,
          addedAt: Date.now(),
          origin: originOf(src),
          status: LocalKbDocStatus.New,
          eventId: null,
          type: '',
          reason: '',
          suggestion: null,
        });
        knownPaths.add(filePath);
        result.added += 1;
      } catch (error) {
        console.warn('[DocClassify] failed to add file:', path.basename(src), error);
        result.failed.push(path.basename(src));
        failedPaths.push(src);
      }
    }
    if (result.added > 0) {
      this.markDirectoryChanged();
      this.persist();
      this.emit();
      this.scheduleAutoPlace();
    }
    return { result, failedPaths };
  }

  /**
   * 已入库文档的来源内容更新（agent 或用户改了来源文件）：只刷新元数据与内容哈希，
   * **文档身份（id）、分类（eventId）、归位状态、类型标签全部保留** —— 更新事实不改变
   * 文档在目录树里的位置。
   *
   * 内容与记录一致（且路径未变）时视为未更新，返回 null；来源缺失或读不动时返回 null。
   */
  refreshDocumentFromSource(docId: string, sourcePath: string): LocalKbDocument | null {
    const doc = this.state.documents.find((d) => d.id === docId);
    if (!doc) return null;
    let st: fs.Stats;
    try {
      st = fs.statSync(sourcePath);
      if (!st.isFile()) return null;
    } catch {
      return null;
    }
    const contentHash = tryHashFile(sourcePath);
    if (!contentHash) return null;
    const filePath = normalizeSourcePath(sourcePath);
    if (contentHash === doc.contentHash && st.size === doc.sizeBytes
      && st.mtimeMs === doc.mtimeMs && filePath === doc.filePath) {
      return null;
    }
    doc.filePath = filePath;
    doc.contentHash = contentHash;
    doc.mtimeMs = st.mtimeMs;
    doc.sizeBytes = st.size;
    doc.dateMs = documentDateMs(sourcePath, st.mtimeMs);
    this.markDirectoryChanged(doc.eventId);
    this.persist();
    this.emit();
    return { ...doc };
  }

  /** 从知识库移除一篇文档：只删记录，用户电脑上的源文件不动。 */
  removeDocument(docId: string): boolean {
    const doc = this.state.documents.find((d) => d.id === docId);
    if (!doc) return false;
    this.state.documents = this.state.documents.filter((d) => d.id !== docId);
    if (docId in this.vectors) {
      delete this.vectors[docId];
      this.vectorsDirty = true;
    }
    this.dropEmptyEvents();
    // 移走后一个类目都不剩，就回到没整理过：之后加的文档留在待整理、等再点一键整理，
    // 不然自动归位没有可比的类目，会全挂进「其他」。
    if (realCategories(this.state).length === 0) this.state.organizedAt = null;
    this.markDirectoryChanged(doc.eventId);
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
    const sourceEventId = doc.eventId;
    doc.eventId = target;
    doc.status = LocalKbDocStatus.Manual;
    doc.suggestion = null;
    this.dropEmptyEvents();
    this.markDirectoryChanged(sourceEventId, target);
    this.persist();
    this.emit();
    return true;
  }

  // ------------------------------------------------------------ 改名

  /** 给一件事改名；名字去首尾空格后不能为空。 */
  renameEvent(eventId: string, name: string): void {
    const next = this.requireName(name);
    const ev = this.state.events.find((e) => e.id === eventId);
    if (!ev) throw new Error('Folder not found.');
    if (ev.name === next) return;
    ev.name = next;
    this.markDirectoryChanged();
    // 拆分建议里留在原文件夹的那份用的是原名，跟着改
    this.review = {
      ...this.review,
      suggestions: this.review.suggestions.map((s) => s.eventId === eventId
        ? { ...s, parts: s.parts.map((part) => part.keepOriginal ? { ...part, name: next } : part) }
        : s),
    };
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
    if (cat.name === next) return;
    cat.name = next;
    this.markDirectoryChanged();
    this.persist();
    this.emit();
  }

  // ------------------------------------------------------------ 一键整理

  /** 一键整理：没整理过就整个建目录；整理过就只整理新加的、待整理和「其他」里的，原目录和手动调过的不动。 */
  startOrganize(): void {
    this.requireStore();
    if (this.state.organizedAt === null || !realCategories(this.state).length) {
      this.startFullOrganization(LocalKbJobKind.Organize);
    } else {
      this.startIncrementalOrganization();
    }
  }

  /** 全部重新整理：整个目录按内容重建，手动调过的也重排。前端点了先弹确认再调。 */
  startOrganizeAll(): void {
    this.startFullOrganization(LocalKbJobKind.Rebuild);
  }

  private startFullOrganization(kind: LocalKbJobKind): void {
    const clients = this.createClients(this.requireIdle());
    this.runJob(kind, async (signal) => {
      const docs = [...this.state.documents];
      if (!docs.length) throw new Error('知识库里还没有文档');
      const { inputs, missingCount } = await this.readInputs(docs, signal);
      this.recordMissingSources(missingCount);
      if (!inputs.length) throw new Error('源文件都不可用，没有可整理的文档');
      const result = await organize(inputs.map((x) => x.input), {
        ...clients, ...this.organizeOptions(docs.length), signal,
      });

      // 结果要么整份应用，要么不动；取消之后到这里也不应用。整理期间加的、移除的文档按现在的状态合进来。
      signal.throwIfAborted();
      const readDocs = inputs.map((x) => x.doc);
      const revision = this.directoryRevision;
      let next = buildFullOrganization(this.state, readDocs, result, this.vectors);
      const split = await this.reviewLargeFolders(
        splitCandidates(next.snapshot, false), new Map(result.docs.map((doc) => [doc.name, doc])), clients.chat, signal,
      );
      signal.throwIfAborted();
      // 复核期间加了、删了文档就按现在的状态重新合一遍；成员对不上的建议 applySplits 会跳过。
      const unchanged = revision === this.directoryRevision;
      if (!unchanged) next = buildFullOrganization(this.state, readDocs, result, this.vectors);
      const splitEventIds = applySplits(next.snapshot, split.suggestions);
      this.commitOrganization(next.snapshot, {
        ...EMPTY_LOCAL_KB_REVIEW, reviewedEventIds: [...(unchanged ? split.keptEventIds : []), ...splitEventIds],
      }, next.vectors);
    });
  }

  private startIncrementalOrganization(): void {
    const clients = this.createClients(this.requireIdle());
    this.runJob(LocalKbJobKind.Organize, async (signal) => {
      const revision = this.directoryRevision;
      const next = structuredClone(this.state);
      const previousEvents = new Map(next.documents.map((doc) => [doc.id, doc.eventId]));
      const vectors = { ...this.vectors };
      const candidates = incrementalCandidates(next);
      const { inputs, missingCount } = await this.readInputs(candidates, signal);
      this.recordMissingSources(missingCount);
      const docInputs = inputs.map((x) => x.input);
      const counts = await organizeIncrementally(next, vectors, new Set(candidates.map((doc) => doc.id)), docInputs, {
        ...clients, ...this.organizeOptions(inputs.length), signal,
      });

      // 这次进出过文档的文件夹，原来的建议和复核记录都不算数，重新看。
      const changedEvents = new Set<string>();
      for (const doc of next.documents) {
        const previous = previousEvents.get(doc.id) ?? null;
        if (doc.eventId === previous) continue;
        if (previous) changedEvents.add(previous);
        if (doc.eventId) changedEvents.add(doc.eventId);
      }
      const kept = this.reviewWithoutEvents(changedEvents);
      const asked = new Set([...kept.suggestions.map((s) => s.eventId), ...kept.reviewedEventIds]);
      const targets = splitCandidates(next, true).filter(({ event }) => !asked.has(event.id));
      const split = await this.reviewLargeFolders(
        targets, await this.readSplitDocs(targets, candidates, docInputs, signal), clients.chat, signal,
      );
      signal.throwIfAborted();
      // 跑模型期间用户挪了、加了或删了文档：这次结果作废，不覆盖用户的改动。
      if (revision !== this.directoryRevision) throw new Error(t('localKbDirectoryChanged'));
      const placed = counts.placed > 0 || counts.created > 0;
      const liveEvents = new Set(next.events.map((e) => e.id));
      const review: LocalKbSplitReview = {
        suggestions: [...kept.suggestions, ...split.suggestions],
        reviewedEventIds: [...kept.reviewedEventIds, ...split.keptEventIds].filter((id) => liveEvents.has(id)),
      };
      if (placed || split.suggestions.length) {
        if (placed) next.organizedAt = Date.now();
        // 只有这次读过的文档换了向量，撤回时把它们原来的向量放回去。
        const previousVectors = Object.fromEntries(inputs.map(({ doc }) => [doc.id, this.vectors[doc.id] ?? null]));
        this.commitOrganization(next, { ...review, undo: this.captureUndo(previousVectors) }, placed ? vectors : undefined);
      } else if (split.keptEventIds.length) {
        // 目录没变，只记下不用再问的文件夹；上一次整理的撤回还留着。
        this.commitOrganization(this.state, { ...review, undo: this.review.undo });
      }
      this.job = { ...this.job!, organizeSummary: { ...counts, suggestions: review.suggestions.length } };
    });
  }

  /** 接受拆分建议（不传事 id 就接受全部）。建议和现在的文件夹对不上时什么都不改，返回 false。 */
  acceptSplitSuggestions(eventId?: string): boolean {
    this.requireDirectoryIdle();
    const selected = this.review.suggestions.filter((s) => eventId === undefined || s.eventId === eventId);
    if (!selected.length) return false;
    const eligible = new Map(splitCandidates(this.state, true).map((c) => [c.event.id, c.documents]));
    if (!selected.every((s) => matchesSplit(eligible.get(s.eventId) ?? [], s))) return false;
    const next = structuredClone(this.state);
    const splitEventIds = applySplits(next, selected);
    const rest = this.reviewWithoutEvents(new Set(selected.map((s) => s.eventId)));
    this.commitOrganization(next, {
      suggestions: rest.suggestions, reviewedEventIds: [...rest.reviewedEventIds, ...splitEventIds], undo: this.captureUndo(),
    });
    this.emit();
    return true;
  }

  /** 忽略一条拆分建议：文件夹保持原样，里面的文档不变就不再提示。整理的撤回还留着。 */
  ignoreSplitSuggestion(eventId: string): boolean {
    this.requireDirectoryIdle();
    if (!this.review.suggestions.some((s) => s.eventId === eventId)) return false;
    const rest = this.reviewWithoutEvents(new Set([eventId]));
    this.commitOrganization(this.state, {
      suggestions: rest.suggestions, reviewedEventIds: [...rest.reviewedEventIds, eventId], undo: this.review.undo,
    });
    this.emit();
    return true;
  }

  /** 撤回最近一次整理：目录、文档状态、时间和向量都回到整理前。没有可撤回的返回 false。 */
  undoOrganize(): boolean {
    this.requireDirectoryIdle();
    const { undo } = this.review;
    if (!undo) return false;
    const vectors = { ...this.vectors };
    for (const [docId, vector] of Object.entries(undo.previousVectors)) {
      if (vector) vectors[docId] = vector;
      else delete vectors[docId];
    }
    this.commitOrganization(undo.snapshot, {
      suggestions: undo.suggestions, reviewedEventIds: undo.reviewedEventIds, undo: null,
    }, Object.keys(undo.previousVectors).length ? vectors : undefined);
    // 撤回不排自动归位：退回来的「新加入」文档等用户自己再整理。
    this.clearAutoPlaceTimer();
    this.emit();
    return true;
  }

  private organizeOptions(count: number) {
    return {
      maxTokens: count > LARGE_SET_THRESHOLD
        ? { ...DEFAULT_MAX_TOKENS, refine: LARGE_SET_MAX_TOKENS, sub: LARGE_SET_MAX_TOKENS }
        : DEFAULT_MAX_TOKENS,
      onStep: (tag: string, detail?: string) => this.setStep(STEP_BY_CORE_TAG[tag] ?? null, detail ?? ''),
      onProgress: (tag: string, done: number, total: number) => this.setProgress(STEP_BY_CORE_TAG[tag] ?? null, done, total),
    };
  }

  /**
   * 目录被整理以外的操作改了：撤回快照作废，跑着的整理也不再写回。
   * 传了事 id 的，那几个文件夹的拆分建议和复核记录也作废。
   */
  private markDirectoryChanged(...eventIds: Array<string | null>): void {
    const affected = new Set(eventIds.filter((id): id is string => id !== null));
    this.review = { ...this.reviewWithoutEvents(affected), undo: null };
    this.directoryRevision += 1;
  }

  private captureUndo(previousVectors: Record<string, number[] | null> = {}): LocalKbUndo {
    const { suggestions, reviewedEventIds } = this.review;
    return { snapshot: structuredClone(this.state), suggestions, reviewedEventIds, previousVectors };
  }

  private reviewWithoutEvents(eventIds: Set<string>): LocalKbSplitReview {
    return {
      suggestions: this.review.suggestions.filter((s) => !eventIds.has(s.eventId)),
      reviewedEventIds: this.review.reviewedEventIds.filter((id) => !eventIds.has(id)),
    };
  }

  private reviewLargeFolders(targets: SplitCandidate[], docsByName: Map<string, Doc>, chat: ChatClient, signal: AbortSignal) {
    return proposeSplits(targets, docsByName, chat, signal,
      (done, total) => this.setStep(LocalKbJobStep.Split, `${done}/${total}`, { done, total }));
  }

  /** 复核要看文件夹里每篇的正文：这次整理读过的直接用，其余的现读。 */
  private async readSplitDocs(
    targets: SplitCandidate[], alreadyRead: LocalKbDocument[], readInputs: DocInput[], signal: AbortSignal,
  ): Promise<Map<string, Doc>> {
    if (!targets.length) return new Map();
    const docs = new Map(prepareDocs(readInputs).map((doc) => [doc.name, doc]));
    const readIds = new Set(alreadyRead.map((doc) => doc.id));
    const unread = targets.flatMap(({ documents }) => documents.filter((doc) => !readIds.has(doc.id)));
    if (unread.length) {
      const extra = await this.readInputs(unread, signal);
      this.recordMissingSources(extra.missingCount);
      for (const doc of prepareDocs(extra.inputs.map((x) => x.input))) docs.set(doc.name, doc);
    }
    return docs;
  }

  private commitOrganization(snapshot: LocalKbSnapshot, review: LocalKbReview, vectors?: VectorStore): void {
    // 目录、撤回快照和向量在同一个事务里写完，再换内存里的状态。
    this.store!.save(snapshot, review, vectors);
    this.state = snapshot;
    this.review = review;
    if (vectors) this.vectors = vectors;
    this.directoryRevision += 1;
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
      const { inputs, missingCount } = await this.readInputs(pending, signal);
      this.recordMissingSources(missingCount);
      if (inputs.length === 0) return;
      const prepared = prepareDocs(inputs.map((x) => x.input));
      const n = prepared.length;
      this.setStep(LocalKbJobStep.Embed, `${n}`, { done: 0, total: n });
      const newVecs = await embedDocs(prepared, clients.embed, {
        signal,
        onProgress: (_tag, done, total) => this.setProgress(LocalKbJobStep.Embed, done, total),
      });
      // 目录内的文档也要能按名字取到向量与日期，所以这里必须是全部文档。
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
        const dec = await placeOne(prepared[i], buildPlaceDirs(this.state), vecOf, mtimeOf, { chat: clients.chat, signal });
        if (!stillNew(doc)) continue;
        const action = ACTION_BY_CORE[dec.action];
        if (action === LocalKbPlaceAction.AutoPlace && dec.targetId && this.state.events.some((e) => e.id === dec.targetId)) {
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
        this.markDirectoryChanged(doc.eventId);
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

  // ------------------------------------------------------------ 自动归位

  private autoPlaceWanted(): boolean {
    return !this.disposed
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

  private ensureLoaded(): boolean {
    if (this.loaded) return true;
    const store = this.deps.getStore();
    if (!store) return false;
    this.store = new LocalKbStore(store.getDatabase());
    this.state = this.store.load();
    this.review = this.store.loadReview();
    this.vectors = this.store.loadVectors();
    this.loaded = true;
    return true;
  }

  private requireStore(): void {
    if (!this.ensureLoaded()) throw new Error('本地知识库存储尚未就绪');
  }

  private requireDirectoryIdle(): void {
    if (this.isBusy()) throw new Error('上一项整理还没完成');
    this.requireStore();
  }

  private requireIdle(): DocClassifyModelConfig {
    this.requireDirectoryIdle();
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
      startedAt: Date.now(), finishedAt: null, error: null, missingSourceCount: 0,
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
      if (kind === LocalKbJobKind.Place) this.persist();
      this.emit();
      this.afterJob(kind, status);
    });
  }

  /** 记下本次任务里因源文件不可用而跳过的篇数，随任务结果一起推给渲染层。 */
  private recordMissingSources(count: number): void {
    if (count <= 0 || !this.job) return;
    this.job = { ...this.job, missingSourceCount: (this.job.missingSourceCount ?? 0) + count };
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

  /**
   * 读正文。源文件不在了就跳过这一篇并计入 missingCount —— `extractText` 对读不到的文件
   * 返回空文本而不抛错，不显式拦的话会带着空正文参与组织与归位，静默产出错误的目录。
   */
  private async readInputs(
    docs: LocalKbDocument[], signal: AbortSignal,
  ): Promise<{ inputs: Array<{ doc: LocalKbDocument; input: DocInput }>; missingCount: number }> {
    const out: Array<{ doc: LocalKbDocument; input: DocInput }> = [];
    let missingCount = 0;
    const n = docs.length;
    this.setStep(LocalKbJobStep.ReadText, `0/${n}`, { done: 0, total: n });
    for (let i = 0; i < n; i += 1) {
      signal.throwIfAborted();
      const doc = docs[i];
      if (!fs.existsSync(doc.filePath)) {
        missingCount += 1;
      } else {
        const r = await extractText(doc.filePath);
        out.push({ doc, input: { name: doc.name, ext: doc.ext, mtime: new Date(doc.dateMs), text: r.text } });
      }
      const done = i + 1;
      if (done % READ_PROGRESS_EMIT_EVERY === 0 || done === n) {
        this.setStep(LocalKbJobStep.ReadText, `${done}/${n}`, { done, total: n });
      }
    }
    signal.throwIfAborted();
    return { inputs: out, missingCount };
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

  /** Id of the 「其他」 category, created when missing. */
  private otherCategoryId(): string {
    const existing = realCategories(this.state).find((c) => c.name === OTHER_CATEGORY_NAME);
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
    const categories = realCategories(this.state).map((c) => {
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
    const cats = realCategories(this.state);
    const docsOf = (eventId: string): LocalKbDocument[] => this.state.documents.filter((d) => d.eventId === eventId);
    this.setStep(LocalKbJobStep.TopLevel, `${pending.length}`, { done: 0, total: pending.length });
    const choices = await tryChooseCategories({
      chat, signal,
      categories: cats.map((c) => ({
        name: c.name,
        events: this.state.events.filter((e) => e.categoryId === c.id).map((e) => e.name),
      })),
      events: pending.map((e) => ({ name: e.name, files: docsOf(e.id).map((d) => d.name) })),
    });
    signal.throwIfAborted();
    pending.forEach((ev, i) => {
      const choice = choices?.[i];
      if (choice && choice.category >= 0) {
        ev.categoryId = cats[choice.category].id;
      } else if (choice) {
        const sameName = realCategories(this.state).find((c) => c.name === choice.newCategoryName);
        ev.categoryId = sameName ? sameName.id : this.addCategory(choice.newCategoryName);
      } else {
        ev.categoryId = this.nearestCategoryFor(docsOf(ev.id).map((d) => d.id)) ?? this.otherCategoryId();
      }
      if (choice?.desc && !ev.desc) ev.desc = choice.desc;
    });
    this.dropEmptyEvents();
    this.markDirectoryChanged();
    this.setProgress(LocalKbJobStep.TopLevel, pending.length, pending.length, false);
    this.persist();
    this.emit();
  }

  private dropEmptyEvents(): void {
    const used = new Set(this.state.documents.map((d) => d.eventId).filter(Boolean));
    this.state.events = this.state.events.filter((e) => used.has(e.id));
    const usedCats = new Set(this.state.events.map((e) => e.categoryId));
    this.state.categories = this.state.categories.filter((c) => usedCats.has(c.id));
  }

  /**
   * 库内唯一的显示名：同名的第二个文件叫「名字 (2).ext」。
   *
   * 不是为了磁盘冲突（知识库不存文件），是因为**整理/归位算法与云端配对都按文件名索引**：
   * 两个同名文档在 `prepareDocs` 会直接报错，在云端也会配错。旧方案靠副本目录里的重命名
   * 达到同样效果，现在记录层直接算。
   */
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

  private persist(): void {
    if (!this.ensureLoaded() || !this.store) return;
    this.store.save(this.state, this.review, this.vectorsDirty ? this.vectors : undefined);
    this.vectorsDirty = false;
  }
}
