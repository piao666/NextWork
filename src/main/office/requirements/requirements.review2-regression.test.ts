/**
 * 批次 A 二次修订回归（2026-12-14 复核整改）。
 * 锁定复核 P0-3 语义反例的正确行为（probe.json semantics 组）。
 * 断言写「修复后应达成」，当前运行会失败——失败回归用途。
 */
import fs from 'fs';
import JSZip from 'jszip';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, test } from 'vitest';

import { ExtractionStatus, SourceDocumentRole } from '../../../shared/office/requirements/constants';
import type { ProposedRequirement } from '../../../shared/office/requirements/types';
import { listPendingConfirmations, resolveConfirmation } from './confirmations';
import { startTask, submitRequirements } from './taskEntry';
import { verifyTask } from './verify';
import { loadTask, saveTaskFiles } from './workspace';

const tempDirs: string[] = [];
function makeTempCwd(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'req-review2-'));
  tempDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function par(text: string): string {
  return `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
}

async function writeDocx(dir: string, body: string): Promise<string> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  zip.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`);
  const file = path.join(dir, 't.docx');
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
  return file;
}

function item(id: string, quote: string, value: unknown, idx: number, opts: Partial<ProposedRequirement> = {}): ProposedRequirement {
  return {
    id, subject: 'bond.amount', category: 'content', operator: 'equals', strength: 'mandatory', origin: 'explicit_text',
    value, source: { documentId: 'src-1', blockId: `b-${idx}`, quote }, ...opts,
  } as ProposedRequirement;
}

