import fs from 'fs';
import JSZip from 'jszip';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import {
  ConfirmationDecision, DOCX_EVIDENCE_VERSION, ExtractionStatus, RequirementCategory, RequirementOperator,
  RequirementOrigin, RequirementsTaskStatus, RequirementStrength, SourceDocumentRole, SubmitMode, VerificationStatus,
} from '../../../shared/office/requirements/constants';
import type { PendingRelationConfirmation, ProposedRequirement } from '../../../shared/office/requirements/types';
import { resolveConfirmation } from './confirmations';
import { getTaskReport, startTask, submitRequirements } from './taskEntry';
import { verifyTask } from './verify';
import { loadTask, saveTaskFiles } from './workspace';

let cwd: string;
beforeEach(() => { cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'office-integrity-')); });
afterEach(() => { fs.rmSync(cwd, { recursive: true, force: true }); });

const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const namespace = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
async function doc(body: string, name = 'source', note?: string) {
  const zip = new JSZip();
  zip.file('word/document.xml', `<w:document ${namespace}><w:body>${body}</w:body></w:document>`);
  if (note) zip.file('word/footnotes.xml', `<w:footnotes ${namespace}><w:footnote w:id="1">${paragraph(note)}</w:footnote></w:footnotes>`);
  const file = path.join(cwd, name + '.docx');
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
  return file;
}

async function open(body: string, note?: string) {
  const file = await doc(body, 'source', note);
  const { task } = await startTask({ cwd, sources: [{ path: file, role: SourceDocumentRole.PrimaryRequirements }] });
  const id = task.taskId;
  const read = () => loadTask(cwd, id)!;
  return { id, read, submit: (...items: ProposedRequirement[]) => submitRequirements(cwd, id, items) };
}

function item(quote: string, value: string | number, subject = 'bond.amount', index = 0): ProposedRequirement {
  return {
    id: 'r' + index, category: RequirementCategory.Content, origin: RequirementOrigin.ExplicitText,
    strength: RequirementStrength.Mandatory, subject, operator: RequirementOperator.Equals, value,
    source: { documentId: 'src-1', blockId: 'b-' + index, quote },
  };
}

describe('current evidence and migration', () => {
  test('deleted rows, nested cells and removed note references are unavailable, row indices survive', async () => {
    const cell = (body: string) => '<w:tc>' + body + '</w:tc>';
    const removed = '<w:tr><w:trPr><w:del w:id="1"/></w:trPr>'
      + cell(paragraph('必须交原件') + '<w:tbl><w:tr>' + cell(paragraph('旧数据')) + '</w:tr></w:tbl>') + '</w:tr>';
    const note = '<w:p><w:del w:id="2"><w:r><w:footnoteReference w:id="1"/></w:r></w:del></w:p>';
    const live = '<w:tr>' + cell(paragraph('必须盖章')) + '</w:tr>';
    const { read, submit } = await open('<w:tbl>' + removed + live + '</w:tbl>' + note, '必须交附件');
    expect(read().blocks.map(b => b.blockId)).toEqual(['t-1', 't-1-r1-c0']);
    expect(read().blocks.every(b => b.text === '必须盖章')).toBe(true);
    const current = item('必须盖章', '盖章', 'seal');
    current.source.blockId = 't-1-r1-c0';
    expect(submit(current).report.requirementStats.mandatoryConfirmed).toBe(1);
  });

  test.each([false, true])('old evidence is rebuilt or frozen when source changes (%s)', async changed => {
    const old = '必须交原件';
    const body = '<w:p><w:del w:id="1"><w:r><w:delText>' + old
      + '</w:delText></w:r></w:del><w:r><w:t>可以交复印件</w:t></w:r></w:p>';
    const { read, submit } = await open(body);
    const snapshot = read();
    snapshot.task.docxEvidenceVersion = DOCX_EVIDENCE_VERSION - 1;
    snapshot.blocks[0].text = old;
    saveTaskFiles(snapshot);
    if (changed) await doc(paragraph(old));
    const restored = read();
    expect(restored.blocks.map(b => b.text)).toEqual(changed ? [] : ['可以交复印件']);
    expect(submit(item(old, '原件')).rejected).toHaveLength(1);
    expect(submit().report.task.status).toBe(RequirementsTaskStatus.Partial);
  });
});

