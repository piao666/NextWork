/**
 * 「知识库 → 文档」里本地文档和天问文档合成一份列表的纯逻辑。
 *
 * 本地文档按文件名（和大小）对上天问文档；审核任务优先按本地文档 ID 匹配，仅旧任务按文件名回退。
 * 用户看到的是一份文档，只分有没有解析：**云端有份的都算「已解析」**（含未同步条目——云端那份
 * 解析结果真实存在，用户需要在那里找到「删除解析」兜底），审核或解析进行中的是「解析中」，
 * 失败的是「解析失败」，其余是「未解析」。天问里有、本地没有的文档（cloudOnly）也列进来，不单独分组。
 * 本地内容更新过、天问端还是旧版的文档算 Stale：徽标「未同步」，仍留在「未解析」等「解析」覆盖重传。
 */

import type { LocalKbDocument } from '../../../../shared/docClassify/constants';
import {
  isKnowledgeAuditInboxJob,
  type KnowledgeAuditJobView,
  KnowledgeAuditStatus,
  normalizeKnowledgeDocName,
} from '../../../../shared/knowledgeAudit/constants';
import type { TianwenKbDocument } from '../../../../shared/tianwen/constants';

/** Status shown in the merged list. */
export const KnowledgeDocStatus = {
  /** Only in the local knowledge base. */
  Local: 'local',
  /** Submitted for deep processing; the pre-upload audit is running. */
  Auditing: 'auditing',
  /** The audit found conflicts the user has to confirm. */
  Review: 'review',
  /** Audit done, waiting for the user to pick it for upload. */
  Ready: 'ready',
  Uploading: 'uploading',
  AuditFailed: 'auditFailed',
  /** In Tianwen, still parsing. */
  Parsing: 'parsing',
  /** In Tianwen, parsed. */
  Completed: 'completed',
  /** In Tianwen, parsing failed. */
  ParseFailed: 'parseFailed',
  /** In Tianwen but out of sync: the local copy has newer content than the uploaded version. */
  Stale: 'stale',
} as const;
export type KnowledgeDocStatus = typeof KnowledgeDocStatus[keyof typeof KnowledgeDocStatus];

/** Tianwen parse_status values. */
export const TianwenParseStatus = {
  Pending: 'pending',
  Processing: 'processing',
  Completed: 'completed',
  Failed: 'failed',
} as const;

/** The four words the user sees for a document; no local or cloud. */
export const KnowledgeDocParseState = {
  Unparsed: 'unparsed',
  Parsing: 'parsing',
  Parsed: 'parsed',
  Failed: 'failed',
} as const;
export type KnowledgeDocParseState = typeof KnowledgeDocParseState[keyof typeof KnowledgeDocParseState];

/** Fixed entries at the top of the tree in the 知识库 tab. */
export const KnowledgeDocFilter = {
  All: 'all',
  Parsed: 'parsed',
  Unparsed: 'unparsed',
  /** Not a document filter: shows the pre-upload conflict check instead of the list. */
  Conflicts: 'conflicts',
} as const;
export type KnowledgeDocFilter = typeof KnowledgeDocFilter[keyof typeof KnowledgeDocFilter];

/** Tree selection key of a top entry; prefixed so it never equals a tree node key. */
export const getFilterNodeKey = (filter: KnowledgeDocFilter): string => `filter:${filter}`;

export interface KnowledgeDocRow {
  key: string;
  local: LocalKbDocument | null;
  cloud: TianwenKbDocument | null;
  audit: KnowledgeAuditJobView | null;
  status: KnowledgeDocStatus;
}

export interface KnowledgeDocMatch {
  byLocalId: Map<string, { cloud: TianwenKbDocument | null; audit: KnowledgeAuditJobView | null }>;
  cloudOnly: TianwenKbDocument[];
}

/** 主进程与渲染层共用的归一化口径（shared 常量）。 */
export const normalizeDocName = normalizeKnowledgeDocName;

export const getCloudDocName = (doc: TianwenKbDocument): string => doc.file_name || doc.title || doc.id;

/**
 * The newest audit job per file name; cancelled jobs are ignored.
 * Newest means last submitted (createdAt), then last updated: submitting a path again marks its
 * older active jobs failed at the same moment the new job is created, so updatedAt alone can tie
 * and pick the superseded job while the new one is still queued.
 */
export function getLatestAuditJobs(jobs: ReadonlyArray<KnowledgeAuditJobView>): Map<string, KnowledgeAuditJobView> {
  const latest = new Map<string, KnowledgeAuditJobView>();
  for (const job of jobs) {
    if (job.status === KnowledgeAuditStatus.Cancelled) continue;
    const key = normalizeDocName(job.fileName);
    const current = latest.get(key);
    const newer = !current
      || job.createdAt > current.createdAt
      || (job.createdAt === current.createdAt && job.updatedAt > current.updatedAt);
    if (newer) latest.set(key, job);
  }
  return latest;
}