describe('P0-3 语义反例（复核 probe semantics）', () => {
  test('字号只消费完整词元：小四号提交 14pt/4pt 均拒绝，四号不匹配小四', async () => {
    const cwd = makeTempCwd();
    const docx = await writeDocx(cwd, [par('正文必须使用小四号。'), par('第四章正文必须使用小四号。')].join(''));
    const started = await startTask({ cwd, sources: [{ path: docx }] });
    const { report: r14 } = submitRequirements(cwd, started.task.taskId, [
      item('f14', '正文必须使用小四号。', 14, 0, { subject: 'body.font_size', unit: 'pt' }),
    ]);
    expect(r14.requirementStats.byStatus[ExtractionStatus.Confirmed]).toBe(0);
    const { report: r4 } = submitRequirements(cwd, started.task.taskId, [
      item('f4', '正文必须使用小四号。', 4, 0, { subject: 'body.font_size', unit: 'pt' }),
    ]);
    expect(r4.requirementStats.byStatus[ExtractionStatus.Confirmed]).toBe(0);
    const { report: rt } = submitRequirements(cwd, started.task.taskId, [
      item('ft', '第四章正文必须使用小四号。', '四号', 1, { subject: 'body.font_size' }),
    ]);
    expect(rt.requirementStats.byStatus[ExtractionStatus.Confirmed]).toBe(0);
  });

  test('数字串与数字走同一方向校验：不低于2万元提交 lte 字符串20000 同样拒绝', async () => {
    const cwd = makeTempCwd();
    const docx = await writeDocx(cwd, par('金额必须不低于2万元。'));
    const started = await startTask({ cwd, sources: [{ path: docx }] });
    const { report } = submitRequirements(cwd, started.task.taskId, [
      item('bs', '金额必须不低于2万元。', '20000', 0, { operator: 'lte', unit: '元' }),
    ]);
    expect(report.requirementStats.byStatus[ExtractionStatus.Confirmed]).toBe(0);
  });

  test('编号逐字保真：001.50 不得允许 1.5', async () => {
    const cwd = makeTempCwd();
    const docx = await writeDocx(cwd, par('项目编号必须为001.50。'));
    const started = await startTask({ cwd, sources: [{ path: docx }] });
    const { report } = submitRequirements(cwd, started.task.taskId, [
      item('id', '项目编号必须为001.50。', '1.5', 0, { subject: 'project.code' }),
    ]);
    expect(report.requirementStats.byStatus[ExtractionStatus.Confirmed]).toBe(0);
  });

  test('「不得提交」与「必须提交」极性相反不得确认；「可提交」非义务', async () => {
    const cwd = makeTempCwd();
    const docx = await writeDocx(cwd, [par('投标人不得提交复印件。'), par('响应文件可提交复印件。')].join(''));
    const started = await startTask({ cwd, sources: [{ path: docx }] });
    const { report: rForbid } = submitRequirements(cwd, started.task.taskId, [
      item('fb', '投标人不得提交复印件。', '复印件', 0, { subject: '材料', description: '必须提交复印件' }),
    ]);
    expect(rForbid.requirementStats.byStatus[ExtractionStatus.Confirmed]).toBe(0);
    const { report: rResp } = submitRequirements(cwd, started.task.taskId, [
      item('rs', '响应文件可提交复印件。', '复印件', 1, { subject: '材料' }),
    ]);
    expect(rResp.requirementStats.byStatus[ExtractionStatus.Confirmed]).toBe(0);
  });

  test('义务主体绑定：甲方须付款不得扩展为乙方必须交货', async () => {
    const cwd = makeTempCwd();
    const docx = await writeDocx(cwd, par('甲方须付款，乙方可延期交货。'));
    const started = await startTask({ cwd, sources: [{ path: docx }] });
    const { report } = submitRequirements(cwd, started.task.taskId, [
      item('ac', '甲方须付款，乙方可延期交货。', '交货', 0, { subject: '乙方必须交货' }),
    ]);
    expect(report.requirementStats.byStatus[ExtractionStatus.Confirmed]).toBe(0);
  });

  test('时间精度严格对齐：9时30分提交带秒 09:30:59 不得确认', async () => {
    const cwd = makeTempCwd();
    const docx = await writeDocx(cwd, par('文件须在2026年12月20日上午9时30分提交。'));
    const started = await startTask({ cwd, sources: [{ path: docx }] });
    const { report } = submitRequirements(cwd, started.task.taskId, [
      item('tm', '文件须在2026年12月20日上午9时30分提交。', '2026-12-20T09:30:59', 0, { subject: 'submission.deadline' }),
    ]);
    expect(report.requirementStats.byStatus[ExtractionStatus.Confirmed]).toBe(0);
  });

  test('空值不得通过 section.exists 或字符串存在性检查', async () => {
    const cwd = makeTempCwd();
    const docx = await writeDocx(cwd, par('必须提供材料。'));
    const started = await startTask({ cwd, sources: [{ path: docx }] });
    const { report } = submitRequirements(cwd, started.task.taskId, [
      item('e', '必须提供材料。', '', 0, { subject: 'section.exists' }),
    ]);
    expect(report.requirementStats.byStatus[ExtractionStatus.Confirmed]).toBe(0);
  });

  test('role=unknown 不得确认强制项', async () => {
    const cwd = makeTempCwd();
    const docx = await writeDocx(cwd, par('投标保证金必须为2万元。'));
    // 不传 role → unknown
    const started = await startTask({ cwd, sources: [{ path: docx }] });
    const { report } = submitRequirements(cwd, started.task.taskId, [
      item('du', '投标保证金必须为2万元。', 20000, 0, { unit: '元' }),
    ]);
    expect(report.requirementStats.byStatus[ExtractionStatus.Confirmed]).toBe(0);
  });

  test('对照：显式 primary_requirements 角色仍确认强制项', async () => {
    const cwd = makeTempCwd();
    const docx = await writeDocx(cwd, par('投标保证金必须为2万元。'));
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    const { report } = submitRequirements(cwd, started.task.taskId, [
      item('ok', '投标保证金必须为2万元。', 20000, 0, { unit: '元' }),
    ]);
    expect(report.requirementStats.byStatus[ExtractionStatus.Confirmed]).toBe(1);
  });
});

