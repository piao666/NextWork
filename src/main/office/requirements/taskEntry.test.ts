/**
 * 任务入口端到端测试（P1 审查修复轮二）：
 * 问题 1（可信确认/空引文/自证依据）、问题 2（方向/归属/单位）、问题 3（批前拒重）、
 * 问题 4（关系持久化与派生重算）、问题 5（realpath/会话归属）。
 */
import fs from 'fs';
import JSZip from 'jszip';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, test } from 'vitest';

import {
  ConflictResolution,
  ExtractionStatus,
  RequirementCategory,
  RequirementOperator,
  RequirementOrigin,
  RequirementStrength,
  SourceDocumentRole,
} from '../../../shared/office/requirements/constants';
import type { ProposedRequirement } from '../../../shared/office/requirements/types';
import { handleRequirementsToolRequest } from './requirementsMcp';
import { configureRequirementsBoundary, getTaskReport, startTask, submitRequirements } from './taskEntry';

const tempDirs: string[] = [];
function makeTempCwd(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'req-test-'));
  tempDirs.push(dir);
  return dir;
}
afterEach(() => {
  configureRequirementsBoundary({});
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function writeSampleDocx(dir: string): Promise<string> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  zip.file('word/document.xml', [
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>',
    '<w:p w:rsidR="001"><w:r><w:t>正文须使用小四号字体。</w:t></w:r></w:p>',
    '<w:p><w:r><w:t>投标保证金应为人民币贰万元整。</w:t></w:r></w:p>',
    '<w:p><w:r><w:t>投标人须于2026年12月20日上午9时30分前递交投标文件。</w:t></w:r></w:p>',
    '<w:p><w:r><w:t>系统响应时间不得超过5秒。</w:t></w:r></w:p>',
    '<w:p><w:r><w:t>现将投标保证金修改为人民币叁万元整。</w:t></w:r></w:p>',
    '<w:p><w:r><w:t>预算含设备费10万元与培训费2万元。</w:t></w:r></w:p>',
    '</w:body></w:document>',
  ].join(''));
  const file = path.join(dir, '招标.docx');
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
  return file;
}

function proposed(overrides: Partial<ProposedRequirement> & { id: string }): ProposedRequirement {
  return {
    category: RequirementCategory.Format,
    subject: 'body.font_size',
    operator: RequirementOperator.Equals,
    value: '小四',
    strength: RequirementStrength.Mandatory,
    origin: RequirementOrigin.ExplicitText,
    source: { documentId: 'src-1', blockId: 'b-0', quote: '正文须使用小四号字体' },
    ...overrides,
  } as ProposedRequirement;
}

const bondQuote = '投标保证金应为人民币贰万元整';
const bondSource = { documentId: 'src-1', blockId: 'b-1', quote: bondQuote };
const amendmentEvidence = { documentId: 'src-1', blockId: 'b-4', quote: '现将投标保证金修改为人民币叁万元整' };

describe('closed loop and content confirmation', () => {
  test('start -> submit -> report with verified content confirmed', async () => {
    const cwd = makeTempCwd();
    const docx = await writeSampleDocx(cwd);
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    const { report, rejected } = submitRequirements(cwd, started.task.taskId, [proposed({ id: 'REQ-001' })]);
    expect(rejected).toHaveLength(0);
    expect(report.requirementStats.byStatus[ExtractionStatus.Confirmed]).toBe(1);
    expect(report.verificationSummary.notChecked).toBe(1);
    // 版本目录布局：报告在 current 指针指向的版本目录内
    const pointer = JSON.parse(fs.readFileSync(path.join(started.task.workspacePath, 'current.json'), 'utf8'));
    expect(fs.existsSync(path.join(started.task.workspacePath, `v${pointer.storageVersion}`, 'report.json'))).toBe(true);
  });

  test('wrong numeric value is NOT confirmed just because quote exists', async () => {
    const cwd = makeTempCwd();
    const docx = await writeSampleDocx(cwd);
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    const { report, rejected } = submitRequirements(cwd, started.task.taskId, [
      proposed({ id: 'REQ-BAD', subject: 'bid_bond.amount', value: 200000, unit: '元', category: RequirementCategory.Content, source: bondSource }),
    ]);
    expect(rejected).toHaveLength(1);
    expect(report.requirementStats.byStatus[ExtractionStatus.Confirmed]).toBe(0);
  });

  test('correct value 贰万元 ↔ 20000 元 passes; date consistency passes', async () => {
    const cwd = makeTempCwd();
    const docx = await writeSampleDocx(cwd);
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    const { report, rejected } = submitRequirements(cwd, started.task.taskId, [
      proposed({ id: 'REQ-OK', subject: 'bid_bond.amount', value: 20000, unit: '元', category: RequirementCategory.Content, source: bondSource }),
      proposed({
        id: 'REQ-DATE', subject: 'submission.deadline', category: RequirementCategory.Procedure,
        value: '2026-12-20T09:30', source: { documentId: 'src-1', blockId: 'b-2', quote: '投标人须于2026年12月20日上午9时30分前递交投标文件' },
      }),
    ]);
    expect(rejected).toHaveLength(0);
    expect(report.requirementStats.byStatus[ExtractionStatus.Confirmed]).toBe(2);
  });
});

describe('direction / attribution / unit context (审查问题 2)', () => {
  async function setup(): Promise<{ cwd: string; taskId: string }> {
    const cwd = makeTempCwd();
    const docx = await writeSampleDocx(cwd);
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    return { cwd, taskId: started.task.taskId };
  }
  const responseSource = { documentId: 'src-1', blockId: 'b-3', quote: '系统响应时间不得超过5秒' };

  test('不得超过 + gte is direction-inconsistent', async () => {
    const { cwd, taskId } = await setup();
    const { report, rejected } = submitRequirements(cwd, taskId, [
      proposed({ id: 'REQ-DIR', subject: 'response.time', category: RequirementCategory.Content, operator: RequirementOperator.GreaterOrEqual, value: 5, unit: '秒', source: responseSource }),
    ]);
    expect(rejected).toHaveLength(1);
    expect(report.requirementStats.byStatus[ExtractionStatus.Confirmed]).toBe(0);
    expect(report.task.errors.some(e => e.message.includes('方向不符'))).toBe(true);
  });

  test('不得超过 + lte 5秒 is confirmed', async () => {
    const { cwd, taskId } = await setup();
    const { report, rejected } = submitRequirements(cwd, taskId, [
      proposed({ id: 'REQ-DIR-OK', subject: 'response.time', category: RequirementCategory.Content, operator: RequirementOperator.LessOrEqual, value: 5, unit: '秒', source: responseSource }),
    ]);
    expect(rejected).toHaveLength(0);
    expect(report.requirementStats.byStatus[ExtractionStatus.Confirmed]).toBe(1);
  });

  test('gte without direction marker stays unverifiable', async () => {
    const { cwd, taskId } = await setup();
    const { report } = submitRequirements(cwd, taskId, [
      proposed({ id: 'REQ-NODIR', subject: 'bid_bond.amount', category: RequirementCategory.Content, operator: RequirementOperator.GreaterOrEqual, value: 20000, unit: '元', source: bondSource }),
    ]);
    expect(report.requirementStats.byStatus[ExtractionStatus.Confirmed]).toBe(0);
    expect(report.requirementStats.byStatus[ExtractionStatus.NeedsReview]).toBe(1);
  });

  test('multi-number quote without unique attribution stays needs_review', async () => {
    const { cwd, taskId } = await setup();
    const { report } = submitRequirements(cwd, taskId, [
      proposed({
        id: 'REQ-MULTI', subject: 'budget.equipment', category: RequirementCategory.Content, value: 100000, unit: '元',
        source: { documentId: 'src-1', blockId: 'b-5', quote: '预算含设备费10万元与培训费2万元' },
      }),
    ]);
    // 10万元 与 2万元 两个数值；单位上下文可唯一归属 10万 → 允许确认路径存在，
    // 但无单位提交时必须待复核
    const { report: report2 } = submitRequirements(cwd, taskId, [
      proposed({
        id: 'REQ-MULTI-2', subject: 'budget.equipment', category: RequirementCategory.Content, value: 100000,
        source: { documentId: 'src-1', blockId: 'b-5', quote: '预算含设备费10万元与培训费2万元' },
      }),
    ]);
    expect(report2.requirementStats.byStatus[ExtractionStatus.Confirmed]).toBe(0);
    expect(report.requirementStats.total).toBeGreaterThanOrEqual(1);
  });

  test('wrong unit dimension is inconsistent', async () => {
    const { cwd, taskId } = await setup();
    const { rejected } = submitRequirements(cwd, taskId, [
      proposed({ id: 'REQ-UNIT', subject: 'response.time', category: RequirementCategory.Content, operator: RequirementOperator.LessOrEqual, value: 5, unit: '米', source: responseSource }),
    ]);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].errors.some(e => e.message.includes('量纲不符'))).toBe(true);
  });
});