/** Stable local identity wins; only legacy, unlinked jobs may fall back to a filename. */
export function getAuditForLocalDocument(
  doc: Pick<LocalKbDocument, 'id' | 'name'>,
  jobs: ReadonlyArray<KnowledgeAuditJobView>,
): KnowledgeAuditJobView | null {
  let linked: KnowledgeAuditJobView | null = null;
  let legacy: KnowledgeAuditJobView | null = null;
  const name = normalizeDocName(doc.name);
  for (const job of jobs) {
    if (job.status === KnowledgeAuditStatus.Cancelled) continue;
    const isLinked = job.localDocumentId === doc.id;
    if (!isLinked && (job.localDocumentId || normalizeDocName(job.fileName) !== name)) continue;
    const current = isLinked ? linked : legacy;
    if (!current || job.createdAt > current.createdAt
      || (job.createdAt === current.createdAt && job.updatedAt > current.updatedAt)) {
      if (isLinked) linked = job;
      else legacy = job;
    }
  }
  return linked ?? legacy;
}

/**
 * Pair each local document with its Tianwen document and audit job.
 * An audit job's tianwenDocumentId wins (including a stale binding adopted from an
 * externally uploaded cloud copy); otherwise the same file name and, when Tianwen
 * reports one, the same size. Each Tianwen document pairs with at most one local document.
 */
export function matchKnowledgeDocs(
  localDocs: ReadonlyArray<LocalKbDocument>,
  cloudDocs: ReadonlyArray<TianwenKbDocument>,
  auditJobs: ReadonlyArray<KnowledgeAuditJobView>,
): KnowledgeDocMatch {
  const cloudById = new Map(cloudDocs.map((doc) => [doc.id, doc]));
  const cloudByName = new Map<string, TianwenKbDocument[]>();
  for (const doc of cloudDocs) {
    const key = normalizeDocName(getCloudDocName(doc));
    const list = cloudByName.get(key);
    if (list) list.push(doc);
    else cloudByName.set(key, [doc]);
  }
  const used = new Set<string>();
  const byLocalId: KnowledgeDocMatch['byLocalId'] = new Map();

  for (const local of localDocs) {
    const nameKey = normalizeDocName(local.name);
    const audit = getAuditForLocalDocument(local, auditJobs);
    let cloud: TianwenKbDocument | null = null;
    const auditCloudId = audit?.tianwenDocumentId ?? audit?.staleTianwenDocumentId;
    if (auditCloudId) {
      // 显式绑定是权威的，不参与 used 去重：内容相同的两条路径可能指向同一份云端文档
      // （天问按内容去重，第二次上传命中 409 复用同一份），两条本地记录都必须显示「已解析」。
      cloud = cloudById.get(auditCloudId) ?? null;
    }
    if (!cloud) {
      const candidates = (cloudByName.get(nameKey) ?? []).filter((doc) => !used.has(doc.id));
      cloud = candidates.find((doc) => doc.file_size === local.sizeBytes)
        ?? candidates.find((doc) => typeof doc.file_size !== 'number' || doc.file_size <= 0)
        ?? null;
    }
    if (cloud) used.add(cloud.id);
    byLocalId.set(local.id, { cloud, audit });
  }

  return { byLocalId, cloudOnly: cloudDocs.filter((doc) => !used.has(doc.id)) };
}

export function getCloudParseStatus(doc: TianwenKbDocument): KnowledgeDocStatus {
  switch (doc.parse_status) {
    case TianwenParseStatus.Pending:
    case TianwenParseStatus.Processing:
      return KnowledgeDocStatus.Parsing;
    case TianwenParseStatus.Failed:
      return KnowledgeDocStatus.ParseFailed;
    default:
      return KnowledgeDocStatus.Completed;
  }
}

export function getKnowledgeDocStatus(
  cloud: TianwenKbDocument | null,
  audit: KnowledgeAuditJobView | null,
): KnowledgeDocStatus {
  if (cloud) {
    // 本地内容已更新、天问端还是旧版本：优先按“不同步”呈现，归入未解析树。
    if (audit?.stale) return KnowledgeDocStatus.Stale;
    return getCloudParseStatus(cloud);
  }
  if (!audit || audit.uploaded) return KnowledgeDocStatus.Local;
  switch (audit.status) {
    case KnowledgeAuditStatus.AwaitingReview:
      return KnowledgeDocStatus.Review;
    case KnowledgeAuditStatus.ReadyForSelection:
      return audit.localDocumentId ? KnowledgeDocStatus.Local : KnowledgeDocStatus.Ready;
    case KnowledgeAuditStatus.PartiallyUploaded:
      return KnowledgeDocStatus.Ready;
    case KnowledgeAuditStatus.Uploading:
      return KnowledgeDocStatus.Uploading;
    case KnowledgeAuditStatus.Failed:
      return KnowledgeDocStatus.AuditFailed;
    case KnowledgeAuditStatus.Uploaded:
    case KnowledgeAuditStatus.Cancelled:
      return KnowledgeDocStatus.Local;
    default:
      return KnowledgeDocStatus.Auditing;
  }
}

