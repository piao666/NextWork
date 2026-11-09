import { describe, expect, test } from 'vitest';

import { LocalKbDocStatus, type LocalKbDocument } from '../../../../shared/docClassify/constants';
import {
  KnowledgeAuditErrorCode,
  type KnowledgeAuditJobView,
  KnowledgeAuditSourceType,
  KnowledgeAuditStatus,
} from '../../../../shared/knowledgeAudit/constants';
import type { TianwenKbDocument } from '../../../../shared/tianwen/constants';
import {
  buildCloudRows,
  buildLocalRows,
  canDeepProcess,
  canDeleteParse,
  countAuditJobsToHandle,
  getLatestAuditJobs,
  getParseState,
  getRowName,
  getRowTime,
  hasParsingCloudDocs,
  KnowledgeDocFilter,
  KnowledgeDocParseState,
  KnowledgeDocStatus,
  matchesDocFilter,
  matchKnowledgeDocs,
  searchCloudDocs,
  sortRowsByAddedDesc,
  TianwenParseStatus,
} from './knowledgeDocMerge';

const local = (id: string, name: string, sizeBytes = 100): LocalKbDocument => ({
  id,
  name,
  ext: name.split('.').pop() ?? '',
  filePath: `/kb/${name}`,
  sourcePath: `/src/${name}`,
  mtimeMs: 1000,
  dateMs: 2000,
  sizeBytes,
  addedAt: 1,
  status: LocalKbDocStatus.Placed,
  eventId: null,
  type: '',
  reason: '',
  suggestion: null,
});

const cloud = (id: string, fileName: string, patch: Partial<TianwenKbDocument> = {}): TianwenKbDocument => ({
  id,
  title: fileName,
  file_name: fileName,
  file_size: 100,
  parse_status: TianwenParseStatus.Completed,
  ...patch,
});

const job = (fileName: string, patch: Partial<KnowledgeAuditJobView> = {}): KnowledgeAuditJobView => ({
  jobId: `job-${fileName}`,
  batchId: 'batch',
  fileName,
  sourceType: KnowledgeAuditSourceType.Manual,
  status: KnowledgeAuditStatus.Comparing,
  hasUnresolvedBlocking: false,
  selected: false,
  uploaded: false,
  createdAt: 1,
  updatedAt: 1,
  ...patch,
});

