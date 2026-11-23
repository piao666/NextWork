/**
 * 本地知识库存储层。
 *
 * 只存**记录**，不存数据副本：`local_kb_documents.file_path` 是源文件的规范化绝对路径，
 * 正文一律回源文件读。数据放 SQLite（`nextclaw.sqlite`），不再有
 * `userData/local-knowledge/{files,state.json,vectors.json}`。
 *
 * 表：
 *   local_kb_documents  文档记录（源路径 + 元数据 + 分类结果）
 *   local_kb_vectors    每篇文档的归一化向量，逐篇归位算目录相似度用
 *   local_kb_categories 一级类目
 *   local_kb_events     事（二级目录，挂在类目下）
 *   local_kb_meta       零散键值（organizedAt、撤回快照、拆分建议）
 *
 * 目录树固定两层（类目 → 事），没有递归层级。`sort_order` 不是层级，是**复刻数组顺序**：
 * 渲染层的树按后端顺序渲染（localKbModel 的 buildLocalKbModel），行本身没有顺序概念。
 */
import type Database from 'better-sqlite3';

import {
  type LocalKbCategory,
  LocalKbDocOrigin,
  LocalKbDocStatus,
  type LocalKbDocument,
  type LocalKbEvent,
  type LocalKbPlaceSuggestion,
  type LocalKbSplitSuggestion,
} from '../../../shared/docClassify/constants';

/** 除 job 之外的整份知识库状态。 */
export interface LocalKbSnapshot {
  documents: LocalKbDocument[];
  categories: LocalKbCategory[];
  events: LocalKbEvent[];
  /** 最近一次一键整理的时间；没整理过为 null。 */
  organizedAt: number | null;
}

/** 大文件夹复核：待确认的拆分建议，和不用再问的文件夹（忽略过、模型判定不拆、已经拆过）。 */
export interface LocalKbSplitReview {
  suggestions: LocalKbSplitSuggestion[];
  reviewedEventIds: string[];
}

/** 撤回快照：整理前的整份目录，加上这次整理改过向量的文档原来的向量（原来没有记 null）。 */
export interface LocalKbUndo extends LocalKbSplitReview {
  snapshot: LocalKbSnapshot;
  previousVectors: Record<string, number[] | null>;
}

/** 整理之后留着等用户处理的东西。目录一被改动，撤回快照就作废。 */
export interface LocalKbReview extends LocalKbSplitReview {
  undo: LocalKbUndo | null;
}

export const EMPTY_LOCAL_KB_REVIEW: LocalKbReview = { suggestions: [], reviewedEventIds: [], undo: null };

const ORGANIZED_AT_KEY = 'organizedAt';
const REVIEW_KEY = 'organizeReview';

/** 只存了撤回快照的旧记录没有这两项，按空的读。 */
const readSplitReview = (raw: Partial<LocalKbSplitReview> | null | undefined): LocalKbSplitReview => ({
  suggestions: Array.isArray(raw?.suggestions) ? raw.suggestions : [],
  reviewedEventIds: Array.isArray(raw?.reviewedEventIds) ? raw.reviewedEventIds : [],
});

const DOC_STATUSES = new Set<string>(Object.values(LocalKbDocStatus));
const DOC_ORIGINS = new Set<string>(Object.values(LocalKbDocOrigin));