describe('P0-2 提交事务（复核 probe rejectAndEmpty/brokenRelation/unverifiedReplacement）', () => {
  function snap(cwd: string, taskId: string) {
    const root = path.join(cwd, '.office-requirements', taskId);
    const pointer = JSON.parse(fs.readFileSync(path.join(root, 'current.json'), 'utf8'));
    return JSON.parse(fs.readFileSync(path.join(root, `v${pointer.storageVersion}`, 'requirements.json'), 'utf8'));
  }

  test('拒绝错误不被空批抹掉；状态不回 completed', async () => {
    const cwd = makeTempCwd();
    const docx = await writeDocx(cwd, par('投标保证金必须为2万元。'));
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    const a = item('old', '投标保证金必须为2万元。', 20000, 0, { unit: '元' });
    submitRequirements(cwd, started.task.taskId, [a]);
    // 提交矛盾值 999 被拒
    const { report } = submitRequirements(cwd, started.task.taskId, [{ ...a, value: 999 }]);
    expect(report.task.errors.some(e => e.message.includes('不一致'))).toBe(true);
    // 空批不得销账
    const noop = submitRequirements(cwd, started.task.taskId, []);
    expect(noop.report.task.errors.some(e => e.message.includes('不一致'))).toBe(true);
    expect(noop.report.task.status).not.toBe('completed');
    // 旧值仍为 20000 confirmed
    const stored = snap(cwd, started.task.taskId);
    expect(stored.find(r => r.id === 'old')?.value).toBe(20000);
  });

  test('空 replace（正确版本+confirm）不得清空；清空需独立意图', async () => {
    const cwd = makeTempCwd();
    const docx = await writeDocx(cwd, par('投标保证金必须为2万元。'));
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    submitRequirements(cwd, started.task.taskId, [item('old', '投标保证金必须为2万元。', 20000, 0, { unit: '元' })]);
    const before = submitRequirements(cwd, started.task.taskId, []);
    // 空 replace 无独立清空确认 → 不替换
    const { report } = submitRequirements(cwd, started.task.taskId, [], [], { mode: 'replace', confirmReplace: true, expectedVersion: before.report.task.ledgerVersion });
    expect(report.requirementStats.total).toBe(1);
    expect(snap(cwd, started.task.taskId).length).toBe(1);
  });

  test('needs_review 更新不得覆盖 confirmed 最后有效值', async () => {
    const cwd = makeTempCwd();
    const docx = await writeDocx(cwd, par('投标保证金必须为2万元。'));
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    submitRequirements(cwd, started.task.taskId, [item('old', '投标保证金必须为2万元。', 20000, 0, { unit: '元' })]);
    // 提交「随意填写」（字符串，无法数值确认 → needs_review）
    const { report } = submitRequirements(cwd, started.task.taskId, [item('old', '投标保证金必须为2万元。', '随意填写', 0, { unit: '元' })]);
    const stored = snap(cwd, started.task.taskId);
    const files = loadTask(cwd, started.task.taskId)!;
    // 最后有效值 20000 保留；needs_review 更新不作为唯一有效集合
    expect(report.requirementStats.byStatus[ExtractionStatus.Confirmed]).toBeGreaterThanOrEqual(1);
    expect(stored.some(r => r.id === 'old' && r.value === 20000)).toBe(true);
    // 复核补强：待复核差异与最后有效值同时持久化，错误记录不清空，任务不回 completed。
    expect(files.task.reviewUpdates?.some(r => r.id === 'old' && r.value === '随意填写')).toBe(true);
    expect(files.task.status).not.toBe('completed');
    // 空批也不得销掉待复核差异或把任务转为完成
    const empty = submitRequirements(cwd, started.task.taskId, []);
    const after = loadTask(cwd, started.task.taskId)!;
    expect(after.task.reviewUpdates?.some(r => r.id === 'old')).toBe(true);
    expect(empty.report.task.status).not.toBe('completed');
  });

  test('replace 遇关系拒绝不替换旧集合', async () => {
    const cwd = makeTempCwd();
    const docx = await writeDocx(cwd, par('投标保证金必须为2万元。'));
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    submitRequirements(cwd, started.task.taskId, [item('old', '投标保证金必须为2万元。', 20000, 0, { unit: '元' })]);
    const before = submitRequirements(cwd, started.task.taskId, []);
    const result = submitRequirements(cwd, started.task.taskId, [item('ok', '投标保证金必须为2万元。', 20000, 0, { unit: '元' })], [
      { addendumRequirementId: 'new', supersedesRequirementId: 'old', basis: 'x' },
    ], { mode: 'replace', confirmReplace: true, expectedVersion: before.report.task.ledgerVersion });
    // 关系指向不存在 ID 被拒（rejected 数组含错误），旧集合不被替换
    expect(result.rejected.some(r => r.errors.some(e => e.message.includes('不存在')))).toBe(true);
    expect(snap(cwd, started.task.taskId).some(r => r.id === 'old')).toBe(true);
  });
});