describe('matchKnowledgeDocs', () => {
  test('matches renamed and duplicate documents by local id before legacy filename matches', () => {
    const docs = [local('a', 'renamed.md'), local('b', 'same.md'), local('c', 'same.md')];
    const match = matchKnowledgeDocs(docs, [], [
      job('same.md', { jobId: 'linked-a', localDocumentId: 'a' }),
      job('same.md', { jobId: 'linked-b', localDocumentId: 'b' }),
      job('same.md', { jobId: 'legacy', createdAt: 9 }),
    ]);
    expect(docs.map((doc) => match.byLocalId.get(doc.id)?.audit?.jobId)).toEqual([
      'linked-a', 'linked-b', 'legacy',
    ]);
    const linkedOnly = matchKnowledgeDocs([docs[2]], [], [
      job('same.md', { localDocumentId: 'b' }),
    ]);
    expect(linkedOnly.byLocalId.get('c')?.audit).toBeNull();
  });

  test('pairs by file name and size, leaves the rest cloud-only', () => {
    const match = matchKnowledgeDocs(
      [local('a', '报价单.docx'), local('b', '合同.pdf', 300)],
      [cloud('t1', '报价单.docx'), cloud('t2', '合同.pdf', { file_size: 999 }), cloud('t3', '网页.md')],
      [],
    );
    expect(match.byLocalId.get('a')?.cloud?.id).toBe('t1');
    expect(match.byLocalId.get('b')?.cloud).toBeNull();
    expect(match.cloudOnly.map((d) => d.id)).toEqual(['t2', 't3']);
  });

  test('ignores case and Unicode form, accepts a missing size', () => {
    const match = matchKnowledgeDocs(
      [local('a', 'POC测试报告.DOCX')],
      [cloud('t1', 'poc测试报告.docx', { file_size: undefined })],
      [],
    );
    expect(match.byLocalId.get('a')?.cloud?.id).toBe('t1');
  });

  test('prefers the Tianwen id recorded by an uploaded audit job', () => {
    const match = matchKnowledgeDocs(
      [local('a', '方案.docx')],
      [cloud('old', '方案.docx'), cloud('new', '方案.docx', { file_size: 5 })],
      [job('方案.docx', { uploaded: true, status: KnowledgeAuditStatus.Uploaded, tianwenDocumentId: 'new' })],
    );
    expect(match.byLocalId.get('a')?.cloud?.id).toBe('new');
    expect(match.cloudOnly.map((d) => d.id)).toEqual(['old']);
  });

  test('pairs a stale document with its adopted cloud copy even when the size drifts', () => {
    // 外部途径上传收编：job 行没有上传记录，事实行结转的云端旧句柄负责配对 ——
    // 本地内容改过（大小已变）也必须合成一条，而不是已解析/未解析两树重复出现。
    const match = matchKnowledgeDocs(
      [local('a', '报价2.md', 101)],
      [cloud('cloud-9', '报价2.md', { file_size: 96 })],
      [job('报价2.md', {
        localDocumentId: 'a',
        status: KnowledgeAuditStatus.ReadyForSelection,
        stale: true,
        staleTianwenDocumentId: 'cloud-9',
      })],
    );
    expect(match.byLocalId.get('a')?.cloud?.id).toBe('cloud-9');
    expect(match.cloudOnly).toEqual([]);
    const row = buildLocalRows([local('a', '报价2.md', 101)], match)[0];
    expect(row.status).toBe(KnowledgeDocStatus.Stale);
  });

  test('a stale document with an adopted binding is pairable, parseable, and delete-parseable', () => {
    const rows = buildLocalRows(
      [local('a', '外传.md', 101)],
      matchKnowledgeDocs(
        [local('a', '外传.md', 101)],
        [cloud('cloud-9', '外传.md', { file_size: 96 })],
        [job('外传.md', {
          localDocumentId: 'a',
          status: KnowledgeAuditStatus.ReadyForSelection,
          stale: true,
          staleTianwenDocumentId: 'cloud-9',
        })],
      ),
    );
    expect(rows[0].status).toBe(KnowledgeDocStatus.Stale);
    expect(canDeepProcess(rows[0])).toBe(true);
    // 兜底逃生舱：云端那份（旧版）照样可以一键删除重来。
    expect(canDeleteParse(rows[0])).toBe(true);
  });

  test('delete-parse is offered for every cloud-backed document（兜底逃生舱）', () => {
    const docs = [
      local('paired', '已解析.md'),
      local('stale', '未同步.md'),
      local('local', '未解析.md'),
    ];
    const clouds = [
      cloud('c1', '已解析.md'),
      cloud('c2', '未同步.md', { file_size: 1 }),
      cloud('c4', '云端独有.md'),
    ];
    const jobs = [
      job('已解析.md', { localDocumentId: 'paired', uploaded: true, status: KnowledgeAuditStatus.Uploaded, tianwenDocumentId: 'c1' }),
      job('未同步.md', { localDocumentId: 'stale', uploaded: true, status: KnowledgeAuditStatus.Uploaded, stale: true, staleTianwenDocumentId: 'c2' }),
      job('未解析.md', { localDocumentId: 'local', status: KnowledgeAuditStatus.ReadyForSelection }),
    ];
    const match = matchKnowledgeDocs(docs, clouds, jobs);
    const rows = buildLocalRows(docs, match).concat(buildCloudRows([clouds[2]]));
    const rowByName = new Map(rows.map((row) => [getRowName(row), row]));
    expect(canDeleteParse(rowByName.get('已解析.md')!)).toBe(true);
    expect(canDeleteParse(rowByName.get('云端独有.md')!)).toBe(true);
    expect(canDeleteParse(rowByName.get('未同步.md')!)).toBe(true); // 兜底：真出问题全删重来。
    expect(canDeleteParse(rowByName.get('未解析.md')!)).toBe(false);
  });

  test('one Tianwen document pairs with one local document', () => {
    const match = matchKnowledgeDocs(
      [local('a', '纪要.txt'), local('b', '纪要.txt')],
      [cloud('t1', '纪要.txt')],
      [],
    );
    expect(match.byLocalId.get('a')?.cloud?.id).toBe('t1');
    expect(match.byLocalId.get('b')?.cloud).toBeNull();
  });
});