describe('requirement operators', () => {
  test.each([
    ['body.font_size', null, '必须提交申请表。'],
    ['page.margins.left', undefined, '必须提交申请表。'],
    ['bond.amount', null, '保证金必须缴纳。'],
    ['bond.amount', '保证金', '保证金必须缴纳。'],
    ['attachment.exists', undefined, '必须交附件。'],
    ['body.font_size', '小四', '正文必须使用小四号字体。'],
  ] as const)('exists cannot confirm %s with %s', async (subject, value, quote) => {
    const { submit, read } = await open(paragraph(quote));
    const input = { ...item(quote, '', subject), operator: RequirementOperator.Exists, value };
    // Exercise the JSON boundary, including explicit null and omitted value.
    const { report } = submit(JSON.parse(JSON.stringify(input)));
    expect(report.requirementStats.mandatoryConfirmed).toBe(0);
    expect(read().requirements[0]?.extractionStatus).toBe(ExtractionStatus.NeedsReview);
  });

  test('exists with a named section requires evidence of that title', async () => {
    const quote = '必须包含服务方案。';
    const { submit, id } = await open(paragraph(quote));
    const section = { ...item(quote, '服务方案', 'section.exists'), operator: RequirementOperator.Exists };
    expect(submit({ ...section, value: '项目概况' }).report.requirementStats.mandatoryConfirmed).toBe(0);
    expect(submit(section).report.requirementStats.mandatoryConfirmed).toBe(1);
    const heading = '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>服务方案</w:t></w:r></w:p>';
    const check = async (body: string) => (await verifyTask(cwd, id, await doc(body, 'output'))).results[0].status;
    expect(await check(paragraph('服务方案'))).toBe(VerificationStatus.Failed);
    expect(await check(heading)).toBe(VerificationStatus.Passed);
  });

  test('contains accumulates requirements in the same scope', async () => {
    const seal = '申请书必须包含公章。';
    const sign = '申请书必须包含签字。';
    const { submit, read } = await open(paragraph(seal) + paragraph(sign));
    const { report } = submit(
      { ...item(seal, '公章', 'application'), operator: RequirementOperator.Contains },
      { ...item(sign, '签字', 'application', 1), operator: RequirementOperator.Contains },
    );
    expect(report.conflicts).toHaveLength(0);
    expect(report.requirementStats.mandatoryConfirmed).toBe(2);
    expect(read().requirements).toHaveLength(2);
  });

  test.each([
    ['公章', RequirementOperator.Equals, '公章', 0],
    ['公章', RequirementOperator.Equals, '单位公章及签字', 0],
    ['公章', RequirementOperator.Equals, '签字', 1],
    ['签字', RequirementOperator.NotEquals, '公章', 0],
    ['公章', RequirementOperator.NotEquals, '公章', 1],
  ] as const)('text contains %s vs %s %s in either order', async (needle, operator, value, count) => {
    const first = '申请书必须包含' + needle + '。';
    const second = '申请书内容' + (operator === RequirementOperator.Equals ? '必须' : '不得') + '为' + value + '。';
    const a = { ...item(first, needle, 'application'), operator: RequirementOperator.Contains };
    const b = { ...item(second, value, 'application', 1), operator };
    for (const [left, right] of [[a, b], [b, a]]) {
      const { submit, read } = await open(paragraph(first) + paragraph(second));
      expect(submit(left).rejected).toHaveLength(0);
      const { report, rejected } = submit(right);
      expect(rejected).toHaveLength(0);
      expect(report.conflicts).toHaveLength(count);
      expect(report.requirementStats.mandatoryConfirmed).toBe(count ? 0 : 2);
      expect(read().requirements.map(r => r.conflictIds?.length ?? 0)).toEqual([count, count]);
    }
  });

  test.each([
    ['project.code', '10', '0010'],
    ['quantity', '10', '110'],
  ] as const)('contains does not use substring comparison for %s', async (subject, needle, value) => {
    const first = '必须包含' + needle + '。';
    const second = '必须为' + value + '。';
    const { submit } = await open(paragraph(first) + paragraph(second));
    const result = submit(
      { ...item(first, needle, subject), operator: RequirementOperator.Contains },
      item(second, value, subject, 1),
    );
    expect(result.rejected).toHaveLength(0);
    expect(result.report.conflicts).toHaveLength(1);
  });

  test('clearing a cached conflict keeps verification results and the delivery gate', async () => {
    const first = '申请书必须包含公章。';
    const second = '申请书内容必须为单位公章。';
    const { id, read, submit } = await open(paragraph(first) + paragraph(second));
    const a = item(first, '公章', 'field.seal');
    const b = item(second, '单位公章', 'field.seal', 1);
    submit(a, b);
    const old = read();
    submit({ ...a, operator: RequirementOperator.Contains });
    const verified = await verifyTask(cwd, id, await doc(paragraph('无签章'), 'output'));
    const snapshot = read();
    snapshot.conflicts = old.conflicts;
    for (const req of snapshot.requirements) {
      req.conflictIds = [old.conflicts[0].id];
      req.extractionStatus = ExtractionStatus.Conflicted;
    }
    snapshot.task.status = RequirementsTaskStatus.Partial;
    snapshot.report = { ...old.report!, task: snapshot.task };
    saveTaskFiles(snapshot);
    const report = getTaskReport(cwd, id)!;
    expect(report.conflicts).toHaveLength(0);
    expect(report.task.status).toBe(RequirementsTaskStatus.Completed);
    expect(report.deliveryGate?.bindingHash).toBe(verified.binding.bindingHash);
    expect(report.deliveryGate?.blocked).toBe(true);
    expect(report.verificationSummary.failed).toBe(2);
  });

  test('a cached mixed conflict is cleared once without disturbing a genuine conflict', async () => {
    const quotes = ['必须包含公章。', '内容不得为签字。', '数量必须为2件。', '数量必须为3件。'];
    const { submit, read, id } = await open(quotes.map(paragraph).join(''));
    submit(item(quotes[0], '公章', 'application'), item(quotes[1], '签字', 'application', 1),
      item(quotes[2], 2, 'quantity', 2), item(quotes[3], 3, 'quantity', 3));
    const snapshot = read();
    expect(snapshot.conflicts).toHaveLength(2);
    snapshot.requirements[0].operator = RequirementOperator.Contains;
    snapshot.requirements[1].operator = RequirementOperator.NotEquals;
    saveTaskFiles(snapshot);
    const report = getTaskReport(cwd, id)!;
    expect(report.conflicts.map(c => c.requirementIds)).toEqual([['r2', 'r3']]);
    expect(report.requirementStats.mandatoryConfirmed).toBe(2);
    expect(report.task.status).toBe(RequirementsTaskStatus.Partial);
    expect(read().task.ledgerVersion).toBe(snapshot.task.ledgerVersion + 1);
    expect(read().requirements[0].conflictIds).toBeUndefined();
  });

  test.each([
    [RequirementOperator.Equals, '20', 0],
    [RequirementOperator.Equals, '10', 1],
    [RequirementOperator.NotEquals, '20', 0],
  ] as const)('not_equals 10 vs %s %s is symmetric', async (operator, value, count) => {
    const first = '数量不得为10件。';
    const second = '数量' + (operator === RequirementOperator.Equals ? '必须' : '不得') + '为' + value + '件。';
    for (const reverse of [false, true]) {
      const { submit } = await open(paragraph(first) + paragraph(second));
      const a = { ...item(first, 10, 'quantity'), operator: RequirementOperator.NotEquals };
      const b = { ...item(second, value, 'quantity', 1), operator };
      const result = reverse ? submit(b, a) : submit(a, b);
      expect(result.rejected).toHaveLength(0);
      expect(result.report.conflicts).toHaveLength(count);
      expect(result.report.requirementStats.mandatoryConfirmed).toBe(count ? 0 : 2);
    }
  });

  test.each([['10000', 1], ['20000', 0]] as const)('not_equals compares 1万元 with %s元', async (value, count) => {
    const first = '保证金不得为1万元。';
    const second = '保证金必须为' + value + '元。';
    const { submit } = await open(paragraph(first) + paragraph(second));
    const result = submit(
      { ...item(first, 1), unit: '万元', operator: RequirementOperator.NotEquals },
      { ...item(second, value, 'bond.amount', 1), unit: '元' },
    );
    expect(result.rejected).toHaveLength(0);
    expect(result.report.conflicts).toHaveLength(count);
  });

  test.each([['0010', 1], ['10', 0]] as const)('exclusion preserves project code %s', async (code, count) => {
    const first = '项目编号不得为0010。';
    const second = '项目编号必须为' + code + '。';
    const { submit } = await open(paragraph(first) + paragraph(second));
    const result = submit(
      { ...item(first, '0010', 'project.code'), operator: RequirementOperator.NotEquals },
      item(second, code, 'project.code', 1),
    );
    expect(result.rejected).toHaveLength(0);
    expect(result.report.conflicts).toHaveLength(count);
  });

  test('v6 snapshots cannot retain a confirmed empty exists', async () => {
    const quote = '必须提交申请表。';
    const second = '必须提交公章。';
    const third = '必须提交签字。';
    const { read, submit } = await open(paragraph(quote) + paragraph(second) + paragraph(third));
    submit(item(quote, '申请表', 'attachment'), item(second, '公章', 'application', 1), item(third, '签字', 'application', 2));
    const snapshot = read();
    snapshot.task.schemaVersion = 6;
    Object.assign(snapshot.requirements[0], { subject: 'body.font_size', operator: RequirementOperator.Exists, value: null });
    expect(snapshot.conflicts).toHaveLength(1);
    for (const req of snapshot.requirements.slice(1)) req.operator = RequirementOperator.Contains;
    saveTaskFiles(snapshot);
    const migrated = read();
    expect(migrated.requirements[0].extractionStatus).toBe(ExtractionStatus.NeedsReview);
    expect(migrated.conflicts).toHaveLength(0);
    expect(submit().report.requirementStats.mandatoryConfirmed).toBe(2);
  });
});