describe('P0-4 DOCX 失效/歧义证据（复核 probe docx/full）', () => {
  async function writeDocxParts(dir: string, body: string, extra: Record<string, string> = {}): Promise<string> {
    const zip = new JSZip();
    zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
    zip.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`);
    for (const [k, v] of Object.entries(extra)) zip.file(k, v);
    const file = path.join(dir, 'docx.docx');
    fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
    return file;
  }

  test('删除行（trPr/del）的单元格文本不得作为现行证据', async () => {
    const cwd = makeTempCwd();
    const body = '<w:tbl><w:tr><w:trPr><w:del w:id="1" w:author="x"/></w:trPr><w:tc>' + par('必须盖章。') + '</w:tc></w:tr></w:tbl>';
    const docx = await writeDocxParts(cwd, body);
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    // 表中「必须盖章。」不应作为可确认的现行强制项（删除行）
    expect(started.task.documents[0].readStatus).not.toBe('parsed');
  });

  test('脚注按正文实际引用 ID 关联，缺项报具体 ID；正文引用 1 而部件仅 7 不得确认', async () => {
    const cwd = makeTempCwd();
    const body = '<w:p><w:r><w:t>见注释</w:t><w:footnoteReference w:id="1"/></w:r></w:p>';
    const docx = await writeDocxParts(cwd, body, {
      'word/footnotes.xml': '<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:footnote w:id="7">' + par('必须盖章。') + '</w:footnote></w:footnotes>',
    });
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    // 正文引用 id=1，脚注部件仅有 id=7 → 不能把 footnotes-7 当正文可确认证据
    const hit = started.blocks.find(b => b.text.includes('必须盖章'));
    // 脚注内容不能作为正文强制项的证据；缺口应记录具体 ID 不匹配
    expect(started.task.documents[0].readStatus).not.toBe('parsed');
    expect(started.coverage[0].unparsedRegions?.some(r => r.includes('7') || r.includes('footnote') || r.includes('1'))).toBe(true);
    void hit;
  });

  test('表级整串文本不得作为连续引文（相邻单元格必须/盖章不拼一句）', async () => {
    const cwd = makeTempCwd();
    const body = '<w:tbl><w:tr><w:tc>' + par('必须') + '</w:tc><w:tc>' + par('盖章。') + '</w:tc></w:tr></w:tbl>';
    const docx = await writeDocxParts(cwd, body);
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    // 表级整串「必须盖章。」作为 table block 的概览文本存在，但引用 table 块作锚点须被拒绝
    const tableBlock = started.blocks.find(b => b.type === 'table');
    expect(tableBlock).toBeDefined();
    const { rejected } = submitRequirements(cwd, started.task.taskId, [
      item('tc', '必须盖章。', '盖章', 0, { subject: 'seal', source: { documentId: 'src-1', blockId: tableBlock!.blockId, quote: '必须盖章。' } }),
    ]);
    expect(rejected.length).toBeGreaterThanOrEqual(1);
  });

  test('moveFrom（移出）不得进入现行视图', async () => {
    const cwd = makeTempCwd();
    const body = '<w:p><w:moveFrom w:id="1" w:author="A"><w:r><w:t>必须提交原件。</w:t></w:r></w:moveFrom></w:p>';
    const docx = await writeDocxParts(cwd, body);
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    const hit = started.blocks.find(b => b.text.includes('必须提交原件'));
    expect(hit).toBeUndefined();
    expect(started.task.documents[0].readStatus).not.toBe('parsed');
  });

  test('AlternateContent 的 Choice 与 Fallback 相同内容只计一次', async () => {
    const cwd = makeTempCwd();
    const alt = '<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"><mc:Choice Requires="w14"><w:r><w:t>必须交货。</w:t></w:r></mc:Choice><mc:Fallback><w:r><w:t>必须交货。</w:t></w:r></mc:Fallback></mc:AlternateContent>';
    const docx = await writeDocxParts(cwd, '<w:p>' + alt + '</w:p>');
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    const texts = started.blocks.filter(b => b.text.includes('必须交货')).map(b => b.text);
    // 不得拼成两份
    expect(texts.some(t => t.includes('必须交货。必须交货'))).toBe(false);
  });
});

describe('P0-1 回验字段/边距/空标题（复核 probe full）', () => {
  async function writeSource(dir: string, lines: string[]): Promise<string> {
    const zip = new JSZip();
    zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
    zip.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${lines.map(par).join('')}</w:body></w:document>`);
    const f = path.join(dir, 'src.docx');
    fs.writeFileSync(f, await zip.generateAsync({ type: 'nodebuffer' }));
    return f;
  }
  async function writeArtifact(dir: string, lines: string[], marginTwips = 1134): Promise<string> {
    const zip = new JSZip();
    zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
    zip.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${lines.map(par).join('')}<w:sectPr><w:pgMar w:left="${marginTwips}"/></w:sectPr></w:body></w:document>`);
    const f = path.join(dir, 'art.docx');
    fs.writeFileSync(f, await zip.generateAsync({ type: 'nodebuffer' }));
    return f;
  }

  test('field.* 无唯一目标锚点不得 passed：甲乙互换/同名标签歧义归 uncheckable', async () => {
    const cwd = makeTempCwd();
    const src = await writeSource(cwd, ['甲方名称必须为甲公司。', '乙方名称必须为乙公司。']);
    const started = await startTask({ cwd, sources: [{ path: src, role: SourceDocumentRole.PrimaryRequirements }] });
    submitRequirements(cwd, started.task.taskId, [
      item('r0', '甲方名称必须为甲公司。', '甲公司', 0, { subject: 'field.partyA' }),
      item('r1', '乙方名称必须为乙公司。', '乙公司', 1, { subject: 'field.partyB' }),
    ]);
    const artifact = await writeArtifact(cwd, ['甲方名称：乙公司', '乙方名称：甲公司']);
    const v = await verifyTask(cwd, started.task.taskId, artifact);
    // 甲乙互换：field 值写错位置，不得 passed
    expect(v.results.filter(r => r.status === 'passed')).toHaveLength(0);
  });

  test('边距 2 厘米与实测 20mm 等值，不得 failed 阻断', async () => {
    const cwd = makeTempCwd();
    const src = await writeSource(cwd, ['页边距必须为2厘米。']);
    const started = await startTask({ cwd, sources: [{ path: src, role: SourceDocumentRole.PrimaryRequirements }] });
    submitRequirements(cwd, started.task.taskId, [
      item('r0', '页边距必须为2厘米。', 2, 0, { subject: 'page.margins.left', unit: '厘米' }),
    ]);
    const artifact = await writeArtifact(cwd, ['普通正文'], 1134);
    const v = await verifyTask(cwd, started.task.taskId, artifact);
    expect(v.results[0].status).not.toBe('failed');
  });

  test('空 section.exists 标题不得被无关标题匹配通过', async () => {
    const cwd = makeTempCwd();
    const src = await writeSource(cwd, ['必须提供材料。', '第一章 总则须存在。']);
    const started = await startTask({ cwd, sources: [{ path: src, role: SourceDocumentRole.PrimaryRequirements }] });
    const { report } = submitRequirements(cwd, started.task.taskId, [
      item('r0', '必须提供材料。', '', 0, { subject: 'section.exists' }),
    ]);
    expect(report.requirementStats.byStatus[ExtractionStatus.Confirmed]).toBe(0);
  });
});

describe('P1 兼容要求误报冲突（复核 probe sections/range）', () => {
  test('两个必备章节（exists 存在型）不互斥', async () => {
    const cwd = makeTempCwd();
    const docx = await writeDocx(cwd, [par('须包含项目概况'), par('须包含服务方案')].join(''));
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    const { report } = submitRequirements(cwd, started.task.taskId, [
      item('s0', '须包含项目概况', '项目概况', 0, { subject: 'section.exists', operator: 'contains' }),
      item('s1', '须包含服务方案', '服务方案', 1, { subject: 'section.exists', operator: 'contains' }),
    ]);
    expect(report.conflicts.filter(c => c.resolution === 'open')).toHaveLength(0);
  });

  test('数值上下界求交：≥10 且 ≤20 兼容，≥30 冲突，第二标段不串入', async () => {
    const cwd = makeTempCwd();
    const docx = await writeDocx(cwd, [par('数量必须至少10件。'), par('数量必须最多20件。')].join(''));
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    const { report } = submitRequirements(cwd, started.task.taskId, [
      item('r0', '数量必须至少10件。', 10, 0, { subject: 'quantity', operator: 'gte', scope: '1', unit: '件' }),
      item('r1', '数量必须最多20件。', 20, 1, { subject: 'quantity', operator: 'lte', scope: '1', unit: '件' }),
    ]);
    expect(report.conflicts.filter(c => c.resolution === 'open')).toHaveLength(0);
  });
});

describe('B 跨版本风险（复核 probe freshButWrongEvidence/reusedRevision/afterRejectedNewEvidence）', () => {
  test('条款改值后，旧依据不再支持新值，不得用旧依据确认', async () => {
    const cwd = makeTempCwd();
    const docx = await writeDocx(cwd, [par('投标保证金必须为2万元。'), par('投标保证金必须为3万元。'), par('投标保证金必须为9万元。')].join(''));
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    const r1 = item('old', '投标保证金必须为2万元。', 20000, 0, { unit: '元' });
    const r2 = item('new', '投标保证金必须为3万元。', 30000, 1, { unit: '元' });
    const rel = { addendumRequirementId: 'new', supersedesRequirementId: 'old', basis: '补遗调整', evidence: r2.source };
    const { pendingConfirmations } = submitRequirements(cwd, started.task.taskId, [r1, r2], [rel]);
    // 确认 3 万
    const card = pendingConfirmations[0];
    resolveConfirmation(cwd, started.task.taskId, card.relationKey, 'confirm', card.candidateRevision, card.fingerprint);
    // 同 ID 改成 9 万（不带新依据）
    const r3 = item('new', '投标保证金必须为9万元。', 90000, 2, { unit: '元' });
    submitRequirements(cwd, started.task.taskId, [r3]);
    // 旧依据（3万引文）不再支持 9 万；新候选的证据应被置空（要求补证），不得携旧依据确认
    const pending = listPendingConfirmations(cwd).find(p => p.relationKey === 'new→old');
    expect(pending).toBeDefined();
    // 证据不匹配新值 → 置空，不得用旧 3 万引文确认 9 万
    expect(pending!.relation.evidence?.quote).not.toBe('投标保证金必须为3万元。');
    // 复核补强：缺证候选的点击须被拒绝（补证前不得确认），且 9 万不得成为唯一现行值。
    expect(() => resolveConfirmation(cwd, started.task.taskId, pending!.relationKey, 'confirm', pending!.candidateRevision, pending!.fingerprint))
      .toThrow(/补证/);
    const active = loadTask(cwd, started.task.taskId)!.requirements.filter(r => !r.supersededBy);
    expect(active.some(r => r.value === 90000 && r.extractionStatus === ExtractionStatus.Confirmed)).toBe(false);
  });

  test('拒绝后带新依据重提，入队提示与实际队列一致（不得报已入队却队列空）', async () => {
    const cwd = makeTempCwd();
    const docx = await writeDocx(cwd, [par('投标保证金必须为2万元。'), par('投标保证金必须为3万元。'), par('投标保证金必须为9万元。')].join(''));
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    const r1 = item('old', '投标保证金必须为2万元。', 20000, 0, { unit: '元' });
    const r2 = item('new', '投标保证金必须为3万元。', 30000, 1, { unit: '元' });
    const rel = { addendumRequirementId: 'new', supersedesRequirementId: 'old', basis: '补遗', evidence: r2.source };
    const { pendingConfirmations } = submitRequirements(cwd, started.task.taskId, [r1, r2], [rel]);
    const card = pendingConfirmations[0];
    resolveConfirmation(cwd, started.task.taskId, card.relationKey, 'reject', card.candidateRevision, card.fingerprint);
    // 带新依据提交 9 万
    const r3 = item('new', '投标保证金必须为9万元。', 90000, 2, { unit: '元' });
    const { report } = submitRequirements(cwd, started.task.taskId, [r3], [
      { ...rel, evidence: r3.source, basis: '新补遗改为九万元' },
    ]);
    const pending = listPendingConfirmations(cwd).filter(p => p.relationKey === 'new→old');
    const hasEnqueueHint = report.task.errors.some(e => e.message.includes('已加入界面确认队列'));
    // 入队提示与实际队列一致
    expect(hasEnqueueHint).toBe(pending.length > 0);
  });
});

describe('复核包补充键（HEAD 收敛后锁定）', () => {
  test('省略单位时按引文推导：2 厘米源，113 twips 判 failed、1134 判 passed', async () => {
    const cwd = makeTempCwd();
    const src = await writeDocx(cwd, par('页边距必须为2厘米。'));
    const started = await startTask({ cwd, sources: [{ path: src, role: SourceDocumentRole.PrimaryRequirements }] });
    const submitted = submitRequirements(cwd, started.task.taskId, [
      item('r0', '页边距必须为2厘米。', 2, 0, { subject: 'page.margins.left' }),
    ]);
    // 省略 unit 仍应按引文归一到 2 厘米（20mm）
    expect(submitted.report.requirementStats.mandatoryConfirmed).toBe(1);
    const artifact = async (twips: number) => {
      const zip = new JSZip();
      zip.file('word/document.xml',
        `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${par('正文')}<w:sectPr><w:pgMar w:left="${twips}"/></w:sectPr></w:body></w:document>`);
      const f = path.join(cwd, `out-${twips}.docx`);
      fs.writeFileSync(f, await zip.generateAsync({ type: 'nodebuffer' }));
      return f;
    };
    expect((await verifyTask(cwd, started.task.taskId, await artifact(113))).results[0].status).toBe('failed');
    expect((await verifyTask(cwd, started.task.taskId, await artifact(1134))).results[0].status).toBe('passed');
  });

  test('引文单位与提交单位跨量级（万元 vs 元）同量纲可比，不误判单位不符', async () => {
    const cwd = makeTempCwd();
    const src = await writeDocx(cwd, par('金额必须至少3万元。') + par('金额必须最多20000元。'));
    const started = await startTask({ cwd, sources: [{ path: src, role: SourceDocumentRole.PrimaryRequirements }] });
    const { report, rejected } = submitRequirements(cwd, started.task.taskId, [
      item('r0', '金额必须至少3万元。', 3, 0, { operator: 'gte', unit: '万元' }),
      item('r1', '金额必须最多20000元。', '20000', 1, { operator: 'lte', unit: '元' }),
    ]);
    // 3 万元 = 30000 > 20000，区间为空 → 必须冲突（而不是因单位写法被拒或误判兼容）
    expect(rejected).toHaveLength(0);
    expect(report.conflicts.filter(c => c.resolution === 'open')).toHaveLength(1);
    expect(report.requirementStats.mandatoryConfirmed).toBe(0);
  });

  test('候选代次不可重用：旧卡片在候选重建后点击被拒', async () => {
    const cwd = makeTempCwd();
    const src = await writeDocx(cwd, [par('投标保证金必须为2万元。'), par('投标保证金必须为3万元。')].join(''));
    const started = await startTask({ cwd, sources: [{ path: src, role: SourceDocumentRole.PrimaryRequirements }] });
    const id = started.task.taskId;
    const r1 = item('old', '投标保证金必须为2万元。', 20000, 0, { unit: '元' });
    const r2 = item('new', '投标保证金必须为3万元。', 30000, 1, { unit: '元' });
    const rel = { addendumRequirementId: 'new', supersedesRequirementId: 'old', basis: '补遗调整', evidence: r2.source };
    const card = submitRequirements(cwd, id, [r1, r2], [rel]).pendingConfirmations[0];
    // 全量替换清空候选，再重新提交同一关系 → 内容指纹可能相同，但候选代次必须前进
    submitRequirements(cwd, id, [r1], [], {
      mode: 'replace', confirmReplace: true, expectedVersion: loadTask(cwd, id)!.task.ledgerVersion,
    });
    submitRequirements(cwd, id, [r2], [rel]);
    const fresh = listPendingConfirmations(cwd).find(p => p.relationKey === 'new→old');
    expect(fresh).toBeDefined();
    expect(fresh!.candidateRevision).toBeGreaterThan(card.candidateRevision!);
    // 旧卡片必须被拒绝，关系不得因此生效
    expect(() => resolveConfirmation(cwd, id, card.relationKey, 'confirm', card.candidateRevision, card.fingerprint))
      .toThrow(/版本/);
    expect(loadTask(cwd, id)!.requirements.find(r => r.id === 'old')?.supersededBy).toBeUndefined();
  });

  test('旧快照的已删除文本不随迁移复活为 confirmed', async () => {
    const cwd = makeTempCwd();
    const old = '必须提交原件。';
    const src = await writeDocx(cwd,
      '<w:p><w:del w:id="1"><w:r><w:delText>' + old + '</w:delText></w:r></w:del><w:r><w:t>可以提交复印件。</w:t></w:r></w:p>');
    const started = await startTask({ cwd, sources: [{ path: src, role: SourceDocumentRole.PrimaryRequirements }] });
    // 模拟旧版快照：块文本是拼合的删除+现行文本，要求“原件”已确认
    const files = loadTask(cwd, started.task.taskId)!;
    files.task.schemaVersion = 4;
    files.task.docxEvidenceVersion = undefined;
    files.blocks[0].text = old + '可以提交复印件。';
    files.requirements = [{
      ...item('old', old, '原件', 0, { subject: 'materials' }),
      sourceVerified: true, contentChecks: [], extractionStatus: ExtractionStatus.Confirmed,
      verification: { method: 'manual_review', status: 'not_checked' },
    } as never];
    saveTaskFiles(files);
    const migrated = loadTask(cwd, started.task.taskId)!;
    // 原件文本已不在现行视图，不得保持 confirmed
    expect(migrated.blocks.map(b => b.text)).toEqual(['可以提交复印件。']);
    expect(migrated.requirements[0].extractionStatus).not.toBe(ExtractionStatus.Confirmed);
    // 空提交不得清除迁移提示把任务转为完成
    const empty = submitRequirements(cwd, started.task.taskId, []);
    expect(empty.report.task.status).not.toBe('completed');
  });
});