describe('status', () => {
  test('an admitted document is unparsed and offers Parse without returning to conflict checks', () => {
    const docs = [local('a', 'renamed.md')];
    const rows = buildLocalRows(docs, matchKnowledgeDocs(docs, [], [
      job('original.md', { localDocumentId: 'a', status: KnowledgeAuditStatus.ReadyForSelection }),
    ]));
    expect(rows[0].status).toBe(KnowledgeDocStatus.Local);
    expect(getParseState(rows[0].status)).toBe(KnowledgeDocParseState.Unparsed);
    expect(canDeepProcess(rows[0])).toBe(true);
  });

  test('cloud parse status wins over the audit job', () => {
    const match = matchKnowledgeDocs(
      [local('a', 'a.docx'), local('b', 'b.docx'), local('c', 'c.docx')],
      [
        cloud('t1', 'a.docx', { parse_status: TianwenParseStatus.Processing }),
        cloud('t2', 'b.docx', { parse_status: TianwenParseStatus.Failed }),
        cloud('t3', 'c.docx'),
      ],
      [job('a.docx', { status: KnowledgeAuditStatus.AwaitingReview })],
    );
    const rows = buildLocalRows([local('a', 'a.docx'), local('b', 'b.docx'), local('c', 'c.docx')], match);
    expect(rows.map((r) => r.status)).toEqual([
      KnowledgeDocStatus.Parsing,
      KnowledgeDocStatus.ParseFailed,
      KnowledgeDocStatus.Completed,
    ]);
  });

  test('audit progress shows while the document is not in Tianwen', () => {
    const docs = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => local(id, `${id}.docx`));
    const jobs = [
      job('a.docx', { status: KnowledgeAuditStatus.Extracting }),
      job('b.docx', { status: KnowledgeAuditStatus.AwaitingReview }),
      job('c.docx', { status: KnowledgeAuditStatus.ReadyForSelection }),
      job('d.docx', { status: KnowledgeAuditStatus.Uploading }),
      job('e.docx', { status: KnowledgeAuditStatus.Failed }),
    ];
    const rows = buildLocalRows(docs, matchKnowledgeDocs(docs, [], jobs));
    expect(rows.map((r) => r.status)).toEqual([
      KnowledgeDocStatus.Auditing,
      KnowledgeDocStatus.Review,
      KnowledgeDocStatus.Ready,
      KnowledgeDocStatus.Uploading,
      KnowledgeDocStatus.AuditFailed,
      KnowledgeDocStatus.Local,
    ]);
    expect(rows.map(canDeepProcess)).toEqual([false, false, false, false, true, true]);
  });

  test('latest job per file wins and cancelled jobs are skipped', () => {
    const latest = getLatestAuditJobs([
      job('a.docx', { jobId: 'old', updatedAt: 1, status: KnowledgeAuditStatus.Failed }),
      job('a.docx', { jobId: 'new', updatedAt: 5 }),
      job('a.docx', { jobId: 'cancelled', updatedAt: 9, status: KnowledgeAuditStatus.Cancelled }),
    ]);
    expect(latest.get('a.docx')?.jobId).toBe('new');
  });

  test('an uploaded document whose copy drifted is Stale: stays in unparsed for Parse, also visible in 已解析 for the escape hatch', () => {
    const docs = [local('a', 'a.docx')];
    const rows = buildLocalRows(docs, matchKnowledgeDocs(docs, [cloud('t1', 'a.docx')], [
      job('a.docx', { localDocumentId: 'a', status: KnowledgeAuditStatus.Uploaded, uploaded: true, stale: true }),
    ]));
    expect(rows[0].status).toBe(KnowledgeDocStatus.Stale);
    expect(getParseState(rows[0].status)).toBe(KnowledgeDocParseState.Unparsed);
    expect(canDeepProcess(rows[0])).toBe(true);
    expect(matchesDocFilter(rows[0], KnowledgeDocFilter.Unparsed)).toBe(true);
    // 云端有份的文档同时出现在「已解析」：那里有「删除解析」兜底。
    expect(matchesDocFilter(rows[0], KnowledgeDocFilter.Parsed)).toBe(true);
    expect(canDeleteParse(rows[0])).toBe(true);
    // 云端同步时保持已解析，不给解析入口。
    const synced = buildLocalRows(docs, matchKnowledgeDocs(docs, [cloud('t2', 'a.docx')], [
      job('a.docx', { localDocumentId: 'a', status: KnowledgeAuditStatus.Uploaded, uploaded: true }),
    ]));
    expect(synced[0].status).toBe(KnowledgeDocStatus.Completed);
    expect(canDeepProcess(synced[0])).toBe(false);
  });

  test('a resubmitted file shows its new job even before the new job starts', () => {
    const latest = getLatestAuditJobs([
      job('a.docx', { jobId: 'superseded', createdAt: 1, updatedAt: 7, status: KnowledgeAuditStatus.Failed, errorCode: 'hash_changed' }),
      job('a.docx', { jobId: 'queued', createdAt: 7, updatedAt: 7, status: KnowledgeAuditStatus.Pending }),
    ]);
    expect(latest.get('a.docx')?.jobId).toBe('queued');
  });
});

