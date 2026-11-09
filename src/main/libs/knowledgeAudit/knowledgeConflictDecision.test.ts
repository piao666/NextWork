import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  KnowledgeAuditErrorCode,
  KnowledgeAuditSourceType,
  KnowledgeAuditStatus,
  KnowledgeConflictKeepChoice,
  KnowledgeDecisionAction,
  KnowledgeExtractionMode,
  KnowledgeJudgeRecommendation,
  KnowledgeRelationType,
} from '../../../shared/knowledgeAudit/constants';
import { KnowledgeConflictDecision } from './knowledgeConflictDecision';
import {
  initializeKnowledgeAuditTables,
  type KnowledgeAuditJobRow,
  KnowledgeAuditStore,
  type SaveRelationInput,
} from './localKnowledgeStore';

const ownerScope = 'owner';

describe('KnowledgeConflictDecision', () => {
  let db: Database.Database;
  let store: KnowledgeAuditStore;
  let decision: KnowledgeConflictDecision;
  let admitReady: ReturnType<typeof vi.fn>;
  let notifyChanged: ReturnType<typeof vi.fn>;
  let removeAdmitted: ReturnType<typeof vi.fn>;
  let calls: string[];
  let directory: string;

  beforeEach(() => {
    db = new Database(':memory:');
    initializeKnowledgeAuditTables(db);
    store = new KnowledgeAuditStore(db);
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'knowledge-conflict-'));
    admitReady = vi.fn(() => expect(db.inTransaction).toBe(false));
    notifyChanged = vi.fn(() => expect(db.inTransaction).toBe(false));
    calls = [];
    removeAdmitted = vi.fn((localDocumentId: string) => {
      calls.push(`remove:${localDocumentId}`);
    });
    decision = new KnowledgeConflictDecision({
      store,
      getOwnerScope: () => ownerScope,
      admitReady,
      notifyChanged,
      removeAdmitted,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  function job(name: string, overrides: { ownerScope?: string; batchId?: string; status?: KnowledgeAuditStatus } = {}): KnowledgeAuditJobRow {
    const created = store.createJob({
      ownerScope: overrides.ownerScope ?? ownerScope,
      batchId: overrides.batchId ?? 'batch',
      filePath: path.join(directory, name),
      fileName: name,
      fileHash: name,
      sourceType: KnowledgeAuditSourceType.Manual,
    });
    fs.writeFileSync(created.filePath, name);
    store.updateJob(created.jobId, { status: overrides.status ?? KnowledgeAuditStatus.AwaitingReview });
    history(created.jobId, created.ownerScope, created.filePath);
    return store.getJob(created.jobId)!;
  }

  function history(fileId: string, scope = ownerScope, filePath = path.join(directory, fileId)): void {
    store.saveLocalDocument({
      fileId, ownerScope: scope, filePath, fileName: path.basename(filePath), fileHash: fileId,
      knowledge: {
        fileId, summary: '', keywords: [], entities: [], claims: [],
        extractionMode: KnowledgeExtractionMode.Rules, extractionConfidence: 1, extractedAt: 1,
      },
    });
  }

  function relation(leftFileId: string, rightFileId: string, overrides: Partial<SaveRelationInput> = {}): string {
    const relationId = `${leftFileId}:${rightFileId}`;
    store.saveRelation({
      relationId, ownerScope, batchId: 'batch', jobId: leftFileId,
      leftFileId, rightFileId, rightIsHistory: false,
      relationType: KnowledgeRelationType.Contradicts, confidence: 0.9,
      subject: 'subject', predicate: 'predicate', recommendation: KnowledgeJudgeRecommendation.RequestConfirmation,
      leftEvidence: [], rightEvidence: [], ...overrides,
    });
    return overrides.relationId ?? relationId;
  }

  test.each([
    { choice: KnowledgeConflictKeepChoice.A, left: true, right: false },
    { choice: KnowledgeConflictKeepChoice.B, left: false, right: true },
    { choice: KnowledgeConflictKeepChoice.Both, left: true, right: true },
    { choice: KnowledgeConflictKeepChoice.None, left: false, right: false },
  ])('$choice keeps only the requested pending sides before admission', ({ choice, left, right }) => {
    const a = job('a.md');
    const b = job('b.md');
    const id = relation(a.jobId, b.jobId);
    const resolve = vi.spyOn(store, 'resolveRelation');
    admitReady.mockImplementation(() => {
      expect(db.inTransaction).toBe(false);
      expect(Boolean(store.getJob(a.jobId))).toBe(left);
      expect(Boolean(store.getJob(b.jobId))).toBe(right);
      for (const survivor of store.listJobs({ ownerScope })) {
        expect(survivor).toMatchObject({ status: KnowledgeAuditStatus.ReadyForSelection, localConfirmationRequired: false, uploaded: false });
      }
    });

    expect(decision.resolve(id, choice, 'confirmed')).toEqual({ success: true });

    expect(resolve).toHaveBeenCalledWith(id, expect.any(String), 'confirmed', choice);
    expect(admitReady).toHaveBeenCalledOnce();
    expect(notifyChanged).toHaveBeenCalledExactlyOnceWith({});
    expect(store.hasHistoryDocument(a.jobId, ownerScope)).toBe(left);
    expect(store.hasHistoryDocument(b.jobId, ownerScope)).toBe(right);
    // None (and one-sided exclusions) remove tasks and facts, not either physical source.
    expect(fs.readFileSync(a.filePath, 'utf8')).toBe('a.md');
    expect(fs.readFileSync(b.filePath, 'utf8')).toBe('b.md');
    if (left && right) {
      expect(store.getRelation(id)?.keepChoice).toBe(choice);
      expect(store.getRelation(id)?.resolved).toBe(true);
      expect(db.prepare('SELECT COUNT(*) AS count FROM knowledge_audit_actions').get()).toEqual({ count: 2 });
    } else {
      expect(store.getRelation(id)).toBeUndefined();
    }
  });

  test.each([KnowledgeConflictKeepChoice.A, KnowledgeConflictKeepChoice.Both])('later exclusion dominates an earlier %s keep across A-B and A-C', (firstChoice) => {
    const a = job('a.md');
    const b = job('b.md');
    const c = job('c.md');
    const ab = relation(a.jobId, b.jobId);
    const ac = relation(a.jobId, c.jobId);
    decision.resolve(ab, firstChoice);
    expect(store.getJob(a.jobId)).toMatchObject({ status: KnowledgeAuditStatus.AwaitingReview, localConfirmationRequired: true });
    decision.resolve(ac, KnowledgeConflictKeepChoice.B);
    expect(store.getJob(a.jobId)).toBeUndefined();
    expect(store.getJob(c.jobId)).toMatchObject({ status: KnowledgeAuditStatus.ReadyForSelection, localConfirmationRequired: false });
    expect(store.listRelations({ ownerScope })).toEqual([]);
  });

  test('deletion releases other batches linked through a pending history reference but preserves unrelated conflicts', () => {
    const a = job('a.md');
    const b = job('b.md', { batchId: 'old-batch' });
    const c = job('c.md', { batchId: 'third-batch' });
    const d = job('d.md');
    const e = job('e.md');
    const ab = relation(a.jobId, b.jobId, { rightIsHistory: true });
    relation(c.jobId, b.jobId, { batchId: 'third-batch', rightIsHistory: true });
    relation(d.jobId, e.jobId);
    decision.resolve(ab, KnowledgeConflictKeepChoice.A);
    expect(store.getJob(b.jobId)).toBeUndefined();
    expect(store.getJob(c.jobId)).toMatchObject({ status: KnowledgeAuditStatus.ReadyForSelection, localConfirmationRequired: false });
    expect(store.getJob(d.jobId)).toMatchObject({ status: KnowledgeAuditStatus.AwaitingReview, localConfirmationRequired: true });
    expect(store.getJob(e.jobId)?.status).toBe(KnowledgeAuditStatus.AwaitingReview);
  });

  test.each([KnowledgeAuditStatus.Pending, KnowledgeAuditStatus.Comparing])('excludes an unadmitted %s job referenced as history from another batch', (status) => {
    const a = job('a.md');
    const b = job('b.md', { batchId: 'old-batch', status });
    const id = relation(a.jobId, b.jobId, { rightIsHistory: true });
    decision.resolve(id, KnowledgeConflictKeepChoice.A);
    expect(store.getJob(b.jobId)).toBeUndefined();
    expect(store.hasHistoryDocument(b.jobId, ownerScope)).toBe(false);
    expect(fs.readFileSync(b.filePath, 'utf8')).toBe('b.md');
  });

  test.each([
    KnowledgeAuditStatus.Uploaded,
    KnowledgeAuditStatus.Uploading,
    KnowledgeAuditStatus.PartiallyUploaded,
  ])('never deletes %s history peers', (status) => {
    const a = job('a.md');
    const b = job('b.md', { status });
    const id = relation(a.jobId, b.jobId, { rightIsHistory: true });
    decision.resolve(id, KnowledgeConflictKeepChoice.None);
    expect(store.getJob(a.jobId)).toBeUndefined();
    expect(store.getJob(b.jobId)).toEqual(b);
    expect(store.hasHistoryDocument(b.jobId, ownerScope)).toBe(true);
  });

  test('excludes an admitted local-library document through the removal callback but keeps standalone history', () => {
    const admitted = job('admitted.md');
    const copyPath = path.join(directory, 'local-copy.md');
    fs.writeFileSync(copyPath, 'local copy');
    store.markAdmitted(admitted.jobId, 'local-document', copyPath);
    history('standalone-history');
    const before = store.getJob(admitted.jobId);
    const id = relation('standalone-history', admitted.jobId, { rightIsHistory: true });
    decision.resolve(id, KnowledgeConflictKeepChoice.None);
    expect(store.getJob(admitted.jobId)).toEqual(before);
    expect(store.hasHistoryDocument(admitted.jobId, ownerScope)).toBe(true);
    expect(store.hasHistoryDocument('standalone-history', ownerScope)).toBe(true);
    expect(store.getRelation(id)?.keepChoice).toBe(KnowledgeConflictKeepChoice.None);
    // The decision layer delegates library removal; it never touches any physical file.
    expect(removeAdmitted).toHaveBeenCalledExactlyOnceWith('local-document');
    expect(fs.readFileSync(copyPath, 'utf8')).toBe('local copy');
  });

  test('excluding a refreshed facts row removes the admitted document through its copy path', () => {
    // 更新语义下事实重提取会把行换成 kref-* 身份（不是任务 id）：冲突的排除侧
    // 只是这条事实行时，仍要按契约回溯到库内副本，把已入库文档请出本地库。
    const a = job('a.md');
    const admitted = job('admitted.md');
    const copyPath = path.join(directory, 'library-copy.md');
    fs.writeFileSync(copyPath, 'local copy');
    store.markAdmitted(admitted.jobId, 'doc-refreshed', copyPath);
    const refreshedRowId = 'kref-refreshed';
    history(refreshedRowId, ownerScope, copyPath); // 刷新后的行接管副本路径。
    const id = relation(a.jobId, refreshedRowId, { rightIsHistory: true });

    decision.resolve(id, KnowledgeConflictKeepChoice.A);

    // 决策层不删已绑定任务，交给回调；localDocumentId 绑定保持原样。
    expect(store.getJob(admitted.jobId)).toBeDefined();
    expect(store.getJob(admitted.jobId)?.localDocumentId).toBe('doc-refreshed');
    expect(removeAdmitted).toHaveBeenCalledExactlyOnceWith('doc-refreshed');
    // 事实行的清理由协调器的移除回调负责（deleteJob 清不到 kref 行）。
    expect(store.hasHistoryDocument(refreshedRowId, ownerScope)).toBe(true);
    expect(fs.readFileSync(copyPath, 'utf8')).toBe('local copy');
  });

  test.each([KnowledgeConflictKeepChoice.A, KnowledgeConflictKeepChoice.B, KnowledgeConflictKeepChoice.None])(
    '%s removes every excluded admitted side before releasing survivors; both keeps them',
    (choice) => {
      const a = job('left.md');
      const b = job('right.md');
      store.markAdmitted(a.jobId, 'doc-left', path.join(directory, 'copy-left.md'));
      store.markAdmitted(b.jobId, 'doc-right', path.join(directory, 'copy-right.md'));
      const id = relation(a.jobId, b.jobId);
      admitReady.mockImplementation(() => {
        calls.push('admitReady');
      });

      decision.resolve(id, choice);

      const expectLeft = choice === KnowledgeConflictKeepChoice.B || choice === KnowledgeConflictKeepChoice.None;
      const expectRight = choice === KnowledgeConflictKeepChoice.A || choice === KnowledgeConflictKeepChoice.None;
      if (choice === KnowledgeConflictKeepChoice.Both) {
        expect(removeAdmitted).not.toHaveBeenCalled();
        return;
      }
      const expected = [
        ...(expectLeft ? ['remove:doc-left'] : []),
        ...(expectRight ? ['remove:doc-right'] : []),
        'admitReady',
      ];
      expect(calls).toEqual(expected);
    },
  );

  test('a removal callback failure does not block the rest of the decision', () => {
    const a = job('left.md');
    const b = job('right.md');
    store.markAdmitted(b.jobId, 'doc-right', path.join(directory, 'copy-right.md'));
    const id = relation(a.jobId, b.jobId);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    removeAdmitted.mockImplementation(() => {
      throw new Error('library gone');
    });

    expect(decision.resolve(id, KnowledgeConflictKeepChoice.None)).toEqual({ success: true });

    expect(store.getJob(a.jobId)).toBeUndefined();
    expect(admitReady).toHaveBeenCalledOnce();
    expect(notifyChanged).toHaveBeenCalledExactlyOnceWith({});
    expect(errorSpy.mock.calls.flat().join(' ')).toContain('excluded admitted document');
    errorSpy.mockRestore();
  });

  test('uses the current displayed direction after a mirrored upsert', () => {
    const a = job('a.md');
    const b = job('b.md');
    const id = relation(a.jobId, b.jobId);
    relation(b.jobId, a.jobId, { relationId: id, leftValue: 'B', rightValue: 'A' });
    decision.resolve(id, KnowledgeConflictKeepChoice.A);
    expect(store.getJob(a.jobId)).toBeUndefined();
    expect(store.getJob(b.jobId)?.localConfirmationRequired).toBe(false);
  });

  test('typed resolved choices are idempotent, including a conflicting repeat', () => {
    const a = job('a.md');
    const b = job('b.md');
    const id = relation(a.jobId, b.jobId);
    decision.resolve(id, KnowledgeConflictKeepChoice.Both, 'original');
    const before = store.getRelation(id);
    const actions = db.prepare('SELECT * FROM knowledge_audit_actions').all();
    decision.resolve(id, KnowledgeConflictKeepChoice.Both, 'repeat');
    decision.resolve(id, KnowledgeConflictKeepChoice.None, 'conflicting');
    expect(store.getRelation(id)).toEqual(before);
    expect(db.prepare('SELECT * FROM knowledge_audit_actions').all()).toEqual(actions);
    expect(store.listJobs({ ownerScope })).toHaveLength(2);
    expect(admitReady).toHaveBeenCalledOnce();
    expect(notifyChanged).toHaveBeenCalledOnce();
  });

  test('legacy resolved rows remain blocked until explicitly reconfirmed, regardless of selection', () => {
    const a = job('a.md');
    const b = job('b.md');
    const c = job('c.md');
    const ab = relation(a.jobId, b.jobId);
    const ac = relation(a.jobId, c.jobId);
    store.resolveRelation(ab, KnowledgeDecisionAction.Excluded);
    store.setSelection(a.jobId, true);
    store.setSelection(b.jobId, false);
    decision.resolve(ac, KnowledgeConflictKeepChoice.Both);
    expect(store.getJob(a.jobId)?.localConfirmationRequired).toBe(true);
    expect(store.getJob(b.jobId)?.localConfirmationRequired).toBe(true);
    expect(store.getRelation(ab)?.keepChoice).toBeUndefined();
    decision.resolve(ab, KnowledgeConflictKeepChoice.Both);
    expect(store.getRelation(ab)?.keepChoice).toBe(KnowledgeConflictKeepChoice.Both);
    expect(store.getJob(a.jobId)?.localConfirmationRequired).toBe(false);
    expect(store.getJob(b.jobId)?.localConfirmationRequired).toBe(false);
  });

  test.each(['relation', 'left', 'right', 'owning-job', 'history'])('rejects a foreign-owner %s without mutations or callbacks', (foreign) => {
    const a = job('a.md', { ownerScope: foreign === 'left' ? 'other' : ownerScope });
    const b = job('b.md', { ownerScope: foreign === 'right' ? 'other' : ownerScope });
    const foreignJob = job('other.md', { ownerScope: 'other' });
    history('foreign-history', 'other');
    const id = relation(a.jobId, foreign === 'history' ? 'foreign-history' : b.jobId, {
      ownerScope: foreign === 'relation' ? 'other' : ownerScope,
      jobId: foreign === 'owning-job' ? foreignJob.jobId : a.jobId,
      rightIsHistory: foreign === 'history',
    });
    expect(() => decision.resolve(id, KnowledgeConflictKeepChoice.None)).toThrow(KnowledgeAuditErrorCode.RelationNotFound);
    expect(store.getRelation(id)?.resolved).toBe(false);
    expect(store.getJob(a.jobId)).toBeDefined();
    expect(store.getJob(b.jobId)).toBeDefined();
    expect(admitReady).not.toHaveBeenCalled();
    expect(notifyChanged).not.toHaveBeenCalled();
    expect(db.prepare('SELECT COUNT(*) AS count FROM knowledge_audit_actions').get()).toEqual({ count: 0 });
  });

  test('validates runtime choices before touching storage', () => {
    const a = job('a.md');
    const b = job('b.md');
    const id = relation(a.jobId, b.jobId);
    // @ts-expect-error IPC callers are not trusted to provide a valid enum value.
    expect(() => decision.resolve(id, 'unexpected')).toThrow(KnowledgeAuditErrorCode.InvalidDecision);
    expect(store.getRelation(id)?.resolved).toBe(false);
    expect(admitReady).not.toHaveBeenCalled();
  });

  test('rolls back choice, logs, both deletions and readiness if any mutation fails', () => {
    const a = job('a.md');
    const b = job('b.md');
    const c = job('c.md');
    const id = relation(a.jobId, b.jobId);
    relation(c.jobId, a.jobId);
    const before = store.listJobs({ ownerScope });
    const relations = store.listRelations({ ownerScope });
    const original = store.deleteJob.bind(store);
    vi.spyOn(store, 'deleteJob').mockImplementation((jobId, scope) => {
      original(jobId, scope);
      if (jobId === b.jobId) throw new Error('second deletion failed');
      return true;
    });
    expect(() => decision.resolve(id, KnowledgeConflictKeepChoice.None)).toThrow('second deletion failed');
    expect(store.listJobs({ ownerScope })).toEqual(before);
    expect(store.listRelations({ ownerScope })).toEqual(relations);
    expect(store.hasHistoryDocument(a.jobId, ownerScope)).toBe(true);
    expect(store.hasHistoryDocument(b.jobId, ownerScope)).toBe(true);
    expect(db.prepare('SELECT COUNT(*) AS count FROM knowledge_audit_actions').get()).toEqual({ count: 0 });
    expect(admitReady).not.toHaveBeenCalled();
    expect(notifyChanged).not.toHaveBeenCalled();
  });

  test('only releases owner-scoped review/ready jobs and retains detection-truncated safety metadata', () => {
    const a = job('a.md');
    const b = job('b.md');
    const truncated = job('truncated.md');
    store.updateJob(truncated.jobId, { detectionTruncated: true });
    const unchanged = [
      job('foreign.md', { ownerScope: 'other' }),
      ...[KnowledgeAuditStatus.Pending, KnowledgeAuditStatus.Hashing, KnowledgeAuditStatus.Parsing,
        KnowledgeAuditStatus.Extracting, KnowledgeAuditStatus.Comparing, KnowledgeAuditStatus.Failed,
        KnowledgeAuditStatus.Cancelled].map((status) => job(`${status}.md`, { status })),
    ];
    decision.resolve(relation(a.jobId, b.jobId), KnowledgeConflictKeepChoice.Both);
    for (const original of unchanged) expect(store.getJob(original.jobId)).toEqual(original);
    expect(store.getJob(truncated.jobId)).toMatchObject({ detectionTruncated: true, localConfirmationRequired: false });
  });
});
