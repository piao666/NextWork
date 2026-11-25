/**
 * 本地知识审计存储（开发方案 §13）。
 *
 * 独立 SQLite 表（不再塞 kv 大 JSON）：
 * - knowledge_audit_jobs：检测任务与状态机；
 * - knowledge_local_documents：本地历史事实缓存；
 * - knowledge_audit_relations：关系、置信度、双边证据与审核状态；
 * - knowledge_audit_actions：用户选择与决策日志。
 *
 * 隔离键：owner_scope + tenant_id + knowledge_base_id（§13.5）。
 */

import type Database from 'better-sqlite3';
import crypto from 'crypto';

import {
  KNOWLEDGE_AUDIT_CONFIDENCE,
  type KnowledgeAuditSourceType,
  type KnowledgeAuditStatus,
  KnowledgeAuditStatus as Status,
  type KnowledgeConflictKeepChoice,
  type KnowledgeDecisionAction,
  type KnowledgeEvidenceView,
  KnowledgeExtractionMode,
  type KnowledgeJudgeRecommendation,
  KnowledgeRelationType,
  type LocalDocumentKnowledge,
} from '../../../shared/knowledgeAudit/constants';

/** 历史事实缓存回读时的提取方式校验：未知/缺失按规则口径回退。 */
const EXTRACTION_MODES = new Set<string>(Object.values(KnowledgeExtractionMode));
const readExtractionMode = (value: unknown): KnowledgeExtractionMode =>
  typeof value === 'string' && EXTRACTION_MODES.has(value)
    ? (value as KnowledgeExtractionMode)
    : KnowledgeExtractionMode.Rules;

// ---------------------------------------------------------------------------
// 表结构（开发方案 §13.1-§13.4）
// ---------------------------------------------------------------------------