describe('cloud rows', () => {
  test('cloud-only rows cannot be parsed and carry the time they entered Tianwen', () => {
    const [row] = buildCloudRows([cloud('t1', '网页.md', {
      created_at: '2026-11-01T09:00:00+08:00',
      updated_at: '2026-11-05T10:00:00+08:00',
    })]);
    expect(row.local).toBeNull();
    expect(canDeepProcess(row)).toBe(false);
    expect(getRowTime(row)).toBe(new Date('2026-11-01T09:00:00+08:00').getTime());
    const [noCreated] = buildCloudRows([cloud('t2', 'b.md', { updated_at: '2026-11-05T10:00:00+08:00' })]);
    expect(getRowTime(noCreated)).toBe(new Date('2026-11-05T10:00:00+08:00').getTime());
  });

  test('search matches name, title and summary', () => {
    const docs = [cloud('t1', '报价单.docx', { description: '二季度价格' }), cloud('t2', '合同.pdf')];
    expect(searchCloudDocs(docs, '价格').map((d) => d.id)).toEqual(['t1']);
    expect(searchCloudDocs(docs, '合同').map((d) => d.id)).toEqual(['t2']);
    expect(searchCloudDocs(docs, ' ').length).toBe(2);
  });

  test('parsing detection', () => {
    expect(hasParsingCloudDocs([cloud('t1', 'a', { parse_status: TianwenParseStatus.Pending })])).toBe(true);
    expect(hasParsingCloudDocs([cloud('t1', 'a')])).toBe(false);
  });
});