describe('submission contract (审查问题 3/4)', () => {
  test('batched merge accumulates; single-item resubmit keeps others and relations', async () => {
    const cwd = makeTempCwd();
    const docx = await writeSampleDocx(cwd);
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    submitRequirements(cwd, started.task.taskId, [
      proposed({ id: 'REQ-OLD', subject: 'bid_bond.amount', value: 20000, unit: '元', category: RequirementCategory.Content, source: bondSource }),
      proposed({ id: 'REQ-NEW', subject: 'bid_bond.amount', value: 30000, unit: '元', category: RequirementCategory.Content, source: { documentId: 'src-1', blockId: 'b-4', quote: '现将投标保证金修改为人民币叁万元整' } }),
    ], [{ addendumRequirementId: 'REQ-NEW', supersedesRequirementId: 'REQ-OLD', basis: '补遗一', evidence: amendmentEvidence, userConfirmed: true }]);
    // 无关批次追加：关系与冲突派生状态必须保持
    const second = submitRequirements(cwd, started.task.taskId, [proposed({ id: 'REQ-FONT' })]);
    expect(second.report.requirementStats.total).toBe(2); // REQ-OLD 已被替代，不计入现行
    expect(second.report.requirementStats.superseded).toBe(1);
    expect(second.report.conflicts.some(c => c.resolution === ConflictResolution.ManuallyResolved)).toBe(true);
    // 单条重提：关系仍在（持久化重算）
    const third = submitRequirements(cwd, started.task.taskId, [proposed({ id: 'REQ-FONT', value: '四号' })]);
    expect(third.report.requirementStats.total).toBe(2);
    expect(third.report.conflicts.some(c => c.resolution === ConflictResolution.ManuallyResolved)).toBe(true);
    const old = third.report.task.documents.length >= 0 ? getTaskReport(cwd, started.task.taskId) : null;
    expect(old).not.toBeNull();
  });

  test('duplicate ids reject the WHOLE batch before any write', async () => {
    const cwd = makeTempCwd();
    const docx = await writeSampleDocx(cwd);
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    submitRequirements(cwd, started.task.taskId, [proposed({ id: 'REQ-A' })]);
    const before = getTaskReport(cwd, started.task.taskId)!;
    const { report, rejected } = submitRequirements(cwd, started.task.taskId, [
      proposed({ id: 'REQ-D' }), proposed({ id: 'REQ-D' }), proposed({ id: 'REQ-E' }),
    ]);
    expect(rejected.length).toBeGreaterThanOrEqual(1);
    expect(report.task.ledgerVersion).toBe(before.task.ledgerVersion); // 版本未动
    expect(report.requirementStats.total).toBe(before.requirementStats.total); // 台账未动（REQ-E 也未写入）
  });

  test('replace requires guards; replace drops stale relations cleanly', async () => {
    const cwd = makeTempCwd();
    const docx = await writeSampleDocx(cwd);
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    submitRequirements(cwd, started.task.taskId, [
      proposed({ id: 'REQ-OLD', subject: 'bid_bond.amount', value: 20000, unit: '元', category: RequirementCategory.Content, source: bondSource }),
      proposed({ id: 'REQ-NEW', subject: 'bid_bond.amount', value: 30000, unit: '元', category: RequirementCategory.Content, source: { documentId: 'src-1', blockId: 'b-4', quote: '现将投标保证金修改为人民币叁万元整' } }),
    ], [{ addendumRequirementId: 'REQ-NEW', supersedesRequirementId: 'REQ-OLD', basis: '补遗一', evidence: amendmentEvidence }]);
    expect(() => submitRequirements(cwd, started.task.taskId, [], [], { mode: 'replace' })).toThrow(/confirmReplace/);
    const replaced = submitRequirements(cwd, started.task.taskId, [proposed({ id: 'REQ-ONLY' })], [], { mode: 'replace', confirmReplace: true, expectedVersion: 1 });
    expect(replaced.report.requirementStats.total).toBe(1);
    expect(replaced.report.conflicts).toHaveLength(0); // 旧关系随替换清除，无残留标记
  });

  test('empty batch never clears the ledger', async () => {
    const cwd = makeTempCwd();
    const docx = await writeSampleDocx(cwd);
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    submitRequirements(cwd, started.task.taskId, [proposed({ id: 'REQ-A' })]);
    const { report } = submitRequirements(cwd, started.task.taskId, []);
    expect(report.requirementStats.total).toBe(1);
  });
});