describe('typed requirements', () => {
  test.each([
    ['甲方必须付款。', '付款', '乙方必须付款'],
    ['甲方必须付款，乙方必须交货。', '交货', '甲方必须交货'],
    ['项目编号必须为001.50。', 1.5, 'project.code'],
    ['文件必须在2026年12月20日上午9时30分提交。', '2026-12-20', 'submission.deadline'],
    ['保证金不得低于2万元。', 20000, 'bond.amount'],
  ] as const)('does not confirm %s with %s as %s', async (quote, value, subject) => {
    const { submit } = await open(paragraph(quote));
    expect(submit(item(quote, value, subject)).report.requirementStats.mandatoryConfirmed).toBe(0);
  });

  test.each([
    ['项目编号必须为001.50。', '001.50', 'project.code'],
    ['文件必须在2026年12月20日上午9时30分提交。', '2026-12-20T09:30', 'submission.deadline'],
    ['甲方必须付款，乙方必须交货。', '交货', '乙方必须交货'],
  ] as const)('confirms supported %s', async (quote, value, subject) => {
    const { submit } = await open(paragraph(quote));
    expect(submit(item(quote, value, subject)).report.requirementStats.mandatoryConfirmed).toBe(1);
  });

  test.each(['quantity', 'section.quantity'])('numeric strings cannot hide an empty interval for %s', async subject => {
    const lo = '数量必须至少30件';
    const hi = '数量必须最多20件';
    const { submit } = await open(paragraph(lo) + paragraph(hi));
    const lower = { ...item(lo, '30', subject), operator: RequirementOperator.GreaterOrEqual };
    const upper = { ...item(hi, '20', subject, 1), operator: RequirementOperator.LessOrEqual };
    expect(submit(lower, upper).report.conflicts).toHaveLength(1);
    expect(submit({ ...upper, scope: 'other' }).report.conflicts).toHaveLength(0);
  });

  test('compares amounts across scales', async () => {
    const lo = '金额不得低于3万元';
    const hi = '金额不得超过20000元';
    const { submit } = await open(paragraph(lo) + paragraph(hi));
    const result = submit(
      { ...item(lo, 3), unit: '万元', operator: RequirementOperator.GreaterOrEqual },
      { ...item(hi, '20000', 'bond.amount', 1), unit: '元', operator: RequirementOperator.LessOrEqual },
    );
    expect(result.rejected).toHaveLength(0);
    expect(result.report.conflicts).toHaveLength(1);
  });

  test('infers centimeters, accepts equivalent millimeters and checks the actual layout', async () => {
    const q = '页边距必须为2厘米';
    const { submit, id } = await open(paragraph(q));
    const target = item(q, 2, 'page.margins.left');
    expect(submit(target).report.requirementStats.mandatoryConfirmed).toBe(1);
    const artifact = (twips: number) => doc(paragraph('正文') + `<w:sectPr><w:pgMar w:left="${twips}"/></w:sectPr>`, 'output');
    const wrong = await verifyTask(cwd, id, await artifact(113));
    expect(wrong.results[0].status).toBe(VerificationStatus.Failed);
    expect(wrong.report.deliveryGate?.blocked).toBe(true);
    expect(submit({ ...target, value: '20', unit: 'mm' }).report.requirementStats.mandatoryConfirmed).toBe(1);
    expect((await verifyTask(cwd, id, await artifact(1134))).results[0].status).toBe(VerificationStatus.Passed);
  });
});