describe('what the user sees', () => {
  test('four words: unparsed, parsing, parsed, failed', () => {
    expect(getParseState(KnowledgeDocStatus.Local)).toBe(KnowledgeDocParseState.Unparsed);
    for (const status of [
      KnowledgeDocStatus.Auditing,
      KnowledgeDocStatus.Review,
      KnowledgeDocStatus.Ready,
      KnowledgeDocStatus.Uploading,
      KnowledgeDocStatus.Parsing,
    ]) {
      expect(getParseState(status)).toBe(KnowledgeDocParseState.Parsing);
    }
    expect(getParseState(KnowledgeDocStatus.Completed)).toBe(KnowledgeDocParseState.Parsed);
    expect(getParseState(KnowledgeDocStatus.AuditFailed)).toBe(KnowledgeDocParseState.Failed);
    expect(getParseState(KnowledgeDocStatus.ParseFailed)).toBe(KnowledgeDocParseState.Failed);
  });

  test('已解析 holds every cloud-backed document (cloud-only, failed and stale included); 未解析 holds unparsed and failed ones', () => {
    const docs = [
      local('a', 'a.docx'),
      local('b', 'b.docx'),
      local('c', 'c.docx'),
      local('d', 'd.docx'),
      local('e', 'e.docx'),
    ];
    const match = matchKnowledgeDocs(
      docs,
      [
        cloud('t1', 'a.docx'),
        cloud('t2', 'web.md'),
        cloud('t3', 'c.docx', { parse_status: TianwenParseStatus.Failed }),
        cloud('t4', 'e.docx', { file_size: 1 }),
      ],
      [
        job('b.docx', { status: KnowledgeAuditStatus.Extracting }),
        job('e.docx', { localDocumentId: 'e', status: KnowledgeAuditStatus.Uploaded, uploaded: true, stale: true, staleTianwenDocumentId: 't4' }),
      ],
    );
    const rows = [...buildLocalRows(docs, match), ...buildCloudRows(match.cloudOnly)];
    const names = (filter: KnowledgeDocFilter): string[] => rows
      .filter((row) => matchesDocFilter(row, filter))
      .map((row) => row.local?.name ?? row.cloud?.file_name ?? '');
    // 已解析 = 云端有份的全部（含云端独有的、云端解析失败的、不同步条目的云端副本），
    // 这样「删除解析」兜底永远能找到目标。同一份文档可以同时出现在两个树里。
    expect(names(KnowledgeDocFilter.Parsed)).toEqual(['a.docx', 'c.docx', 'e.docx', 'web.md']);
    expect(names(KnowledgeDocFilter.Unparsed)).toEqual(['c.docx', 'd.docx', 'e.docx']);
    expect(names(KnowledgeDocFilter.All)).toHaveLength(6);
    expect(names(KnowledgeDocFilter.Conflicts)).toEqual([]);
  });

  test('local rows show and sort on the time they entered the knowledge base', () => {
    const older = { ...local('a', 'a.docx'), addedAt: 100, dateMs: 9000 };
    const newer = { ...local('b', 'b.docx'), addedAt: 500, dateMs: 10 };
    const rows = buildLocalRows([older, newer], matchKnowledgeDocs([older, newer], [], []));
    expect(getRowTime(rows[0])).toBe(100);
    expect(sortRowsByAddedDesc(rows).map((row) => row.local?.id)).toEqual(['b', 'a']);
  });

  test('冲突检查 counts the entire inbox, excluding admitted, uploaded and cancelled jobs', () => {
    expect(countAuditJobsToHandle([
      job('a', { status: KnowledgeAuditStatus.AwaitingReview }),
      job('b', { status: KnowledgeAuditStatus.ReadyForSelection }),
      job('c', { status: KnowledgeAuditStatus.PartiallyUploaded }),
      job('d', { status: KnowledgeAuditStatus.Extracting }),
      job('e', { status: KnowledgeAuditStatus.Uploaded, uploaded: true }),
      job('f', { status: KnowledgeAuditStatus.ReadyForSelection, uploaded: true }),
      job('g', { status: KnowledgeAuditStatus.ReadyForSelection, localDocumentId: 'local-g' }),
      job('h', { status: KnowledgeAuditStatus.Cancelled }),
      job('i', { status: KnowledgeAuditStatus.Failed, localDocumentId: 'local-i' }),
      job('j', { status: KnowledgeAuditStatus.Uploading, localDocumentId: 'local-j' }),
      job('k', { status: KnowledgeAuditStatus.Failed }),
      job('unsupported', { status: KnowledgeAuditStatus.Failed, errorCode: KnowledgeAuditErrorCode.UnsupportedFormat }),
    ])).toBe(5);
  });
});