describe('version relation evidence (审查问题 1)', () => {
  async function setupTwo(): Promise<{ cwd: string; taskId: string }> {
    const cwd = makeTempCwd();
    const docx = await writeSampleDocx(cwd);
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    submitRequirements(cwd, started.task.taskId, [
      proposed({ id: 'REQ-OLD', subject: 'bid_bond.amount', value: 20000, unit: '元', category: RequirementCategory.Content, source: bondSource }),
      proposed({ id: 'REQ-NEW', subject: 'bid_bond.amount', value: 30000, unit: '元', category: RequirementCategory.Content, source: { documentId: 'src-1', blockId: 'b-4', quote: '现将投标保证金修改为人民币叁万元整' } }),
    ]);
    return { cwd, taskId: started.task.taskId };
  }

  test('basis alone rejected; verified evidence from amendment block accepted', async () => {
    const { cwd, taskId } = await setupTwo();
    const { report } = submitRequirements(cwd, taskId, [], [
      { addendumRequirementId: 'REQ-NEW', supersedesRequirementId: 'REQ-OLD', basis: '补遗修改了金额' },
    ]);
    expect(report.conflicts.some(c => c.resolution === ConflictResolution.Open)).toBe(true);
    const { report: r2 } = submitRequirements(cwd, taskId, [], [
      { addendumRequirementId: 'REQ-NEW', supersedesRequirementId: 'REQ-OLD', basis: '补遗一', evidence: amendmentEvidence },
    ]);
    expect(r2.conflicts.some(c => c.resolution === ConflictResolution.Open)).toBe(true);
    expect(r2.task.errors.some(e => e.message.includes('待可信用户确认'))).toBe(true);
  });

  test('empty quote and self-source evidence are rejected', async () => {
    const { cwd, taskId } = await setupTwo();
    const { report } = submitRequirements(cwd, taskId, [], [
      { addendumRequirementId: 'REQ-NEW', supersedesRequirementId: 'REQ-OLD', basis: 'x', evidence: { documentId: 'src-1', blockId: 'b-4', quote: '   ' } },
    ]);
    expect(report.task.errors.some(e => e.stage === 'merge' && e.message.includes('引文为空'))).toBe(true);
    const { report: r2 } = submitRequirements(cwd, taskId, [], [
      { addendumRequirementId: 'REQ-NEW', supersedesRequirementId: 'REQ-OLD', basis: 'y', evidence: bondSource },
    ]);
    expect(r2.task.errors.some(e => e.stage === 'merge' && e.message.includes('自身的来源块'))).toBe(true);
  });

  test('unrelated retrievable paragraph is NOT valid amendment evidence (审查问题 3 三轮)', async () => {
    const { cwd, taskId } = await setupTwo();
    // 字体条款与保证金条款无 ≥5 字符共同标识——可检索但不构成覆盖依据
    const { report } = submitRequirements(cwd, taskId, [], [
      { addendumRequirementId: 'REQ-NEW', supersedesRequirementId: 'REQ-OLD', basis: '无关段落', evidence: { documentId: 'src-1', blockId: 'b-0', quote: '正文须使用小四号字体' } },
    ]);
    expect(report.task.errors.some(e => e.stage === 'merge' && e.message.includes('未确认指向被替代条款'))).toBe(true);
    expect(report.conflicts.some(c => c.resolution === ConflictResolution.Open)).toBe(true);
    expect(report.conflicts.some(c => c.resolution === ConflictResolution.SupersededWithEvidence)).toBe(false);
  });

  test('same subject but different matter cannot establish supersession', async () => {
    const { cwd, taskId } = await setupTwo();
    const files = await import('./workspace');
    const snapshot = files.loadTask(cwd, taskId)!;
    snapshot.blocks.push({ ...snapshot.blocks[1], blockId: 'unrelated', text: '投标保证金的退还时间另行通知。' });
    files.saveTaskFiles(snapshot);
    const { report } = submitRequirements(cwd, taskId, [], [{
      addendumRequirementId: 'REQ-NEW', supersedesRequirementId: 'REQ-OLD', basis: '可能相关',
      evidence: { documentId: 'src-1', blockId: 'unrelated', quote: '投标保证金的退还时间另行通知。' },
    }]);
    expect(report.conflicts.some(c => c.resolution === ConflictResolution.Open)).toBe(true);
    expect(report.conflicts.some(c => c.resolution === ConflictResolution.SupersededWithEvidence)).toBe(false);
  });

  test('MCP surface strips model-supplied userConfirmed', async () => {
    const { cwd, taskId } = await setupTwo();
    const response = await handleRequirementsToolRequest({
      tool: 'requirements_submit_requirements',
      args: {
        cwd, taskId, requirements: [],
        versionRelations: [{ addendumRequirementId: 'REQ-NEW', supersedesRequirementId: 'REQ-OLD', basis: '模型自称用户已确认', userConfirmed: true }],
      },
    });
    const payload = JSON.parse(String(response.content[0].text));
    expect(payload.report.conflicts.some(c => c.resolution === ConflictResolution.ManuallyResolved)).toBe(false);
    expect(payload.report.task.errors.some(e => e.stage === 'merge')).toBe(true);
  });

  test('trusted confirmation without evidence cannot supersede', async () => {
    const { cwd, taskId } = await setupTwo();
    const { report } = submitRequirements(cwd, taskId, [], [
      { addendumRequirementId: 'REQ-NEW', supersedesRequirementId: 'REQ-OLD', basis: '用户当面确认', userConfirmed: true },
    ]);
    expect(report.conflicts.some(c => c.resolution === ConflictResolution.ManuallyResolved)).toBe(false);
    expect(report.requirementStats.superseded).toBe(0);
  });

  test('self-supersede, cycles, missing ids rejected', async () => {
    const { cwd, taskId } = await setupTwo();
    const { report } = submitRequirements(cwd, taskId, [], [
      { addendumRequirementId: 'REQ-OLD', supersedesRequirementId: 'REQ-OLD', basis: 'x', evidence: amendmentEvidence },
      { addendumRequirementId: 'REQ-NEW', supersedesRequirementId: 'REQ-GHOST', basis: 'x', evidence: amendmentEvidence },
    ]);
    const mergeErrors = report.task.errors.filter(e => e.stage === 'merge');
    expect(mergeErrors.some(e => e.message.includes('自我覆盖'))).toBe(true);
    expect(mergeErrors.some(e => e.message.includes('不存在'))).toBe(true);
  });
});