test('soft update retains last value, error and candidate until an actual correction', async () => {
  const quote = '保证金必须为2万元';
  const { id, read, submit } = await open(paragraph(quote));
  const good = item(quote, 20000);
  const soft = item(quote, '随意填写');
  submit(good);
  submit(item(quote, 999));
  submit(soft);
  submit();
  const current = read();
  expect(current.task.reviewUpdates?.[0].value).toBe(soft.value);
  expect(current.task.errors).toHaveLength(1);
  expect(current.report?.needsReview.length).toBeGreaterThan(0);
  expect(current.task.status).toBe(RequirementsTaskStatus.Partial);
  expect(submitRequirements(cwd, id, [soft], [], {
    mode: SubmitMode.Replace, confirmReplace: true, expectedVersion: current.task.ledgerVersion,
  }).rejected).toHaveLength(1);
  expect(read().requirements[0].value).toBe(good.value);
  expect(submit(good).report.task.status).toBe(RequirementsTaskStatus.Completed);
  expect(read().task.reviewUpdates).toEqual([]);
});

async function amendment() {
  const items = [2, 3, 9].map((amount, index) => item('投标保证金必须为' + amount + '万元。', amount * 10000, 'bond.amount', index));
  const [old, first, last] = items;
  const updated = { ...last, id: first.id };
  const { id, read, submit } = await open(items.map(r => paragraph(r.source.quote)).join(''));
  const relation = { addendumRequirementId: first.id, supersedesRequirementId: old.id, basis: '补遗', evidence: first.source };
  const card = submitRequirements(cwd, id, [old, first], [relation]).pendingConfirmations[0];
  const click = (p: PendingRelationConfirmation, decision: ConfirmationDecision = ConfirmationDecision.Confirm) =>
    resolveConfirmation(cwd, id, p.relationKey, decision, p.candidateRevision, p.fingerprint);
  return { id, read, submit, click, card, old, first, updated, relation };
}

