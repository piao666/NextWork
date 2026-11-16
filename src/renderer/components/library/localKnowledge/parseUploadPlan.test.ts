import { describe, expect, test } from 'vitest';

import type { LocalKbDocument } from '../../../../shared/docClassify/constants';
import {
  type KnowledgeAuditJobView,
  KnowledgeAuditSourceType,
  KnowledgeAuditStatus,
} from '../../../../shared/knowledgeAudit/constants';
import { planParseUploads } from './parseUploadPlan';

const doc = (name: string): LocalKbDocument => ({ id: name, name, filePath: `/kb/${name}` }) as unknown as LocalKbDocument;

const job = (
  jobId: string,
  fileName: string,
  status: KnowledgeAuditStatus,
  extra: Partial<KnowledgeAuditJobView> = {},
): KnowledgeAuditJobView => ({
  jobId,
  batchId: 'b1',
  fileName,
  sourceType: KnowledgeAuditSourceType.AgentGenerated,
  status,
  hasUnresolvedBlocking: false,
  selected: false,
  uploaded: false,
  createdAt: 1,
  updatedAt: 1,
  ...extra,
});

describe('planParseUploads', () => {
  test('uses stable local ids and latest submission time, ignoring cancelled checks', () => {
    const plan = planParseUploads(
      [doc('renamed.md'), doc('same.md'), doc('legacy.md')],
      [
        job('linked', 'same.md', KnowledgeAuditStatus.ReadyForSelection, { localDocumentId: 'renamed.md' }),
        job('cancelled', 'same.md', KnowledgeAuditStatus.Cancelled, { localDocumentId: 'renamed.md', createdAt: 10 }),
        job('superseded', 'legacy.md', KnowledgeAuditStatus.Failed, { createdAt: 1, updatedAt: 20 }),
        job('latest', 'legacy.md', KnowledgeAuditStatus.ReadyForSelection, { createdAt: 2, updatedAt: 2 }),
      ],
    );
    expect(Object.fromEntries(plan.uploads)).toEqual({ b1: ['linked', 'latest'] });
    expect(plan.toAudit.map((item) => item.name)).toEqual(['same.md']);
    expect(plan.waiting).toEqual([]);
  });

  test('uploads documents whose conflict check passed, grouped by batch', () => {
    const plan = planParseUploads(
      [doc('a.docx'), doc('b.md'), doc('c.xlsx')],
      [
        job('j1', 'a.docx', KnowledgeAuditStatus.ReadyForSelection),
        job('j2', 'b.md', KnowledgeAuditStatus.ReadyForSelection, { batchId: 'b2' }),
        job('j3', 'c.xlsx', KnowledgeAuditStatus.ReadyForSelection),
      ],
    );
    expect(plan.uploadCount).toBe(3);
    expect(Object.fromEntries(plan.uploads)).toEqual({ b1: ['j1', 'j3'], b2: ['j2'] });
    expect(plan.toAudit).toEqual([]);
    expect(plan.waiting).toEqual([]);
  });

  test('sends documents with no check yet to the conflict check, leaves ones still being checked', () => {
    const plan = planParseUploads(
      [doc('old.md'), doc('busy.md'), doc('blocked.md')],
      [
        job('j1', 'busy.md', KnowledgeAuditStatus.Comparing),
        job('j2', 'blocked.md', KnowledgeAuditStatus.AwaitingReview, { hasUnresolvedBlocking: true }),
      ],
    );
    expect(plan.uploadCount).toBe(0);
    expect(plan.toAudit.map((d) => d.name)).toEqual(['old.md']);
    expect(plan.waiting.map((d) => d.name)).toEqual(['busy.md', 'blocked.md']);
  });

  test('looks only at the latest check of a file and matches names like the list does', () => {
    const plan = planParseUploads(
      [doc('Report.DOCX')],
      [
        job('old', 'report.docx', KnowledgeAuditStatus.ReadyForSelection, { updatedAt: 1 }),
        job('new', 'report.docx', KnowledgeAuditStatus.Comparing, { updatedAt: 2 }),
      ],
    );
    expect(plan.uploadCount).toBe(0);
    expect(plan.waiting.map((d) => d.name)).toEqual(['Report.DOCX']);
  });

  test('skips documents that are already uploaded', () => {
    const plan = planParseUploads(
      [doc('done.md')],
      [job('j1', 'done.md', KnowledgeAuditStatus.Uploaded, { uploaded: true })],
    );
    expect(plan).toMatchObject({ uploadCount: 0, reupload: [], toAudit: [], waiting: [] });
  });

  test('routes uploaded documents whose local copy was updated to overwrite re-upload', () => {
    const plan = planParseUploads(
      [doc('stale.md'), doc('synced.md')],
      [
        job('j1', 'stale.md', KnowledgeAuditStatus.Uploaded, { uploaded: true, stale: true }),
        job('j2', 'synced.md', KnowledgeAuditStatus.Uploaded, { uploaded: true }),
      ],
    );
    expect(plan.reupload.map((d) => d.name)).toEqual(['stale.md']);
    expect(plan.uploadCount).toBe(0);
    expect(plan.toAudit).toEqual([]);
    expect(plan.waiting).toEqual([]);
  });

  test('routes an adopted-binding stale document to overwrite re-upload even though its job never uploaded', () => {
    // 外部上传收编：绑定来自事实行（staleTianwenDocumentId），job.uploaded 仍为 false ——
    // 误走普通上传组会被放行哈希拦下；必须归覆盖重传组。
    const plan = planParseUploads(
      [doc('外传.md')],
      [job('j1', '外传.md', KnowledgeAuditStatus.ReadyForSelection, {
        localDocumentId: '外传.md', stale: true, staleTianwenDocumentId: 'cloud-9',
      })],
    );
    expect(plan.reupload.map((d) => d.name)).toEqual(['外传.md']);
    expect(plan.uploadCount).toBe(0);
    expect(plan.waiting).toEqual([]);
  });

  test('flags uploaded jobs whose cloud document vanished from the list as orphans', () => {
    // 发版邮件现场：云文档被外部删除后任务仍标 uploaded，条目显示未解析、
    // 但四个桶都不收 → 点解析静默无反应。列表可见集合指出孤儿绑定后走重置自愈。
    const plan = planParseUploads(
      [doc('发版邮件.md'), doc('健康.md')],
      [
        job('j1', '发版邮件.md', KnowledgeAuditStatus.Uploaded, {
          localDocumentId: '发版邮件.md', uploaded: true, tianwenDocumentId: 'cloud-gone',
        }),
        job('j2', '健康.md', KnowledgeAuditStatus.Uploaded, {
          localDocumentId: '健康.md', uploaded: true, tianwenDocumentId: 'cloud-alive',
        }),
      ],
      { visibleCloudDocIds: new Set(['cloud-alive']) },
    );
    expect(plan.orphans).toEqual([{ doc: doc('发版邮件.md'), tianwenDocumentId: 'cloud-gone' }]);
    expect(plan.uploadCount).toBe(0);
    expect(plan.reupload).toEqual([]);
    expect(plan.waiting).toEqual([]);
    // 云端还在的那条维持“四桶都不收”的现状，不算孤儿。
  });

  test('keeps legacy fall-through when the cloud list is unknown', () => {
    // 云端列表没加载成功时不做孤儿判定：空集会把所有 uploaded 都误判成孤儿。
    const plan = planParseUploads(
      [doc('done.md')],
      [job('j1', 'done.md', KnowledgeAuditStatus.Uploaded, {
        localDocumentId: 'done.md', uploaded: true, tianwenDocumentId: 'cloud-1',
      })],
    );
    expect(plan.orphans).toEqual([]);
    expect(plan.waiting).toEqual([]);
  });

  test('stale takes precedence over the orphan flag', () => {
    // 内容已变且云端旧版也没了：仍按覆盖重传走 —— force 重检后上传自然换新绑定。
    const plan = planParseUploads(
      [doc('双态.md')],
      [job('j1', '双态.md', KnowledgeAuditStatus.Uploaded, {
        localDocumentId: '双态.md', uploaded: true, tianwenDocumentId: 'cloud-gone', stale: true,
      })],
      { visibleCloudDocIds: new Set() },
    );
    expect(plan.reupload.map((d) => d.name)).toEqual(['双态.md']);
    expect(plan.orphans).toEqual([]);
  });
});