describe('boundary checks (审查问题 5)', () => {
  test('taskId traversal and relative cwd rejected', async () => {
    const cwd = makeTempCwd();
    const docx = await writeSampleDocx(cwd);
    await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    expect(() => submitRequirements(cwd, '../evil', [])).toThrow(/非法 taskId/);
    await expect(startTask({ cwd: 'relative/path', sources: [] })).rejects.toThrow(/绝对路径/);
  });

  test('symlink outside workspace pointing into another task is rejected', async () => {
    const cwd = makeTempCwd();
    const docx = await writeSampleDocx(cwd);
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    const target = path.join(started.task.workspacePath, 'requirements.json');
    fs.writeFileSync(target, '[]');
    const link = path.join(cwd, ' innocent-link.docx'.trim());
    fs.symlinkSync(target, link);
    const result = await startTask({ cwd, sources: [{ path: link }] });
    expect(result.task.errors.some(e => e.message.includes('任务工作区内'))).toBe(true);
  });

  test('cwd allowlist provider enforces session attribution', async () => {
    const cwd = makeTempCwd();
    const other = makeTempCwd();
    const docx = await writeSampleDocx(cwd);
    configureRequirementsBoundary({ getAllowedCwds: () => [other] });
    await expect(startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] })).rejects.toThrow(/会话归属/);
    configureRequirementsBoundary({ getAllowedCwds: () => [cwd] });
    const ok = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    expect(ok.task.taskId).toMatch(/^req-[0-9a-f]{8}$/);
  });
});
test.each(['doc', 'wps', 'rtf'])('MCP start records unsupported .%s original source', async extension => {
  const cwd = makeTempCwd();
  const source = path.join(cwd, `合同.${extension}`);
  fs.writeFileSync(source, 'legacy document fixture');
  const response = await handleRequirementsToolRequest({
    tool: 'requirements_start_task',
    args: { cwd, sources: [{ path: source }] },
  });
  expect(response.isError).not.toBe(true);
  const payload = JSON.parse(String(response.content[0].text));
  expect(payload.task.documents).toHaveLength(1);
  expect(payload.task.documents[0]).toMatchObject({ path: source, readStatus: 'failed', format: extension });
  expect(payload.task.documents[0].readFailureReason).toContain('不支持');
  const report = getTaskReport(cwd, payload.task.taskId)!;
  expect(report.needsReview.some(item => item.reason.includes('不支持'))).toBe(true);
});