export const initializeKnowledgeAuditTables = (db: Database.Database): void => {
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS knowledge_audit_jobs (
        id TEXT PRIMARY KEY,
        batch_id TEXT NOT NULL,
        owner_scope TEXT NOT NULL,
        tenant_id TEXT,
        knowledge_base_id TEXT,
        file_path TEXT NOT NULL,
        file_name TEXT NOT NULL,
        file_hash TEXT NOT NULL,
        file_mtime_ms INTEGER,
        source_type TEXT NOT NULL,
        status TEXT NOT NULL,
        selected INTEGER NOT NULL DEFAULT 0,
        uploaded INTEGER NOT NULL DEFAULT 0,
        tianwen_document_id TEXT,
        parse_coverage REAL,
        detection_truncated INTEGER NOT NULL DEFAULT 0,
        parser_version TEXT,
        error_code TEXT,
        error_message TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_ka_jobs_scope_status
        ON knowledge_audit_jobs(owner_scope, status, updated_at DESC);

      CREATE INDEX IF NOT EXISTS idx_ka_jobs_batch
        ON knowledge_audit_jobs(batch_id, created_at);

      CREATE TABLE IF NOT EXISTS knowledge_local_documents (
        file_id TEXT PRIMARY KEY,
        owner_scope TEXT NOT NULL,
        tenant_id TEXT,
        knowledge_base_id TEXT,
        file_path TEXT NOT NULL,
        file_name TEXT NOT NULL,
        file_hash TEXT NOT NULL,
        file_mtime_ms INTEGER,
        title TEXT,
        summary TEXT NOT NULL,
        keywords_json TEXT NOT NULL,
        entities_json TEXT NOT NULL,
        claims_json TEXT NOT NULL,
        extraction_mode TEXT NOT NULL DEFAULT 'rules',
        extraction_confidence REAL NOT NULL DEFAULT 0.6,
        uploaded INTEGER NOT NULL DEFAULT 0,
        tianwen_document_id TEXT,
        extracted_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        -- 上传到天问时该文件的完整内容哈希；与 file_hash 不一致 = 云端是旧版（不同步）
        uploaded_file_hash TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_ka_docs_scope
        ON knowledge_local_documents(owner_scope, updated_at DESC);

      CREATE INDEX IF NOT EXISTS idx_ka_docs_path
        ON knowledge_local_documents(owner_scope, file_path);

      CREATE TABLE IF NOT EXISTS knowledge_audit_relations (
        relation_id TEXT PRIMARY KEY,
        owner_scope TEXT NOT NULL,
        tenant_id TEXT,
        knowledge_base_id TEXT,
        batch_id TEXT NOT NULL,
        job_id TEXT NOT NULL,
        left_file_id TEXT NOT NULL,
        right_file_id TEXT,
        right_is_history INTEGER NOT NULL DEFAULT 0,
        right_file_name TEXT,
        relation_type TEXT NOT NULL,
        confidence REAL NOT NULL,
        subject TEXT NOT NULL,
        predicate TEXT NOT NULL,
        left_value TEXT,
        right_value TEXT,
        scope_overlap INTEGER,
        time_overlap TEXT,
        reason TEXT,
        recommendation TEXT NOT NULL DEFAULT 'none',
        left_evidence_json TEXT NOT NULL DEFAULT '[]',
        right_evidence_json TEXT NOT NULL DEFAULT '[]',
        resolved INTEGER NOT NULL DEFAULT 0,
        resolved_action TEXT,
        resolved_comment TEXT,
        resolved_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_ka_rel_batch
        ON knowledge_audit_relations(owner_scope, batch_id, resolved);

      CREATE INDEX IF NOT EXISTS idx_ka_rel_job
        ON knowledge_audit_relations(job_id, resolved);

      CREATE TABLE IF NOT EXISTS knowledge_audit_actions (
        decision_id TEXT PRIMARY KEY,
        owner_scope TEXT NOT NULL,
        batch_id TEXT NOT NULL,
        job_id TEXT NOT NULL,
        file_id TEXT NOT NULL,
        selected INTEGER NOT NULL,
        action TEXT NOT NULL,
        related_file_ids_json TEXT NOT NULL DEFAULT '[]',
        comment TEXT,
        decided_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_ka_actions_job
        ON knowledge_audit_actions(job_id, decided_at DESC);
    `);

    // 旧库迁移：早期版本的建表 SQL 没有 detection_truncated 列，CREATE TABLE IF
    // NOT EXISTS 不会补列，这里用 PRAGMA table_info 检查后显式 ALTER（同 sqliteStore）。
    const jobColumns = db.pragma('table_info(knowledge_audit_jobs)') as Array<{ name: string }>;
    if (!jobColumns.some((column) => column.name === 'detection_truncated')) {
      db.exec('ALTER TABLE knowledge_audit_jobs ADD COLUMN detection_truncated INTEGER NOT NULL DEFAULT 0');
    }
    // 本地知识库不存副本：任务的 local_file_path 已无读点（上传、不同步判定一律用 job.filePath），
    // 新库不再建这一列，旧库删掉。删列失败只告警，退化成"留列不用"，不阻断启动。
    if (jobColumns.some((column) => column.name === 'local_file_path')) {
      try {
        db.exec('ALTER TABLE knowledge_audit_jobs DROP COLUMN local_file_path');
      } catch (error) {
        console.warn('[KnowledgeAudit] failed to drop the retired local_file_path column:', error);
      }
    }
    for (const column of ['local_document_id']) {
      if (!jobColumns.some((existing) => existing.name === column)) {
        db.exec(`ALTER TABLE knowledge_audit_jobs ADD COLUMN ${column} TEXT`);
      }
    }
    const relationColumns = db.pragma('table_info(knowledge_audit_relations)') as Array<{ name: string }>;
    if (!relationColumns.some((column) => column.name === 'keep_choice')) {
      db.exec('ALTER TABLE knowledge_audit_relations ADD COLUMN keep_choice TEXT');
    }
    // 旧库的历史事实缓存没有提取方式/置信度列，补列后旧行按规则口径回退。
    const documentColumns = db.pragma('table_info(knowledge_local_documents)') as Array<{ name: string }>;
    if (!documentColumns.some((column) => column.name === 'extraction_mode')) {
      db.exec("ALTER TABLE knowledge_local_documents ADD COLUMN extraction_mode TEXT NOT NULL DEFAULT 'rules'");
    }
    if (!documentColumns.some((column) => column.name === 'extraction_confidence')) {
      db.exec('ALTER TABLE knowledge_local_documents ADD COLUMN extraction_confidence REAL NOT NULL DEFAULT 0.6');
    }
    // 文档更新语义：补 uploaded_file_hash 列。已上传行的云端内容就是上传时的 file_hash，
    // 直接回填；缺失时视为“云端内容未知”，不参与不同步判定。
    if (!documentColumns.some((column) => column.name === 'uploaded_file_hash')) {
      db.exec('ALTER TABLE knowledge_local_documents ADD COLUMN uploaded_file_hash TEXT');
      db.exec('UPDATE knowledge_local_documents SET uploaded_file_hash = file_hash WHERE uploaded = 1');
    }
    // Legacy mirrored upserts replaced the payload but kept the original directional IDs.
    // Only repair unresolved batch peers with distinct names proving the reverse direction.
    // After swapping, right_file_name matches the right job, so subsequent runs are no-ops.
    db.exec(`UPDATE knowledge_audit_relations AS r
      SET job_id = right_file_id, left_file_id = right_file_id, right_file_id = left_file_id
      WHERE resolved = 0 AND right_is_history = 0 AND job_id = left_file_id
        AND EXISTS (
          SELECT 1 FROM knowledge_audit_jobs AS l
          JOIN knowledge_audit_jobs AS peer ON peer.id = r.right_file_id
          WHERE l.id = r.left_file_id
            AND l.owner_scope = r.owner_scope AND peer.owner_scope = r.owner_scope
            AND l.batch_id = r.batch_id AND peer.batch_id = r.batch_id
            AND l.tenant_id IS r.tenant_id AND peer.tenant_id IS r.tenant_id
            AND l.knowledge_base_id IS r.knowledge_base_id AND peer.knowledge_base_id IS r.knowledge_base_id
            AND r.right_file_name = l.file_name AND r.right_file_name != peer.file_name
        )`);

    if (!jobColumns.some((column) => column.name === 'local_confirmation_required')) {
      db.exec('ALTER TABLE knowledge_audit_jobs ADD COLUMN local_confirmation_required INTEGER NOT NULL DEFAULT 0');
      // Preserve old review decisions even if a conflicting peer is subsequently deleted.
      db.prepare(`UPDATE knowledge_audit_jobs SET local_confirmation_required = 1
        WHERE status = ? OR EXISTS (
          SELECT 1 FROM knowledge_audit_relations r
          WHERE (r.job_id = knowledge_audit_jobs.id OR r.left_file_id = knowledge_audit_jobs.id
            OR r.right_file_id = knowledge_audit_jobs.id)
            AND (r.relation_type IN (?, ?) OR (r.relation_type = ? AND r.confidence >= ?))
        )`).run(Status.AwaitingReview, KnowledgeRelationType.Contradicts, KnowledgeRelationType.Supersedes,
        KnowledgeRelationType.Uncertain, KNOWLEDGE_AUDIT_CONFIDENCE.possibleThreshold);
    }
  })();
};

// ---------------------------------------------------------------------------
// 行类型
// ---------------------------------------------------------------------------

export interface KnowledgeAuditJobRow {
  localDocumentId?: string;
  localConfirmationRequired: boolean;
  jobId: string;
  batchId: string;
  ownerScope: string;
  tenantId?: string;
  knowledgeBaseId?: string;
  filePath: string;
  fileName: string;
  fileHash: string;
  fileMtimeMs?: number;
  sourceType: KnowledgeAuditSourceType;
  status: KnowledgeAuditStatus;
  selected: boolean;
  uploaded: boolean;
  tianwenDocumentId?: string;
  /** 检测范围被截断（预算/覆盖率），结果可能不完整。 */
  detectionTruncated: boolean;
  parseCoverage?: number;
  parserVersion?: string;
  errorCode?: string;
  errorMessage?: string;
  createdAt: number;
  updatedAt: number;
}

export interface CreateJobInput {
  batchId: string;
  ownerScope: string;
  tenantId?: string;
  knowledgeBaseId?: string;
  filePath: string;
  fileName: string;
  fileHash: string;
  fileMtimeMs?: number;
  sourceType: KnowledgeAuditSourceType;
}

export interface UpdateJobInput {
  status?: KnowledgeAuditStatus;
  localConfirmationRequired?: boolean;
  fileHash?: string;
  fileMtimeMs?: number;
  parseCoverage?: number;
  parserVersion?: string;
  detectionTruncated?: boolean;
  errorCode?: string | null;
  errorMessage?: string | null;
}

export interface HistoryDocumentRow {
  fileId: string;
  ownerScope: string;
  tenantId?: string;
  knowledgeBaseId?: string;
  filePath: string;
  fileName: string;
  fileHash: string;
  fileMtimeMs?: number;
  title?: string;
  knowledge: LocalDocumentKnowledge;
  uploaded: boolean;
  tianwenDocumentId?: string;
  /** 上传到天问时的内容哈希；与 fileHash 不一致 = 云端是旧版。 */
  uploadedFileHash?: string;
}

export interface SaveLocalDocumentInput {
  fileId: string;
  ownerScope: string;
  tenantId?: string;
  knowledgeBaseId?: string;
  filePath: string;
  fileName: string;
  fileHash: string;
  fileMtimeMs?: number;
  /** 文档标题（来自解析结果，独立于 knowledge 对象）。 */
  title?: string;
  knowledge: LocalDocumentKnowledge;
  uploaded?: boolean;
  tianwenDocumentId?: string;
  /** 覆盖保留的上传状态对应的内容哈希（已上传文档刷新事实时结转）。 */
  uploadedFileHash?: string;
}

export interface HistoryScope {
  ownerScope: string;
  tenantId?: string;
  knowledgeBaseId?: string;
}

export interface SaveRelationInput {
  relationId: string;
  ownerScope: string;
  tenantId?: string;
  knowledgeBaseId?: string;
  batchId: string;
  jobId: string;
  leftFileId: string;
  rightFileId?: string;
  rightIsHistory: boolean;
  rightFileName?: string;
  relationType: KnowledgeRelationType;
  confidence: number;
  subject: string;
  predicate: string;
  leftValue?: string;
  rightValue?: string;
  scopeOverlap?: boolean;
  timeOverlap?: 'yes' | 'no' | 'uncertain';
  reason?: string;
  recommendation: KnowledgeJudgeRecommendation;
  leftEvidence: KnowledgeEvidenceView[];
  rightEvidence: KnowledgeEvidenceView[];
}

export interface RelationRow {
  relationId: string;
  batchId: string;
  jobId: string;
  leftFileId: string;
  rightFileId?: string;
  rightIsHistory: boolean;
  rightFileName?: string;
  relationType: KnowledgeRelationType;
  confidence: number;
  subject: string;
  predicate: string;
  leftValue?: string;
  rightValue?: string;
  scopeOverlap?: boolean;
  timeOverlap?: 'yes' | 'no' | 'uncertain';
  reason?: string;
  recommendation: KnowledgeJudgeRecommendation;
  leftEvidence: KnowledgeEvidenceView[];
  rightEvidence: KnowledgeEvidenceView[];
  resolved: boolean;
  keepChoice?: KnowledgeConflictKeepChoice;
  resolvedAction?: KnowledgeDecisionAction;
  resolvedComment?: string;
}

const newId = (prefix: string): string =>
  `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}`;

const parseJson = <T,>(raw: string, fallback: T): T => {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
};

const now = (): number => Date.now();

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export class KnowledgeAuditStore {
  constructor(private readonly db: Database.Database) {}

  /** Synchronous only: publish events and perform admission after this returns. */
  transaction<T>(operation: () => T): T {
    return this.db.transaction(operation)();
  }

  // —— jobs ——

  createJob(input: CreateJobInput): KnowledgeAuditJobRow {
    const jobId = newId('job');
    const timestamp = now();
    this.db
      .prepare(
        `INSERT INTO knowledge_audit_jobs (
          id, batch_id, owner_scope, tenant_id, knowledge_base_id,
          file_path, file_name, file_hash, file_mtime_ms, source_type,
          status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        jobId,
        input.batchId,
        input.ownerScope,
        input.tenantId ?? null,
        input.knowledgeBaseId ?? null,
        input.filePath,
        input.fileName,
        input.fileHash,
        input.fileMtimeMs ?? null,
        input.sourceType,
        'pending',
        timestamp,
        timestamp,
      );
    return this.getJobOrThrow(jobId);
  }

  updateJob(jobId: string, input: UpdateJobInput): void {
    const sets: string[] = [];
    const values: unknown[] = [];
    if (input.status !== undefined) {
      sets.push('status = ?');
      values.push(input.status);
      if (input.status === Status.AwaitingReview && input.localConfirmationRequired === undefined) {
        sets.push('local_confirmation_required = 1');
      }
    }
    if (input.localConfirmationRequired !== undefined) {
      sets.push('local_confirmation_required = ?');
      values.push(input.localConfirmationRequired ? 1 : 0);
    }
    if (input.fileHash !== undefined) {
      sets.push('file_hash = ?');
      values.push(input.fileHash);
    }
    if (input.fileMtimeMs !== undefined) {
      sets.push('file_mtime_ms = ?');
      values.push(input.fileMtimeMs);
    }
    if (input.detectionTruncated !== undefined) {
      sets.push('detection_truncated = ?');
      values.push(input.detectionTruncated ? 1 : 0);
    }
    if (input.parseCoverage !== undefined) {
      sets.push('parse_coverage = ?');
      values.push(input.parseCoverage);
    }
    if (input.parserVersion !== undefined) {
      sets.push('parser_version = ?');
      values.push(input.parserVersion);
    }
    if (input.errorCode !== undefined) {
      sets.push('error_code = ?');
      values.push(input.errorCode);
    }
    if (input.errorMessage !== undefined) {
      sets.push('error_message = ?');
      values.push(input.errorMessage);
    }
    if (sets.length === 0) return;
    sets.push('updated_at = ?');
    values.push(now(), jobId);
    this.db
      .prepare(`UPDATE knowledge_audit_jobs SET ${sets.join(', ')} WHERE id = ?`)
      .run(...values);
  }

  getJob(jobId: string): KnowledgeAuditJobRow | undefined {
    const row = this.db
      .prepare('SELECT * FROM knowledge_audit_jobs WHERE id = ?')
      .get(jobId) as Record<string, unknown> | undefined;
    return row ? this.toJobRow(row) : undefined;
  }

  /**
   * 按入库文档 ID 查绑定的审计任务。本地知识库不分账号，这里不过滤 owner_scope，
   * 切换账号后删除文档也能清掉其他账号名下的孤儿绑定；删除时按各行自己的 ownerScope 走。
   */
  listJobsByLocalDocument(localDocumentId: string): KnowledgeAuditJobRow[] {
    const rows = this.db
      .prepare('SELECT * FROM knowledge_audit_jobs WHERE local_document_id = ? ORDER BY created_at ASC')
      .all(localDocumentId) as Record<string, unknown>[];
    return rows.map((row) => this.toJobRow(row));
  }

  listJobs(filter: { ownerScope: string; batchId?: string; statuses?: KnowledgeAuditStatus[] }): KnowledgeAuditJobRow[] {
    const clauses = ['owner_scope = ?'];
    const values: unknown[] = [filter.ownerScope];
    if (filter.batchId) {
      clauses.push('batch_id = ?');
      values.push(filter.batchId);
    }
    if (filter.statuses?.length) {
      clauses.push(`status IN (${filter.statuses.map(() => '?').join(',')})`);
      values.push(...filter.statuses);
    }
    const rows = this.db
      .prepare(`SELECT * FROM knowledge_audit_jobs WHERE ${clauses.join(' AND ')} ORDER BY created_at ASC`)
      .all(...values) as Record<string, unknown>[];
    return rows.map((row) => this.toJobRow(row));
  }

  /**
   * 冲突检查放行后把任务绑到本地知识库的记录上。知识库不存副本，理论上路径不会再漂移；
   * 这里仍把事实行的 file_path 对齐一次（等值写入），避免将来引入漂移时两边不一致。
   */
  markAdmitted(jobId: string, localDocumentId: string): void {
    this.db.transaction(() => {
      this.db.prepare(`UPDATE knowledge_audit_jobs
        SET local_document_id = ?, error_code = NULL, error_message = NULL, updated_at = ?
        WHERE id = ?`).run(localDocumentId, now(), jobId);
      this.db.prepare(`
        UPDATE knowledge_local_documents SET file_path = (
          SELECT file_path FROM knowledge_audit_jobs WHERE id = ?
        ), updated_at = ? WHERE file_id = ?`)
        .run(jobId, now(), jobId);
      // 入库后这份文档的事实缓存是唯一权威来源：与其**同路径**的其他缓存行一并失效，
      // 否则同一路径的历史多行会被当成 N 份历史文档参与比较。
      // 内容相同但路径不同的文档是两条独立记录（用户可选择都保留），不在这里合并。
      const row = this.db
        .prepare('SELECT owner_scope FROM knowledge_local_documents WHERE file_id = ?')
        .get(jobId) as { owner_scope: string } | undefined;
      if (row) {
        this.db.prepare(
          `DELETE FROM knowledge_local_documents
           WHERE owner_scope = ? AND file_id != ? AND file_path = (
             SELECT file_path FROM knowledge_local_documents WHERE file_id = ?
           )`,
        ).run(row.owner_scope, jobId, jobId);
      }
    })();
  }

  markUploaded(jobId: string, tianwenDocumentId?: string): void {
    this.db
      .prepare(
        `UPDATE knowledge_audit_jobs
         SET uploaded = 1, tianwen_document_id = ?, status = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(tianwenDocumentId ?? null, Status.Uploaded, now(), jobId);
  }

  /**
   * 「删除解析」删除云端成功后的绑定重置：按云文档 id 清掉所有绑定
   * （天问按内容去重，同内容多条本地记录共用同一份云文档），任务回到可放行态
   * 并保留勾选（放行哈希未变可直接再上传），事实行只清云端三件套。
   *
   * 与 deleteJob 语义相反：这里**不删任何**检测事实、冲突关系或足迹 ——
   * 删除解析只删云端那份解析，本地检查记录按语义保留。
   */
  resetCloudBindings(ownerScope: string, tianwenDocumentId: string): Array<{ jobId: string; batchId: string }> {
    return this.db.transaction(() => {
      const jobs = this.db
        .prepare(
          `SELECT id AS jobId, batch_id AS batchId FROM knowledge_audit_jobs
           WHERE owner_scope = ? AND tianwen_document_id = ? ORDER BY created_at ASC`,
        )
        .all(ownerScope, tianwenDocumentId) as Array<{ jobId: string; batchId: string }>;
      this.db
        .prepare(
          `UPDATE knowledge_audit_jobs
           SET uploaded = 0,
               tianwen_document_id = NULL,
               -- 任务状态里的绑定态随之回落；其他状态的脏行只清绑定，不改状态。
               status = CASE WHEN status = 'uploaded' THEN 'ready_for_selection' ELSE status END,
               selected = CASE WHEN status = 'uploaded' THEN 1 ELSE selected END,
               updated_at = ?
           WHERE owner_scope = ? AND tianwen_document_id = ?`,
        )
        .run(now(), ownerScope, tianwenDocumentId);
      this.db
        .prepare(
          `UPDATE knowledge_local_documents
           SET uploaded = 0, tianwen_document_id = NULL, uploaded_file_hash = NULL, updated_at = ?
           WHERE owner_scope = ? AND tianwen_document_id = ?`,
        )
        .run(now(), ownerScope, tianwenDocumentId);
      return jobs;
    })();
  }

  setSelection(jobId: string, selected: boolean): void {
    this.db
      .prepare('UPDATE knowledge_audit_jobs SET selected = ?, updated_at = ? WHERE id = ?')
      .run(selected ? 1 : 0, now(), jobId);
  }

  /** 应用重启恢复：pending～comparing 的任务可从安全步骤重跑，卡在 uploading 的任务重试上传（§12.2）。 */
  listResumableJobs(ownerScope: string): KnowledgeAuditJobRow[] {
    return this.listJobs({
      ownerScope,
      statuses: [
        Status.Pending,
        Status.Hashing,
        Status.Parsing,
        Status.Extracting,
        Status.Extracted,
        Status.Comparing,
        Status.Uploading,
      ],
    });
  }

  // —— local documents（历史事实缓存）——

  saveLocalDocument(input: SaveLocalDocumentInput): void {
    const timestamp = now();
    this.db
      .prepare(
        `INSERT INTO knowledge_local_documents (
          file_id, owner_scope, tenant_id, knowledge_base_id,
          file_path, file_name, file_hash, file_mtime_ms, title,
          summary, keywords_json, entities_json, claims_json,
          extraction_mode, extraction_confidence,
          uploaded, tianwen_document_id, uploaded_file_hash, extracted_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(file_id) DO UPDATE SET
          owner_scope = excluded.owner_scope,
          tenant_id = excluded.tenant_id,
          knowledge_base_id = excluded.knowledge_base_id,
          file_path = excluded.file_path,
          file_name = excluded.file_name,
          file_hash = excluded.file_hash,
          file_mtime_ms = excluded.file_mtime_ms,
          title = excluded.title,
          summary = excluded.summary,
          keywords_json = excluded.keywords_json,
          entities_json = excluded.entities_json,
          claims_json = excluded.claims_json,
          extraction_mode = excluded.extraction_mode,
          extraction_confidence = excluded.extraction_confidence,
          uploaded = excluded.uploaded,
          tianwen_document_id = excluded.tianwen_document_id,
          uploaded_file_hash = COALESCE(excluded.uploaded_file_hash, knowledge_local_documents.uploaded_file_hash),
          updated_at = excluded.updated_at`,
      )
      .run(
        input.fileId,
        input.ownerScope,
        input.tenantId ?? null,
        input.knowledgeBaseId ?? null,
        input.filePath,
        input.fileName,
        input.fileHash,
        input.fileMtimeMs ?? null,
        input.title ?? null,
        input.knowledge.summary,
        JSON.stringify(input.knowledge.keywords),
        JSON.stringify(input.knowledge.entities),
        JSON.stringify(input.knowledge.claims),
        input.knowledge.extractionMode,
        input.knowledge.extractionConfidence,
        input.uploaded ? 1 : 0,
        input.tianwenDocumentId ?? null,
        input.uploadedFileHash ?? null,
        input.knowledge.extractedAt,
        timestamp,
      );

    // 同一路径只留这一份最新缓存（§14.5 缓存失效）：旧哈希的旧版本行、
    // 以及重复提交留下的同哈希旧行一并失效 —— 同一文档以最新内容为准，
    // 旧事实不再参与后续比较，避免同一文档的重复缓存按份数膨胀出重复冲突。
    this.db
      .prepare(
        `DELETE FROM knowledge_local_documents
         WHERE owner_scope = ? AND file_path = ? AND file_id != ?`,
      )
      .run(input.ownerScope, input.filePath, input.fileId);
  }

  listHistoryDocuments(scope: HistoryScope, limit = 200): HistoryDocumentRow[] {
    const clauses = ['owner_scope = ?'];
    const values: unknown[] = [scope.ownerScope];
    if (scope.tenantId) {
      clauses.push('(tenant_id = ? OR tenant_id IS NULL)');
      values.push(scope.tenantId);
    }
    if (scope.knowledgeBaseId) {
      clauses.push('(knowledge_base_id = ? OR knowledge_base_id IS NULL)');
      values.push(scope.knowledgeBaseId);
    }
    const rows = this.db
      .prepare(
        `SELECT * FROM knowledge_local_documents WHERE ${clauses.join(' AND ')}
         ORDER BY updated_at DESC LIMIT ?`,
      )
      .all(...values, limit) as Record<string, unknown>[];
    return rows.map((row) => this.toHistoryRow(row));
  }

  hasHistoryDocument(fileId: string, ownerScope: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM knowledge_local_documents WHERE file_id = ? AND owner_scope = ?')
      .get(fileId, ownerScope));
  }

  /**
   * 按 file_id 取历史事实行。冲突决策的排除侧可能是一条**刷新后**的事实行
   * （file_id 为 kref-*，不是任务 id），需要从它回溯到已入库的本地文档。
   */
  getHistoryDocument(fileId: string, ownerScope: string): HistoryDocumentRow | undefined {
    const row = this.db
      .prepare('SELECT * FROM knowledge_local_documents WHERE file_id = ? AND owner_scope = ?')
      .get(fileId, ownerScope) as Record<string, unknown> | undefined;
    return row ? this.toHistoryRow(row) : undefined;
  }

  /** 本地去重（§4）：按 owner + 哈希查最近一条历史文档，命中则复用，避免重复解析。 */
  findHistoryDocumentByHash(ownerScope: string, fileHash: string): HistoryDocumentRow | undefined {
    const row = this.db
      .prepare(
        `SELECT * FROM knowledge_local_documents
         WHERE owner_scope = ? AND file_hash = ?
         ORDER BY updated_at DESC LIMIT 1`,
      )
      .get(ownerScope, fileHash) as Record<string, unknown> | undefined;
    return row ? this.toHistoryRow(row) : undefined;
  }

  /**
   * 按精确路径查该文档当前的历史事实缓存行（同路径只留最新一份）。
   * 已入库文档的库内副本路径是稳定身份；覆盖重传用它找云端旧文档句柄。
   * scope 可选：提交去重口径的**严格**隔离键匹配（与 excludeUnchangedAdmittedFiles
   * 对 job.tenantId/knowledgeBaseId 的严格相等一致）—— NULL 历史行不算跨 scope 可用；
   * 比较阶段取事实请用 listHistoryDocuments 的宽松口径（OR IS NULL）。
   */
  findHistoryDocumentByPath(
    ownerScope: string,
    filePath: string,
    scope?: Pick<HistoryScope, 'tenantId' | 'knowledgeBaseId'>,
  ): HistoryDocumentRow | undefined {
    const clauses = ['owner_scope = ?', 'file_path = ?'];
    const values: unknown[] = [ownerScope, filePath];
    if (scope) {
      clauses.push('tenant_id IS ?');
      values.push(scope.tenantId ?? null);
      clauses.push('knowledge_base_id IS ?');
      values.push(scope.knowledgeBaseId ?? null);
    }
    const row = this.db
      .prepare(
        `SELECT * FROM knowledge_local_documents
         WHERE ${clauses.join(' AND ')}
         ORDER BY updated_at DESC LIMIT 1`,
      )
      .get(...values) as Record<string, unknown> | undefined;
    return row ? this.toHistoryRow(row) : undefined;
  }

  /**
   * 删除一批历史缓存行留下的关系与决策足迹（不删缓存行本身，也不碰任务行）。
   * 事实被刷新替换后，引用旧内容 file_id 的冲突记录随之失效：不清理会让旧服务
   * 半径的 relation 挂在新行身外，审核面板出现指向已不存在的旧事实的阻断。
   */
  deleteHistoryFootprints(fileIds: string[], ownerScope: string): number {
    if (fileIds.length === 0) return 0;
    const placeholders = fileIds.map(() => '?').join(',');
    this.db.transaction(() => {
      this.db
        .prepare(
          `DELETE FROM knowledge_audit_relations
           WHERE owner_scope = ? AND (left_file_id IN (${placeholders}) OR right_file_id IN (${placeholders}))`,
        )
        .run(ownerScope, ...fileIds, ...fileIds);
      this.db
        .prepare(
          `DELETE FROM knowledge_audit_actions WHERE owner_scope = ? AND file_id IN (${placeholders})`,
        )
        .run(ownerScope, ...fileIds);
    })();
    return fileIds.length;
  }

  /** 删除一条本地历史缓存（只删本地事实，不影响天问文档）。 */
  deleteHistoryDocument(fileId: string, ownerScope: string): boolean {
    const info = this.db
      .prepare('DELETE FROM knowledge_local_documents WHERE file_id = ? AND owner_scope = ?')
      .run(fileId, ownerScope);
    return info.changes > 0;
  }

  /**
   * 同路径旧任务失效（§11.4 文件检测后被修改 → 原检测结果失效）：
   * 重新提交该路径审计时，旧哈希的活跃任务全部标记 failed + hash_changed，
   * 面板只留最新任务（其哈希为当前内容）。已上传/失败/取消的任务不动。
   * 返回失效条数。
   */
  supersedeJobsByPath(filePath: string, ownerScope: string): number {
    const info = this.db
      .prepare(
        `UPDATE knowledge_audit_jobs
         SET status = ?, error_code = ?, error_message = ?, updated_at = ?
         WHERE owner_scope = ? AND file_path = ? AND local_document_id IS NULL
           AND status NOT IN (?, ?, ?, ?)`,
      )
      .run(
        Status.Failed,
        'hash_changed',
        '文件已有更新的检测任务，请使用最新一条',
        now(),
        ownerScope,
        filePath,
        Status.Uploaded,
        Status.PartiallyUploaded,
        Status.Failed,
        Status.Cancelled,
      );
    return info.changes;
  }

  /**
   * 删除一个本地任务（§11.2 从本次上传集合排除，保守对齐方案）：
   * 任务行 + 该任务作为左右两侧参与的关系 + 其本地事实缓存与决策记录
   * （文件已从本地入库移除 → 缓存同步清除，不再保留已删除文件的缓存）。
   */
  deleteJob(jobId: string, ownerScope: string): boolean {
    const job = this.getJob(jobId);
    if (!job || job.ownerScope !== ownerScope) return false;
    this.db.transaction(() => {
      this.db
        .prepare(
          'DELETE FROM knowledge_audit_relations WHERE owner_scope = ? AND (job_id = ? OR left_file_id = ? OR right_file_id = ?)',
        )
        .run(ownerScope, jobId, jobId, jobId);
      this.db.prepare('DELETE FROM knowledge_audit_actions WHERE owner_scope = ? AND (job_id = ? OR file_id = ?)')
        .run(ownerScope, jobId, jobId);
      this.db.prepare('DELETE FROM knowledge_audit_jobs WHERE id = ?').run(jobId);
      this.db
        .prepare('DELETE FROM knowledge_local_documents WHERE file_id = ? AND owner_scope = ?')
        .run(jobId, ownerScope);
    })();
    return true;
  }

  /**
   * 上传成功后仅更新文档缓存的上传状态，不覆盖已提取事实。
   * uploadedFileHash 为本次上传的完整内容哈希；缺省时保留既有值（COALESCE）。
   */
  markDocumentUploaded(fileId: string, tianwenDocumentId?: string, uploadedFileHash?: string): void {
    this.db
      .prepare(
        `UPDATE knowledge_local_documents
         SET uploaded = 1, tianwen_document_id = ?, uploaded_file_hash = COALESCE(?, uploaded_file_hash), updated_at = ?
         WHERE file_id = ?`,
      )
      .run(tianwenDocumentId ?? null, uploadedFileHash ?? null, now(), fileId);
  }

  /**
   * 已入库文档内容更新后，立即把新内容哈希落到事实行（“不同步”徽标即时出现，
   * 不用等 30s 去抖的事实重提取）。只更新哈希与 mtime：提取的事实仍描述旧内容，
   * 由去抖后的 refreshDocumentFacts 按“事实落后于内容”信号重提取。
   * 上传状态与云端句柄原样保留 —— 云端是否旧版由新 fileHash 与 uploadedFileHash 对比得出。
   */
  markDocumentContentChanged(fileId: string, fileHash: string, fileMtimeMs?: number): void {
    this.db
      .prepare(
        `UPDATE knowledge_local_documents
         SET file_hash = ?, file_mtime_ms = COALESCE(?, file_mtime_ms), updated_at = ?
         WHERE file_id = ?`,
      )
      .run(fileHash, fileMtimeMs ?? null, now(), fileId);
  }

  // —— relations ——

  /** Typed decisions freeze the reviewed payload so a mirrored rerun cannot invert A/B intent. */
  saveRelation(input: SaveRelationInput): void {
    const timestamp = now();
    this.db
      .prepare(
        `INSERT INTO knowledge_audit_relations (
          relation_id, owner_scope, tenant_id, knowledge_base_id,
          batch_id, job_id, left_file_id, right_file_id, right_is_history, right_file_name,
          relation_type, confidence, subject, predicate, left_value, right_value,
          scope_overlap, time_overlap, reason, recommendation,
          left_evidence_json, right_evidence_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(relation_id) DO UPDATE SET
          job_id = excluded.job_id,
          left_file_id = excluded.left_file_id,
          right_file_id = excluded.right_file_id,
          right_is_history = excluded.right_is_history,
          relation_type = excluded.relation_type,
          confidence = excluded.confidence,
          subject = excluded.subject,
          predicate = excluded.predicate,
          left_value = excluded.left_value,
          right_value = excluded.right_value,
          scope_overlap = excluded.scope_overlap,
          time_overlap = excluded.time_overlap,
          reason = excluded.reason,
          recommendation = excluded.recommendation,
          left_evidence_json = excluded.left_evidence_json,
          right_evidence_json = excluded.right_evidence_json,
          right_file_name = excluded.right_file_name,
          updated_at = excluded.updated_at
        WHERE knowledge_audit_relations.keep_choice IS NULL`,
      )
      .run(
        input.relationId,
        input.ownerScope,
        input.tenantId ?? null,
        input.knowledgeBaseId ?? null,
        input.batchId,
        input.jobId,
        input.leftFileId,
        input.rightFileId ?? null,
        input.rightIsHistory ? 1 : 0,
        input.rightFileName ?? null,
        input.relationType,
        input.confidence,
        input.subject,
        input.predicate,
        input.leftValue ?? null,
        input.rightValue ?? null,
        input.scopeOverlap === undefined ? null : input.scopeOverlap ? 1 : 0,
        input.timeOverlap ?? null,
        input.reason ?? null,
        input.recommendation,
        JSON.stringify(input.leftEvidence),
        JSON.stringify(input.rightEvidence),
        timestamp,
        timestamp,
      );
  }

  listRelations(filter: { ownerScope: string; batchId?: string; jobId?: string; unresolvedOnly?: boolean }): RelationRow[] {
    const clauses = ['owner_scope = ?'];
    const values: unknown[] = [filter.ownerScope];
    if (filter.batchId) {
      clauses.push('batch_id = ?');
      values.push(filter.batchId);
    }
    if (filter.jobId) {
      clauses.push('job_id = ?');
      values.push(filter.jobId);
    }
    if (filter.unresolvedOnly) {
      clauses.push('resolved = 0');
    }
    const rows = this.db
      .prepare(`SELECT * FROM knowledge_audit_relations WHERE ${clauses.join(' AND ')} ORDER BY created_at ASC`)
      .all(...values) as Record<string, unknown>[];
    return rows.map((row) => this.toRelationRow(row));
  }

  listUnresolvedRelations(filter: { ownerScope: string; batchId?: string }): RelationRow[] {
    return this.listRelations({ ...filter, unresolvedOnly: true });
  }

  getRelation(relationId: string, ownerScope?: string): RelationRow | undefined {
    const row = this.db
      .prepare(`SELECT * FROM knowledge_audit_relations WHERE relation_id = ?${ownerScope === undefined ? '' : ' AND owner_scope = ?'}`)
      .get(...(ownerScope === undefined ? [relationId] : [relationId, ownerScope])) as Record<string, unknown> | undefined;
    return row ? this.toRelationRow(row) : undefined;
  }

  resolveRelation(relationId: string, action: KnowledgeDecisionAction, comment?: string, keepChoice?: KnowledgeConflictKeepChoice): void {
    this.db
      .prepare(
        `UPDATE knowledge_audit_relations
         SET resolved = 1, resolved_action = ?, resolved_comment = ?, resolved_at = ?, updated_at = ?,
           keep_choice = COALESCE(?, keep_choice)
         WHERE relation_id = ?`,
      )
      .run(action, comment ?? null, now(), now(), keepChoice ?? null, relationId);
  }

  // —— 决策日志 ——

  recordDecision(input: {
    ownerScope: string;
    batchId: string;
    jobId: string;
    fileId: string;
    selected: boolean;
    action: KnowledgeDecisionAction;
    relatedFileIds?: string[];
    comment?: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO knowledge_audit_actions (
          decision_id, owner_scope, batch_id, job_id, file_id,
          selected, action, related_file_ids_json, comment, decided_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        newId('dec'),
        input.ownerScope,
        input.batchId,
        input.jobId,
        input.fileId,
        input.selected ? 1 : 0,
        input.action,
        JSON.stringify(input.relatedFileIds ?? []),
        input.comment ?? null,
        now(),
        now(),
      );
  }

  // —— 私有 ——

  private getJobOrThrow(jobId: string): KnowledgeAuditJobRow {
    const job = this.getJob(jobId);
    if (!job) throw new Error(`knowledge audit job not found: ${jobId}`);
    return job;
  }

  private toJobRow(row: Record<string, unknown>): KnowledgeAuditJobRow {
    return {
      localDocumentId: typeof row.local_document_id === 'string' ? row.local_document_id : undefined,
      localConfirmationRequired: Boolean(row.local_confirmation_required),
      jobId: String(row.id),
      batchId: String(row.batch_id),
      ownerScope: String(row.owner_scope),
      tenantId: row.tenant_id === null ? undefined : (row.tenant_id as string | undefined),
      knowledgeBaseId: row.knowledge_base_id === null ? undefined : (row.knowledge_base_id as string | undefined),
      filePath: String(row.file_path),
      fileName: String(row.file_name),
      fileHash: String(row.file_hash),
      fileMtimeMs: row.file_mtime_ms === null ? undefined : (row.file_mtime_ms as number | undefined),
      sourceType: row.source_type as KnowledgeAuditSourceType,
      status: row.status as KnowledgeAuditStatus,
      selected: Boolean(row.selected),
      uploaded: Boolean(row.uploaded),
      tianwenDocumentId: row.tianwen_document_id === null ? undefined : (row.tianwen_document_id as string | undefined),
      detectionTruncated: Boolean(row.detection_truncated),
      parseCoverage: row.parse_coverage === null ? undefined : (row.parse_coverage as number | undefined),
      parserVersion: row.parser_version === null ? undefined : (row.parser_version as string | undefined),
      errorCode: row.error_code === null ? undefined : (row.error_code as string | undefined),
      errorMessage: row.error_message === null ? undefined : (row.error_message as string | undefined),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  private toHistoryRow(row: Record<string, unknown>): HistoryDocumentRow {
    const knowledge: LocalDocumentKnowledge = {
      fileId: String(row.file_id),
      summary: String(row.summary),
      keywords: parseJson<string[]>(String(row.keywords_json), []),
      entities: parseJson<LocalDocumentKnowledge['entities']>(String(row.entities_json), []),
      claims: parseJson<LocalDocumentKnowledge['claims']>(String(row.claims_json), []),
      extractionMode: readExtractionMode(row.extraction_mode),
      extractionConfidence: typeof row.extraction_confidence === 'number' ? row.extraction_confidence : 0.6,
      extractedAt: Number(row.extracted_at),
    };
    return {
      fileId: String(row.file_id),
      ownerScope: String(row.owner_scope),
      tenantId: row.tenant_id === null ? undefined : (row.tenant_id as string | undefined),
      knowledgeBaseId: row.knowledge_base_id === null ? undefined : (row.knowledge_base_id as string | undefined),
      filePath: String(row.file_path),
      fileName: String(row.file_name),
      fileHash: String(row.file_hash),
      fileMtimeMs: row.file_mtime_ms === null ? undefined : (row.file_mtime_ms as number | undefined),
      title: row.title === null ? undefined : (row.title as string | undefined),
      knowledge,
      uploaded: Boolean(row.uploaded),
      tianwenDocumentId: row.tianwen_document_id === null ? undefined : (row.tianwen_document_id as string | undefined),
      uploadedFileHash: row.uploaded_file_hash === null ? undefined : (row.uploaded_file_hash as string | undefined),
    };
  }

  private toRelationRow(row: Record<string, unknown>): RelationRow {
    return {
      relationId: String(row.relation_id),
      batchId: String(row.batch_id),
      jobId: String(row.job_id),
      leftFileId: String(row.left_file_id),
      rightFileId: row.right_file_id === null ? undefined : (row.right_file_id as string | undefined),
      rightIsHistory: Boolean(row.right_is_history),
      rightFileName: row.right_file_name === null ? undefined : (row.right_file_name as string | undefined),
      relationType: row.relation_type as KnowledgeRelationType,
      confidence: Number(row.confidence),
      subject: String(row.subject),
      predicate: String(row.predicate),
      leftValue: row.left_value === null ? undefined : (row.left_value as string | undefined),
      rightValue: row.right_value === null ? undefined : (row.right_value as string | undefined),
      scopeOverlap: row.scope_overlap === null ? undefined : Boolean(row.scope_overlap),
      timeOverlap: (row.time_overlap === null ? undefined : (row.time_overlap as 'yes' | 'no' | 'uncertain')),
      reason: row.reason === null ? undefined : (row.reason as string | undefined),
      recommendation: row.recommendation as KnowledgeJudgeRecommendation,
      leftEvidence: parseJson<KnowledgeEvidenceView[]>(String(row.left_evidence_json), []),
      rightEvidence: parseJson<KnowledgeEvidenceView[]>(String(row.right_evidence_json), []),
      resolved: Boolean(row.resolved),
      keepChoice: row.keep_choice == null ? undefined : (row.keep_choice as KnowledgeConflictKeepChoice),
      resolvedAction: row.resolved_action === null ? undefined : (row.resolved_action as KnowledgeDecisionAction),
      resolvedComment: row.resolved_comment === null ? undefined : (row.resolved_comment as string | undefined),
    };
  }
}
