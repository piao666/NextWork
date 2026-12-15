/**
 * 复核包同类变体回归（2026-12-15）：复核文档的反例修复若只覆盖样例本身，
 * 同类变体仍会回归。本文件锁定以下变体行为：
 *  - A 删除视图：嵌套表删除行、脚注被删除段+现行段同时引用、moveFrom 内脚注引用；
 *  - B 三态提交：待复核后无关提交/正确更正/replace 各自的持久化结果；
 *  - C 单位推导：等价单位、省略单位、不同单位、多个同量纲数值、混合量纲；
 *  - D 日期/编号/主体：秒级精度、前导零、同句不同主体动作；
 *  - E 区间：字符串上下界求交、不同计量单位不算兼容；
 *  - F 迁移：原件哈希变化时冻结旧结论并要求重提。
 */
import fs from 'fs';
import JSZip from 'jszip';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import {
  RequirementCategory, RequirementOperator, RequirementOrigin, RequirementStrength, SourceDocumentRole, SubmitMode,
} from '../../../shared/office/requirements/constants';
import type { ProposedRequirement } from '../../../shared/office/requirements/types';
import { startTask, submitRequirements } from './taskEntry';
import { loadTask, saveTaskFiles } from './workspace';

let cwd: string;
beforeEach(() => { cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'req-adv-')); });
afterEach(() => { fs.rmSync(cwd, { recursive: true, force: true }); });