test('empty submit cannot authorize an amendment without evidence, resubmission repairs the card', async () => {
  const { id, read, submit, click, card, updated, relation } = await amendment();
  click(card);
  submit(updated);
  submit();
  expect(() => click(read().pending[0])).toThrow(/补证/);
  expect(read().requirements[0].supersededBy).toBeUndefined();
  const next = submitRequirements(cwd, id, [], [{ ...relation, evidence: updated.source }]).pendingConfirmations[0];
  expect(next.relation.evidence).toEqual(updated.source);
  click(next);
  expect(read().requirements.find(r => !r.supersededBy)?.value).toBe(90000);
});

test('recreated candidates reject old clicks, rejection binds to the actual evidence', async () => {
  const { id, read, click, card, old, first, updated, relation } = await amendment();
  submitRequirements(cwd, id, [old], [], {
    mode: SubmitMode.Replace, confirmReplace: true, expectedVersion: read().task.ledgerVersion,
  });
  const recreated = submitRequirements(cwd, id, [first], [relation]).pendingConfirmations[0];
  expect(() => click(card)).toThrow(/版本/);
  click(recreated, ConfirmationDecision.Reject);
  expect(read().pending).toHaveLength(0);
  const next = submitRequirements(cwd, id, [updated], [{ ...relation, evidence: updated.source }]).pendingConfirmations[0];
  expect(next.relation.evidence?.quote).toBe(updated.source.quote);
  expect(read().requirements.every(r => r.extractionStatus === ExtractionStatus.Conflicted)).toBe(true);
});