export const initializeLocalKbTables = (db: Database.Database): void => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS local_kb_documents (
      id            TEXT PRIMARY KEY,
      name          TEXT NOT NULL,
      ext           TEXT NOT NULL,
      file_path     TEXT NOT NULL,
      mtime_ms      INTEGER NOT NULL,
      date_ms       INTEGER NOT NULL,
      size_bytes    INTEGER NOT NULL,
      content_hash  TEXT NOT NULL,
      added_at      INTEGER NOT NULL,
      origin        TEXT,
      status        TEXT NOT NULL,
      event_id      TEXT,
      type          TEXT NOT NULL DEFAULT '',
      reason        TEXT NOT NULL DEFAULT '',
      suggestion    TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_lkb_docs_file_path ON local_kb_documents(file_path);
    CREATE INDEX IF NOT EXISTS idx_lkb_docs_content_hash ON local_kb_documents(content_hash);
    CREATE INDEX IF NOT EXISTS idx_lkb_docs_event ON local_kb_documents(event_id);

    CREATE TABLE IF NOT EXISTS local_kb_vectors (
      document_id TEXT PRIMARY KEY,
      vector      TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS local_kb_categories (
      id         TEXT PRIMARY KEY,
      name       TEXT NOT NULL,
      sort_order INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS local_kb_events (
      id          TEXT PRIMARY KEY,
      name        TEXT NOT NULL,
      desc        TEXT NOT NULL DEFAULT '',
      category_id TEXT NOT NULL,
      direct      INTEGER NOT NULL DEFAULT 0,
      sort_order  INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS local_kb_meta (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
};

const asString = (value: unknown, fallback = ''): string => (typeof value === 'string' ? value : fallback);

const asFinite = (value: unknown, fallback: number): number => (
  typeof value === 'number' && Number.isFinite(value) ? value : fallback
);

const readSuggestion = (raw: unknown): LocalKbPlaceSuggestion | null => {
  if (typeof raw !== 'string' || !raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const value = parsed as Partial<Record<keyof LocalKbPlaceSuggestion, unknown>>;
  return {
    action: value.action as LocalKbPlaceSuggestion['action'],
    eventId: typeof value.eventId === 'string' && value.eventId ? value.eventId : null,
    eventName: asString(value.eventName),
    reason: asString(value.reason),
    similarity: typeof value.similarity === 'number' && Number.isFinite(value.similarity)
      ? value.similarity
      : null,
  };
};

export class LocalKbStore {
  constructor(private readonly db: Database.Database) {}

  load(): LocalKbSnapshot {
    const documentRows = this.db
      .prepare('SELECT * FROM local_kb_documents ORDER BY added_at ASC')
      .all() as Record<string, unknown>[];
    const categoryRows = this.db
      .prepare('SELECT * FROM local_kb_categories ORDER BY sort_order ASC')
      .all() as Record<string, unknown>[];
    const eventRows = this.db
      .prepare('SELECT * FROM local_kb_events ORDER BY sort_order ASC')
      .all() as Record<string, unknown>[];
    const organizedRow = this.db
      .prepare('SELECT value FROM local_kb_meta WHERE key = ?')
      .get(ORGANIZED_AT_KEY) as { value: string } | undefined;

    // 「没整理过」以前存成空字符串，Number('') 是 0，重启后会被当成整理过；只认正数时间。
    const organizedAt = organizedRow?.value ? Number(organizedRow.value) : Number.NaN;

    return {
      documents: documentRows.map((row) => this.toDocument(row)),
      categories: categoryRows.map((row) => ({
        id: asString(row.id),
        name: asString(row.name),
      })),
      events: eventRows.map((row) => ({
        id: asString(row.id),
        name: asString(row.name),
        desc: asString(row.desc),
        categoryId: asString(row.category_id),
        direct: row.direct === 1,
      })),
      organizedAt: Number.isFinite(organizedAt) && organizedAt > 0 ? organizedAt : null,
    };
  }

  loadReview(): LocalKbReview {
    const row = this.db.prepare('SELECT value FROM local_kb_meta WHERE key = ?').get(REVIEW_KEY) as { value: string } | undefined;
    if (!row) return EMPTY_LOCAL_KB_REVIEW;
    try {
      const review = JSON.parse(row.value) as Partial<LocalKbReview> | null;
      const undo = review?.undo ?? null;
      return {
        ...readSplitReview(review),
        undo: undo ? { ...undo, ...readSplitReview(undo) } : null,
      };
    } catch {
      return EMPTY_LOCAL_KB_REVIEW;
    }
  }

  /** 整份覆盖写；调用方始终持有完整集合。目录、撤回快照和传了的向量在同一个事务里一起写。 */
  save(snapshot: LocalKbSnapshot, review: LocalKbReview, vectors?: Record<string, number[]>): void {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM local_kb_documents').run();
      const insertDocument = this.db.prepare(`
        INSERT INTO local_kb_documents (
          id, name, ext, file_path, mtime_ms, date_ms, size_bytes, content_hash,
          added_at, origin, status, event_id, type, reason, suggestion
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const doc of snapshot.documents) {
        insertDocument.run(
          doc.id,
          doc.name,
          doc.ext,
          doc.filePath,
          doc.mtimeMs,
          doc.dateMs,
          doc.sizeBytes,
          doc.contentHash ?? '',
          doc.addedAt,
          doc.origin ?? null,
          doc.status,
          doc.eventId,
          doc.type,
          doc.reason,
          doc.suggestion ? JSON.stringify(doc.suggestion) : null,
        );
      }

      this.db.prepare('DELETE FROM local_kb_categories').run();
      const insertCategory = this.db.prepare(
        'INSERT INTO local_kb_categories (id, name, sort_order) VALUES (?, ?, ?)',
      );
      snapshot.categories.forEach((category, index) => {
        insertCategory.run(category.id, category.name, index);
      });

      this.db.prepare('DELETE FROM local_kb_events').run();
      const insertEvent = this.db.prepare(
        'INSERT INTO local_kb_events (id, name, desc, category_id, direct, sort_order) VALUES (?, ?, ?, ?, ?, ?)',
      );
      snapshot.events.forEach((event, index) => {
        insertEvent.run(event.id, event.name, event.desc, event.categoryId, event.direct ? 1 : 0, index);
      });

      if (snapshot.organizedAt === null) {
        this.db.prepare('DELETE FROM local_kb_meta WHERE key = ?').run(ORGANIZED_AT_KEY);
      } else {
        this.db.prepare(`
          INSERT INTO local_kb_meta (key, value) VALUES (?, ?)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value
        `).run(ORGANIZED_AT_KEY, String(snapshot.organizedAt));
      }

      if (review.suggestions.length || review.reviewedEventIds.length || review.undo) {
        this.db.prepare(`
          INSERT INTO local_kb_meta (key, value) VALUES (?, ?)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value
        `).run(REVIEW_KEY, JSON.stringify(review));
      } else {
        this.db.prepare('DELETE FROM local_kb_meta WHERE key = ?').run(REVIEW_KEY);
      }
      if (vectors) this.saveVectors(vectors);
    })();
  }

  loadVectors(): Record<string, number[]> {
    const rows = this.db.prepare('SELECT document_id, vector FROM local_kb_vectors').all() as Array<{
      document_id: string;
      vector: string;
    }>;
    const vectors: Record<string, number[]> = {};
    for (const row of rows) {
      try {
        const parsed = JSON.parse(row.vector) as unknown;
        if (Array.isArray(parsed)) vectors[row.document_id] = parsed as number[];
      } catch {
        // 向量坏了就当作没有：归位时会退回按目录描述比较，不影响文档记录。
      }
    }
    return vectors;
  }

  private saveVectors(vectors: Record<string, number[]>): void {
    this.db.prepare('DELETE FROM local_kb_vectors').run();
    const insert = this.db.prepare('INSERT INTO local_kb_vectors (document_id, vector) VALUES (?, ?)');
    for (const [documentId, vector] of Object.entries(vectors)) {
      insert.run(documentId, JSON.stringify(vector));
    }
  }

  private toDocument(row: Record<string, unknown>): LocalKbDocument {
    const mtimeMs = asFinite(row.mtime_ms, 0);
    const status = asString(row.status);
    const origin = asString(row.origin);
    return {
      id: asString(row.id),
      name: asString(row.name),
      ext: asString(row.ext),
      filePath: asString(row.file_path),
      mtimeMs,
      dateMs: asFinite(row.date_ms, mtimeMs),
      sizeBytes: asFinite(row.size_bytes, 0),
      contentHash: asString(row.content_hash) || undefined,
      addedAt: asFinite(row.added_at, mtimeMs),
      origin: DOC_ORIGINS.has(origin) ? (origin as LocalKbDocOrigin) : undefined,
      status: DOC_STATUSES.has(status) ? (status as LocalKbDocument['status']) : LocalKbDocStatus.New,
      eventId: typeof row.event_id === 'string' && row.event_id ? row.event_id : null,
      type: asString(row.type),
      reason: asString(row.reason),
      suggestion: readSuggestion(row.suggestion),
    };
  }
}