const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const par = (t: string) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`;
async function doc(body: string, name: string, notes?: string) {
  const zip = new JSZip();
  zip.file('word/document.xml', `<w:document ${ns}><w:body>${body}</w:body></w:document>`);
  if (notes) zip.file('word/footnotes.xml', `<w:footnotes ${ns}><w:footnote w:id="1">${par(notes)}</w:footnote></w:footnotes>`);
  const file = path.join(cwd, name + '.docx');
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
  return file;
}
async function open(body: string, notes?: string) {
  const file = await doc(body, 'source', notes);
  const { task } = await startTask({ cwd, sources: [{ path: file, role: SourceDocumentRole.PrimaryRequirements }] });
  const id = task.taskId;
  return { id, read: () => loadTask(cwd, id)!, submit: (...i: ProposedRequirement[]) => submitRequirements(cwd, id, i) };
}
function item(quote: string, value: string | number, subject = 'bond.amount', index = 0, extra: Partial<ProposedRequirement> = {}): ProposedRequirement {
  return {
    id: 'r' + index, category: RequirementCategory.Content, origin: RequirementOrigin.ExplicitText,
    strength: RequirementStrength.Mandatory, subject, operator: RequirementOperator.Equals, value,
    source: { documentId: 'src-1', blockId: 'b-' + index, quote }, ...extra,
  };
}
const cell = (b: string) => '<w:tc>' + b + '</w:tc>';

describe('A 删除视图变体', () => {
  test('嵌套表里的删除行不产块', async () => {
    const nested = '<w:tbl><w:tr><w:trPr><w:del w:id="3"/></w:trPr>' + cell(par('必须交原件')) + '</w:tr></w:tbl>';
    const { read } = await open('<w:tbl><w:tr>' + cell(par('必须盖章') + nested) + '</w:tr></w:tbl>');
    expect(read().blocks.map(b => b.text)).not.toContain('必须交原件');
  });

  test('脚注同时被删除段与现行段引用时仍按期现行引用可见', async () => {
    const body = '<w:p><w:del w:id="2"><w:r><w:footnoteReference w:id="1"/></w:r></w:del></w:p>'
      + '<w:p><w:r><w:footnoteReference w:id="1"/></w:r></w:p>';
    const { read } = await open(body, '必须盖章');
    expect(read().blocks.some(b => b.blockId === 'footnotes-1')).toBe(true);
  });

  test('moveFrom 内的脚注引用不算现行引用', async () => {
    const body = '<w:p><w:moveFrom w:id="2"><w:r><w:footnoteReference w:id="1"/></w:r></w:moveFrom><w:r><w:t>正文</w:t></w:r></w:p>';
    const { read } = await open(body, '必须盖章');
    expect(read().blocks.some(b => b.blockId === 'footnotes-1')).toBe(false);
  });
});

describe('B 三态提交变体', () => {
  test('待复核后再提交无关有效项：候选仍在，状态非 completed', async () => {
    const q1 = '投标保证金必须为2万元。';
    const q2 = '投标保证金必须为1000元。';
    const { read, submit } = await open(par(q1) + par(q2));
    submit(item(q1, 20000, 'bond.amount', 0, { unit: '元' }));
    submit(item(q1, '随意填写', 'bond.amount', 0));
    submit(item(q2, 1000, 'other.amount', 1, { unit: '元' }));
    const s = read();
    expect(s.task.reviewUpdates?.some(r => r.id === 'r0')).toBe(true);
    expect(s.task.status).not.toBe('completed');
  });

  test('待复核后提交正确更正：差异关闭、任务可完成', async () => {
    const q = '投标保证金必须为2万元。';
    const { read, submit } = await open(par(q));
    submit(item(q, 20000, 'bond.amount', 0, { unit: '元' }));
    submit(item(q, '随意填写', 'bond.amount', 0));
    submit(item(q, 20000, 'bond.amount', 0, { unit: '元' }));
    const s = read();
    expect(s.task.reviewUpdates?.length ?? 0).toBe(0);
    expect(s.task.status).toBe('completed');
  });

  test('待复核 + replace：拒绝替换并保留旧集合与候选', async () => {
    const q = '投标保证金必须为2万元。';
    const { id, read, submit } = await open(par(q));
    submit(item(q, 20000, 'bond.amount', 0, { unit: '元' }));
    submit(item(q, '随意填写', 'bond.amount', 0));
    const v = read().task.ledgerVersion;
    const r = submitRequirements(cwd, id, [item(q, '随意填写', 'bond.amount', 0)], [], {
      mode: SubmitMode.Replace, confirmReplace: true, expectedVersion: v,
    });
    const s = read();
    expect(r.rejected.length).toBeGreaterThan(0);
    expect(s.requirements[0].value).toBe(20000);
    expect(s.task.reviewUpdates?.length).toBeGreaterThan(0);
  });
});

describe('C 单位推导变体', () => {
  test.each([
    ['页边距必须为2厘米', 20, 'mm', 1],
    ['页边距必须为2厘米', 2, '厘米', 1],
    ['页边距必须为2厘米', 2, undefined, 1],
    ['页边距必须为2厘米', 2, '毫米', 0],
    ['页边距必须为2厘米', 200, 'mm', 0],
  ] as const)('%s 提交 %s %s', async (q, value, unit, expectConfirmed) => {
    const { submit } = await open(par(q));
    const r = submit(item(q, value, 'page.margins.left', 0, unit ? { unit } : {}));
    expect(r.report.requirementStats.mandatoryConfirmed).toBe(expectConfirmed);
  });

  test('引文多个同量纲数值 → 不可唯一确定，不确认', async () => {
    const { submit } = await open(par('页边距上边距为2厘米，左边距为3厘米。'));
    expect(submit(item('页边距上边距为2厘米，左边距为3厘米。', 2, 'page.margins.left', 0)).report.requirementStats.mandatoryConfirmed).toBe(0);
  });

  test('引文混合量纲时提交 2 不带单位 → 不可唯一确定', async () => {
    const q = '页边距为2厘米，页脚有3个。';
    const { submit } = await open(par(q));
    expect(submit(item(q, 2, 'page.margins.left', 0)).report.requirementStats.mandatoryConfirmed).toBe(0);
  });
});

describe('D 日期/编号/主体变体', () => {
  test.each([
    ['文件须在2026年12月20日上午9时30分提交。', '2026-12-20T09:30', 1],
    ['文件须在2026年12月20日上午9时30分提交。', '2026-12-20', 0],
    ['文件须在2026年12月20日上午9时30分提交。', '2026-12-20T09:30:59', 0],
  ] as const)('%s 提交 %s', async (q, value, expectConfirmed) => {
    const { submit } = await open(par(q));
    expect(submit(item(q, value, 'submission.deadline')).report.requirementStats.mandatoryConfirmed).toBe(expectConfirmed);
  });

  test.each([
    ['项目编号必须为001.50。', '001.50', 1],
    ['项目编号必须为001.50。', '1.50', 0],
    ['项目编号必须为001.50。', '001.5', 0],
    ['项目编号必须为001.50。', 1.5, 0],
  ] as const)('%s 提交 %s', async (q, value, expectConfirmed) => {
    const { submit } = await open(par(q));
    expect(submit(item(q, value, 'project.code')).report.requirementStats.mandatoryConfirmed).toBe(expectConfirmed);
  });

  test.each([
    ['交货', '甲方必须交货', 0],
    ['交货', '乙方必须交货', 1],
    ['付款', '甲方必须付款', 1],
  ] as const)('甲方付款、乙方交货：提议 %s/%s', async (value, subject, expectConfirmed) => {
    const q = '甲方必须付款，乙方必须交货。';
    const { submit } = await open(par(q));
    expect(submit(item(q, value, subject)).report.requirementStats.mandatoryConfirmed).toBe(expectConfirmed);
  });
});

describe('E 区间变体', () => {
  test.each([
    ['30', '20', 1],
    ['10', '20', 0],
    ['20', '20', 0],
  ] as const)('字符串上下界 ≥%s 且 ≤%s', async (lo, hi, count) => {
    const lower = '数量必须至少' + lo + '件。';
    const upper = '数量必须最多' + hi + '件。';
    const { submit } = await open(par(lower) + par(upper));
    const r = submit(
      item(lower, lo, 'section.quantity', 0, { operator: RequirementOperator.GreaterOrEqual, unit: '件' }),
      item(upper, hi, 'section.quantity', 1, { operator: RequirementOperator.LessOrEqual, unit: '件' }),
    );
    expect(r.report.conflicts).toHaveLength(count);
  });

  test('不同计量单位（件 vs 个）区间不得当兼容', async () => {
    const lower = '数量必须至少30件。';
    const upper = '数量必须最多20个。';
    const { submit } = await open(par(lower) + par(upper));
    const r = submit(
      item(lower, 30, 'quantity', 0, { operator: RequirementOperator.GreaterOrEqual, unit: '件' }),
      item(upper, 20, 'quantity', 1, { operator: RequirementOperator.LessOrEqual, unit: '个' }),
    );
    expect(r.report.conflicts).toHaveLength(1);
  });
});

describe('F 迁移变体', () => {
  test('原件哈希变化时冻结旧结论并要求重提', async () => {
    const old = '必须提交原件。';
    const { id, read } = await open('<w:p><w:del w:id="1"><w:r><w:delText>' + old + '</w:delText></w:r></w:del><w:r><w:t>可以提交复印件。</w:t></w:r></w:p>');
    const files = read();
    files.task.schemaVersion = 4;
    files.task.docxEvidenceVersion = undefined;
    saveTaskFiles(files);
    // 用不同内容覆盖原文件（哈希不匹配）
    await doc(par('完全不同的内容'), 'source');
    const migrated = loadTask(cwd, id)!;
    expect(migrated.task.status).not.toBe('completed');
    expect(migrated.task.errors.some(e => e.message.includes('请重新提取'))).toBe(true);
  });
});

describe('G 单元格删除与迁移提示', () => {
  test('tcPr/cellDel 删除的单元格不进现行视图，表级文本也不拼删除内容', async () => {
    const row = '<w:tr>'
      + '<w:tc><w:tcPr><w:cellDel w:id="7"/></w:tcPr>' + par('必须交原件') + '</w:tc>'
      + '<w:tc>' + par('必须盖章') + '</w:tc></w:tr>';
    const { read } = await open('<w:tbl>' + row + '</w:tbl>');
    const texts = read().blocks.map(b => b.text);
    expect(texts).not.toContain('必须交原件');
    expect(texts.some(t => t.includes('必须交原件'))).toBe(false);
    expect(texts).toContain('必须盖章');
  });

  test('迁移提示不被无关成功提交清掉，任务不转 completed', async () => {
    const { read, submit } = await open(par('投标保证金必须为2万元。') + par('投标保证金必须为1000元。'));
    // 迁移前存在一条要求（复现复核场景：旧 confirmed 在迁移中受影响）
    submit(item('投标保证金必须为2万元。', 20000, 'bond.amount', 0, { unit: '元' }));
    const files = read();
    files.task.schemaVersion = 4;
    files.task.docxEvidenceVersion = undefined;
    saveTaskFiles(files);
    expect(read().task.errors.some(e => e.message.includes('台账版本过旧'))).toBe(true);
    // 提交一条与迁移条目无关的有效要求 → 迁移提示仍在，不得转 completed
    const r = submit(item('投标保证金必须为1000元。', 1000, 'other.amount', 1, { unit: '元' }));
    expect(r.report.task.errors.some(e => e.message.includes('台账版本过旧'))).toBe(true);
    expect(r.report.task.status).not.toBe('completed');
  });
});