export function buildLocalRows(
  docs: ReadonlyArray<LocalKbDocument>,
  match: KnowledgeDocMatch,
): KnowledgeDocRow[] {
  return docs.map((local) => {
    const pair = match.byLocalId.get(local.id);
    const cloud = pair?.cloud ?? null;
    const audit = pair?.audit ?? null;
    return { key: `local:${local.id}`, local, cloud, audit, status: getKnowledgeDocStatus(cloud, audit) };
  });
}

export function buildCloudRows(docs: ReadonlyArray<TianwenKbDocument>): KnowledgeDocRow[] {
  return docs.map((cloud) => ({
    key: `cloud:${cloud.id}`,
    local: null,
    cloud,
    audit: null,
    status: getCloudParseStatus(cloud),
  }));
}

export function searchCloudDocs(docs: ReadonlyArray<TianwenKbDocument>, query: string): TianwenKbDocument[] {
  const q = normalizeDocName(query);
  if (!q) return [...docs];
  return docs.filter((doc) => (
    normalizeDocName(getCloudDocName(doc)).includes(q)
    || normalizeDocName(doc.title || '').includes(q)
    || normalizeDocName(doc.description || '').includes(q)
  ));
}

/** Whether any Tianwen document is still parsing (the list keeps polling while true). */
export const hasParsingCloudDocs = (docs: ReadonlyArray<TianwenKbDocument>): boolean => (
  docs.some((doc) => getCloudParseStatus(doc) === KnowledgeDocStatus.Parsing)
);

/** 「解析」 is offered for local documents not yet in Tianwen and not already being checked. */
export const canDeepProcess = (row: KnowledgeDocRow): boolean => (
  row.local !== null
  && (
    row.status === KnowledgeDocStatus.Stale
    || (
      row.cloud === null
      && (row.status === KnowledgeDocStatus.Local || row.status === KnowledgeDocStatus.AuditFailed)
    )
  )
);

/**
 * 「删除解析」 offered whenever the document has a cloud copy（已解析条目的自救口）：
 * 只删天问端文档与解析结果；本地记录与冲突检查记录保留，回落「未解析」可再解析。
 * 未同步条目同样提供——覆盖重传（解析）是首选，删除解析是“真出问题”时的自救出口。
 */
export const canDeleteParse = (row: KnowledgeDocRow): boolean => row.cloud !== null;

export function getParseState(status: KnowledgeDocStatus): KnowledgeDocParseState {
  switch (status) {
    case KnowledgeDocStatus.Local:
    case KnowledgeDocStatus.Stale:
      return KnowledgeDocParseState.Unparsed;
    case KnowledgeDocStatus.Completed:
      return KnowledgeDocParseState.Parsed;
    case KnowledgeDocStatus.AuditFailed:
    case KnowledgeDocStatus.ParseFailed:
      return KnowledgeDocParseState.Failed;
    default:
      return KnowledgeDocParseState.Parsing;
  }
}

/**
 * 已解析: every document that exists in Tianwen（云端有份即已解析——含未同步条目，
 * 用户需要能在已解析里找到「删除解析」兜底；本地纯文档永远进不来）。
 * 未解析: never parsed locally, or the last try failed. Documents still being parsed only show under 全部文档.
 */
export function matchesDocFilter(row: KnowledgeDocRow, filter: KnowledgeDocFilter): boolean {
  if (filter === KnowledgeDocFilter.Parsed) return row.cloud !== null;
  const state = getParseState(row.status);
  switch (filter) {
    case KnowledgeDocFilter.Unparsed:
      return state === KnowledgeDocParseState.Unparsed || state === KnowledgeDocParseState.Failed;
    case KnowledgeDocFilter.Conflicts:
      return false;
    default:
      return true;
  }
}

/** When the document entered the knowledge base: added locally, else created in Tianwen. */
export function getRowTime(row: KnowledgeDocRow): number {
  if (row.local) return row.local.addedAt;
  const value = row.cloud?.created_at || row.cloud?.updated_at;
  const ms = value ? new Date(value).getTime() : Number.NaN;
  return Number.isFinite(ms) ? ms : 0;
}

/** Newest first by the time the document entered the knowledge base. */
export const sortRowsByAddedDesc = (rows: ReadonlyArray<KnowledgeDocRow>): KnowledgeDocRow[] => (
  [...rows].sort((a, b) => getRowTime(b) - getRowTime(a) || getRowName(a).localeCompare(getRowName(b)))
);

/** Count the same inbox shown in 冲突检查, including in-progress and failed checks. */
export function countAuditJobsToHandle(jobs: ReadonlyArray<KnowledgeAuditJobView>): number {
  return jobs.filter(isKnowledgeAuditInboxJob).length;
}

export const getRowSize = (row: KnowledgeDocRow): number | null => {
  if (row.local) return row.local.sizeBytes;
  return typeof row.cloud?.file_size === 'number' ? row.cloud.file_size : null;
};

export const getRowName = (row: KnowledgeDocRow): string => (
  row.local ? row.local.name : row.cloud ? getCloudDocName(row.cloud) : ''
);
