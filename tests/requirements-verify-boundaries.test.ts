/**
 * P2 审查修复反例测试（2026-12-11 第二轮复核）：
 * 1 段落内分节/缺 pgMar；2 混合字号/正文范围；3 失效统计与交付门；
 * 4 交付门缺口汇总；5 替代排除/operator 分流；边界：产物锚点定位、pending 损坏恢复。
 */
import crypto from 'crypto';
import fs from 'fs';
import JSZip from 'jszip';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, test } from 'vitest';

import { listPendingConfirmations, resolveConfirmation } from '../src/main/office/requirements/confirmations';
import { getTaskReport,startTask, submitRequirements } from '../src/main/office/requirements/taskEntry';
import { configureVerifyContext,verifyTask } from '../src/main/office/requirements/verify';
import { loadTask } from '../src/main/office/requirements/workspace';
import { SourceDocumentRole, VerificationStatus } from '../src/shared/office/requirements/constants';
import type { ProposedRequirement } from '../src/shared/office/requirements/types';

const tempDirs: string[] = [];
function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-bnd-'));
  tempDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const CT = '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/></Types>';
const RELS = '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>';
const DRELS = '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdH" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/></Relationships>';

function run(text: string, sz?: number): string {
  const rpr = sz !== undefined ? `<w:rPr><w:sz w:val="${sz}"/></w:rPr>` : '';
  return `<w:r>${rpr}<w:t>${text}</w:t></w:r>`;
}
function para(content: string, ppr = ''): string {
  return `<w:p>${ppr ? `<w:pPr>${ppr}</w:pPr>` : ''}${content}</w:p>`;
}
function sect(margin?: number): string {
  return margin === undefined
    ? '<w:sectPr/>'
    : `<w:sectPr><w:pgMar w:top="${margin}" w:bottom="${margin}" w:left="${margin}" w:right="${margin}" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>`;
}

async function writeDocx(dir: string, name: string, body: string, header?: string): Promise<string> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', CT);
  zip.file('_rels/.rels', RELS);
  zip.file('word/document.xml', `<?xml version="1.0"?><w:document ${W}><w:body>${body}</w:body></w:document>`);
  zip.file('word/_rels/document.xml.rels', DRELS);
  if (header) zip.file('word/header1.xml', `<w:hdr ${W}><w:p>${run(header, 32)}</w:p></w:hdr>`);
  const file = path.join(dir, name);
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
  return file;
}

function req(id: string, subject: string, value: string | number, extra: Partial<ProposedRequirement> = {}): ProposedRequirement {
  return {
    id, category: 'format', subject, operator: 'equals', value,
    strength: 'mandatory', origin: 'explicit_text',
    source: { documentId: 'src-1', blockId: 'b-0', quote: '正文须使用小四号字体' },
    ...extra,
  } as ProposedRequirement;
}

async function setup(dir: string, sourceBody: string, reqs: ProposedRequirement[]): Promise<{ cwd: string; taskId: string }> {
  const source = await writeDocx(dir, 'source.docx', sourceBody);
  const started = await startTask({ cwd: dir, sources: [{ path: source, role: SourceDocumentRole.PrimaryRequirements }] });
  submitRequirements(dir, started.task.taskId, reqs);
  return { cwd: dir, taskId: started.task.taskId };
}

const SOURCE = para(run('正文须使用小四号字体。')) + para(run('左边距须为25.4毫米。')) + para(run('第一章 总则须存在。'));

describe('1 multi-section via paragraph pPr/sectPr and missing pgMar', () => {
  test('paragraph-level sectPr counts as section; differing margins → uncheckable', async () => {
    const dir = tmp();
    // 前节 sectPr 在段落 pPr 内（真实 Word 多节结构），末节 body sectPr
    const body = para(run('第一节内容。', 24), sect(1440)) + para(run('第二节内容。', 24)) + sect(1800);
    const artifact = await writeDocx(dir, 'artifact.docx', body);
    const { cwd, taskId } = await setup(dir, SOURCE, [req('R-MAR', 'page.margins.left', 25.4, { source: { documentId: 'src-1', blockId: 'b-1', quote: '左边距须为25.4毫米' } })]);
    const { results } = await verifyTask(cwd, taskId, artifact);
    expect(results[0].status).toBe(VerificationStatus.Uncheckable);
    expect(results[0].limitation).toMatch(/多节/);
  });
  test('single section missing pgMar → uncheckable, not passed', async () => {
    const dir = tmp();
    const artifact = await writeDocx(dir, 'artifact.docx', para(run('正文。', 24)) + sect(undefined));
    const { cwd, taskId } = await setup(dir, SOURCE, [req('R-MAR', 'page.margins.left', 25.4, { source: { documentId: 'src-1', blockId: 'b-1', quote: '左边距须为25.4毫米' } })]);
    const { results } = await verifyTask(cwd, taskId, artifact);
    expect(results[0].status).toBe(VerificationStatus.Uncheckable);
  });
});

describe('2 mixed font sizes and body scope', () => {
  test('mixed runs in one paragraph → failed with measured values, not passed by first run', async () => {
    const dir = tmp();
    const artifact = await writeDocx(dir, 'artifact.docx', para(run('前半十二磅。', 24) + run('后半十六磅。', 32)) + sect(1440));
    const { cwd, taskId } = await setup(dir, SOURCE, [req('R-FONT', 'body.font_size', 12)]);
    const { results } = await verifyTask(cwd, taskId, artifact);
    expect(results[0].status).toBe(VerificationStatus.Failed);
    expect(String(results[0].measuredValue)).toContain('16');
    expect(results[0].artifactAnchor?.bodyIndex).toBe(0);
  });
  test('table cells and header text are not body; uniform body passes despite 16pt elsewhere', async () => {
    const dir = tmp();
    const body = para(run('正文统一十二磅。', 24))
      + '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc>' + para(run('表格十六磅。', 32)) + '</w:tc></w:tr></w:tbl>'
      + sect(1440);
    const artifact = await writeDocx(dir, 'artifact.docx', body, '页眉十六磅。');
    const { cwd, taskId } = await setup(dir, SOURCE, [req('R-FONT', 'body.font_size', 12)]);
    const { results } = await verifyTask(cwd, taskId, artifact);
    expect(results[0].status).toBe(VerificationStatus.Passed);
  });
});

describe('3 stale results excluded from stats and gate', () => {
  test('artifact change zeroes passed stats and requires reverify; gate blocks mandatory confirmed', async () => {
    const dir = tmp();
    const artifact = await writeDocx(dir, 'artifact.docx', para(run('正文十二磅。', 24)) + sect(1440));
    const { cwd, taskId } = await setup(dir, SOURCE, [req('R-FONT', 'body.font_size', 12)]);
    const first = await verifyTask(cwd, taskId, artifact);
    expect(first.report.verificationSummary.passed).toBe(1);
    // 产物变化 → 失效
    const changed = await writeDocx(dir, 'changed.docx', para(run('正文十六磅。', 32)) + sect(1440));
    fs.copyFileSync(changed, artifact);
    const report = getTaskReport(cwd, taskId)!;
    expect(report.deliveryGate?.stale).toBe(true);
    expect(report.deliveryGate?.reverifyRequired).toBe(true);
    expect(report.verificationSummary.passed).toBe(0);
    expect(report.verificationSummary.checked).toBe(0);
    expect(report.verificationSummary.notChecked).toBe(1);
    expect(report.deliveryGate?.blocked).toBe(true);
    expect(report.deliveryGate?.reasons.join()).toMatch(/重新回验/);
  });
});

describe('4 delivery gate aggregates coverage gaps / unconfirmed / conflicts', () => {
  test('missing attachment + unconfirmed mandatory + open conflict all appear in gaps', async () => {
    const dir = tmp();
    const sourceBody = SOURCE + para(run('投标保证金须为贰万元整。')) + para(run('投标保证金须为伍万元整。'));
    const source = await writeDocx(dir, 'source.docx', sourceBody);
    const started = await startTask({ cwd: dir, sources: [{ path: source, role: SourceDocumentRole.PrimaryRequirements }], missingAttachments: ['附件三.pdf'] });
    submitRequirements(dir, started.task.taskId, [
      req('R-FONT', 'body.font_size', 12),
      req('R-UNCONF', 'qualification.license', '具备资质', { category: 'qualification', source: { documentId: 'src-1', blockId: 'b-0', quote: '正文须使用小四号字体' } }),
      req('R-A', 'field.bond', '20000', { source: { documentId: 'src-1', blockId: 'b-3', quote: '投标保证金须为贰万元整' } }),
      req('R-B', 'field.bond', '50000', { source: { documentId: 'src-1', blockId: 'b-4', quote: '投标保证金须为伍万元整' } }),
    ]);
    const artifact = await writeDocx(dir, 'artifact.docx', para(run('正文十二磅。', 24)) + sect(1440));
    const { report } = await verifyTask(dir, started.task.taskId, artifact);
    const gaps = report.deliveryGate?.gaps.join('\n') ?? '';
    expect(gaps).toMatch(/附件缺失/);
    expect(gaps).toMatch(/R-UNCONF/);
    expect(gaps).toMatch(/未解决冲突/);
  });
});

describe('5 superseded exclusion and operator dispatch', () => {
  test('superseded requirement not verified nor blocking; stats exclude it', async () => {
    const dir = tmp();
    const sourceBody = SOURCE + para(run('投标保证金须为贰万元整。')) + para(run('现将投标保证金修改为人民币叁万元整。'));
    const source = await writeDocx(dir, 'source.docx', sourceBody);
    const started = await startTask({ cwd: dir, sources: [{ path: source, role: SourceDocumentRole.PrimaryRequirements }] });
    submitRequirements(dir, started.task.taskId, [
      req('R-OLD', 'field.bond', '20000', { source: { documentId: 'src-1', blockId: 'b-3', quote: '投标保证金须为贰万元整' } }),
      req('R-NEW', 'field.bond', '30000', { source: { documentId: 'src-1', blockId: 'b-4', quote: '现将投标保证金修改为人民币叁万元整' } }),
    ]);
    // 通过可信确认通道替代旧要求（pending → confirm）
    submitRequirements(dir, started.task.taskId, [], [{
      addendumRequirementId: 'R-NEW', supersedesRequirementId: 'R-OLD', basis: '补遗修改',
      evidence: { documentId: 'src-1', blockId: 'b-4', quote: '现将投标保证金修改为人民币叁万元整' },
    }]);
    const pending = listPendingConfirmations(dir);
    expect(pending).toHaveLength(1);
    resolveConfirmation(dir, started.task.taskId, pending[0].relationKey, 'confirm', pending[0].candidateRevision, pending[0].fingerprint);
    const artifact = await writeDocx(dir, 'artifact.docx', para(run('保证金30000元。', 24)) + sect(1440));
    const { results, report } = await verifyTask(dir, started.task.taskId, artifact);
    expect(results.map(r => r.requirementId)).toEqual(['R-NEW']);
    expect(report.requirementStats.total).toBe(1);
    expect(report.requirementStats.superseded).toBe(1);
    expect(report.deliveryGate?.blocked).toBe(false);
  });
  test('gte margins supported; unsupported operator uncheckable', async () => {
    const dir = tmp();
    const artifact = await writeDocx(dir, 'artifact.docx', para(run('正文。', 24)) + sect(1800));
    const { cwd, taskId } = await setup(dir, SOURCE, [
      req('R-GTE', 'page.margins.left', 25.4, { operator: 'gte', source: { documentId: 'src-1', blockId: 'b-1', quote: '左边距须为25.4毫米' } }),
      req('R-NEQ', 'body.font_size', 12, { operator: 'not_equals' }),
    ]);
    const { results } = await verifyTask(cwd, taskId, artifact);
    const gte = results.find(r => r.requirementId === 'R-GTE')!;
    const neq = results.find(r => r.requirementId === 'R-NEQ')!;
    expect(gte.status).toBe(VerificationStatus.Passed); // 31.7 >= 25.4
    expect(neq.status).toBe(VerificationStatus.Uncheckable);
  });
});

describe('boundary: artifact anchor localization', () => {
  test('section hit and font violation anchors point at real block indices', async () => {
    const dir = tmp();
    const artifact = await writeDocx(dir, 'artifact.docx',
      para(run('标题', 24), '<w:pStyle w:val="Heading1"/>') + para(run('正文十六磅。', 32)) + sect(1440));
    const { cwd, taskId } = await setup(dir, SOURCE, [
      req('R-SEC', 'section.exists', '标题', { source: { documentId: 'src-1', blockId: 'b-2', quote: '第一章 总则须存在' } }),
      req('R-FONT', 'body.font_size', 12),
    ]);
    const { results } = await verifyTask(cwd, taskId, artifact);
    const sec = results.find(r => r.requirementId === 'R-SEC')!;
    const font = results.find(r => r.requirementId === 'R-FONT')!;
    expect(sec.artifactAnchor?.bodyIndex).toBe(0);
    expect(font.artifactAnchor?.bodyIndex).toBe(1);
  });
});

describe('boundary: pending queue corruption and recovery', () => {
  test('corrupt pending with valid backup recovers; no backup throws instead of empty queue', async () => {
    const dir = tmp();
    const sourceBody = SOURCE + para(run('投标保证金须为贰万元整。')) + para(run('现将投标保证金修改为人民币叁万元整。'));
    const source = await writeDocx(dir, 'source.docx', sourceBody);
    const started = await startTask({ cwd: dir, sources: [{ path: source, role: SourceDocumentRole.PrimaryRequirements }] });
    submitRequirements(dir, started.task.taskId, [
      req('R-OLD', 'field.bond', '20000', { source: { documentId: 'src-1', blockId: 'b-3', quote: '投标保证金须为贰万元整' } }),
      req('R-NEW', 'field.bond', '30000', { source: { documentId: 'src-1', blockId: 'b-4', quote: '现将投标保证金修改为人民币叁万元整' } }),
    ]);
    submitRequirements(dir, started.task.taskId, [], [{
      addendumRequirementId: 'R-NEW', supersedesRequirementId: 'R-OLD', basis: '补遗',
      evidence: { documentId: 'src-1', blockId: 'b-4', quote: '现将投标保证金修改为人民币叁万元整' },
    }]);
    expect(listPendingConfirmations(dir)).toHaveLength(1);
    // 再提交一次使备份版本（previous）也含 pending，损坏当前版本时可回退恢复
    submitRequirements(dir, started.task.taskId, [req('R-FONT', 'body.font_size', 12)]);
    expect(listPendingConfirmations(dir)).toHaveLength(1);
    const taskDir = path.join(dir, '.office-requirements', started.task.taskId);
    const cur = JSON.parse(fs.readFileSync(path.join(taskDir, 'current.json'), 'utf8')).storageVersion;
    // 损坏当前版本 pending.json（manifest 哈希失配）→ 应回退 previous 备份
    fs.writeFileSync(path.join(taskDir, `v${cur}`, 'pending.json'), '{corrupt');
    const recovered = listPendingConfirmations(dir);
    expect(recovered).toHaveLength(1);
    // 再损坏且无备份（删 previous + 损坏 current 指向版本）→ 抛错而非空队列
    const cur2 = JSON.parse(fs.readFileSync(path.join(taskDir, 'current.json'), 'utf8')).storageVersion;
    fs.rmSync(path.join(taskDir, 'previous.json'), { force: true });
    fs.writeFileSync(path.join(taskDir, `v${cur2}`, 'pending.json'), '{corrupt-again');
    fs.writeFileSync(path.join(taskDir, `v${cur2}`, 'task.json'), '{corrupt-task');
    expect(() => listPendingConfirmations(dir)).toThrow();
  });
});
describe('round3: concurrency, inherited runs, wrapped runs, per-side pgMar, rules hash', () => {
  test('concurrent confirm during verify retries; two verifies serialize consistently', async () => {
    const dir = tmp();
    const sourceBody = SOURCE + para(run('投标保证金须为贰万元整。')) + para(run('现将投标保证金修改为人民币叁万元整。'));
    const source = await writeDocx(dir, 'source.docx', sourceBody);
    const started = await startTask({ cwd: dir, sources: [{ path: source, role: SourceDocumentRole.PrimaryRequirements }] });
    submitRequirements(dir, started.task.taskId, [
      req('R-OLD', 'field.bond', '20000', { source: { documentId: 'src-1', blockId: 'b-3', quote: '投标保证金须为贰万元整' } }),
      req('R-NEW', 'field.bond', '30000', { source: { documentId: 'src-1', blockId: 'b-4', quote: '现将投标保证金修改为人民币叁万元整' } }),
    ]);
    submitRequirements(dir, started.task.taskId, [], [{
      addendumRequirementId: 'R-NEW', supersedesRequirementId: 'R-OLD', basis: '补遗',
      evidence: { documentId: 'src-1', blockId: 'b-4', quote: '现将投标保证金修改为人民币叁万元整' },
    }]);
    const artifact = await writeDocx(dir, 'artifact.docx', para(run('保证金30000元。', 24)) + sect(1440));
    const verifyPromise = verifyTask(dir, started.task.taskId, artifact);
    await new Promise(r => setImmediate(r));
    const pending = listPendingConfirmations(dir);
    resolveConfirmation(dir, started.task.taskId, pending[0].relationKey, 'confirm', pending[0].candidateRevision, pending[0].fingerprint);
    const first = await verifyPromise;
    expect(first.retryRequired).toBe(true);
    const [a, b] = await Promise.all([
      verifyTask(dir, started.task.taskId, artifact),
      verifyTask(dir, started.task.taskId, artifact),
    ]);
    expect(a.results.map(r => r.requirementId)).toEqual(['R-NEW']);
    expect(b.results.map(r => r.requirementId)).toEqual(['R-NEW']);
  });

  test('run without direct sz (inheritance) makes paragraph uncheckable', async () => {
    const dir = tmp();
    const artifact = await writeDocx(dir, 'artifact.docx', para(run('前半直接十二磅。', 24) + run('后半继承字号。')) + sect(1440));
    const { cwd, taskId } = await setup(dir, SOURCE, [req('R-FONT', 'body.font_size', 12)]);
    const { results } = await verifyTask(cwd, taskId, artifact);
    expect(results[0].status).toBe(VerificationStatus.Uncheckable);
  });

  test('hyperlink and ins wrapped runs count for mixed detection', async () => {
    const dir = tmp();
    const body = para(run('直接十二磅。', 24) + '<w:hyperlink r:id="rIdX">' + run('链接十六磅。', 32) + '</w:hyperlink>') + sect(1440);
    const artifact = await writeDocx(dir, 'artifact.docx', body);
    const { cwd, taskId } = await setup(dir, SOURCE, [req('R-FONT', 'body.font_size', 12)]);
    const { results } = await verifyTask(cwd, taskId, artifact);
    expect(results[0].status).toBe(VerificationStatus.Failed);
    const insBody = para(run('直接十二磅。', 24) + '<w:ins w:id="1" w:author="a" w:date="2026-12-11T00:00:00Z">' + run('修订十六磅。', 32) + '</w:ins>') + sect(1440);
    const artifact2 = await writeDocx(dir, 'artifact2.docx', insBody);
    const second = await verifyTask(cwd, taskId, artifact2);
    expect(second.results[0].status).toBe(VerificationStatus.Failed);
  });

  test('pgMar with only top attribute: left side missing → uncheckable not passed', async () => {
    const dir = tmp();
    const body = para(run('正文。', 24)) + '<w:sectPr><w:pgMar w:top="1440"/></w:sectPr>';
    const artifact = await writeDocx(dir, 'artifact.docx', body);
    // 值须与引文自洽（审查 B：与原文矛盾的值现被拒绝，不再经旧 bug 落库），
    // 本用例验证的是「pgMar 缺 left 属性 → uncheckable」，与目标值无关。
    const { cwd, taskId } = await setup(dir, SOURCE, [req('R-MAR', 'page.margins.left', 25.4, { source: { documentId: 'src-1', blockId: 'b-1', quote: '左边距须为25.4毫米' } })]);
    const { results } = await verifyTask(cwd, taskId, artifact);
    expect(results[0].status).toBe(VerificationStatus.Uncheckable);
  });

  test('rules content hash change invalidates; unreadable rules identity reported in gaps', async () => {
    const dir = tmp();
    const artifact = await writeDocx(dir, 'artifact.docx', para(run('正文十二磅。', 24)) + sect(1440));
    const { cwd, taskId } = await setup(dir, SOURCE, [req('R-FONT', 'body.font_size', 12)]);
    let rulesHash: string | null = 'rules-v1';
    configureVerifyContext({ getRulesHash: () => rulesHash });
    await verifyTask(cwd, taskId, artifact);
    expect(getTaskReport(cwd, taskId)!.deliveryGate?.stale).toBe(false);
    rulesHash = 'rules-v2';
    expect(getTaskReport(cwd, taskId)!.deliveryGate?.stale).toBe(true);
    expect(getTaskReport(cwd, taskId)!.deliveryGate?.reverifyRequired).toBe(true);
    rulesHash = null;
    const report = getTaskReport(cwd, taskId)!;
    expect(report.deliveryGate?.gaps.join()).toMatch(/规则身份不可读/);
    configureVerifyContext({});
  });
});

describe('round4: corrupt and partial parse must not prove absence', () => {
  test('non-DOCX bytes saved as .docx: section check uncheckable not failed', async () => {
    const dir = tmp();
    const fake = path.join(dir, 'fake.docx');
    fs.writeFileSync(fake, 'this is not a zip at all');
    const { cwd, taskId } = await setup(dir, SOURCE, [req('R-SEC', 'section.exists', '第一章 总则', { source: { documentId: 'src-1', blockId: 'b-2', quote: '第一章 总则须存在' } })]);
    const { results } = await verifyTask(cwd, taskId, fake);
    expect(results[0].status).toBe(VerificationStatus.Uncheckable);
    expect(results[0].limitation).toMatch(/解析失败/);
  });
  test('partial parse (sdt): structural checks uncheckable; field uncheckable without mapping (复核 P0-1)', async () => {
    const dir = tmp();
    const body = '<w:sdt><w:sdtContent>' + para(run('第一章 总则', 24)) + '</w:sdtContent></w:sdt>' + para(run('保证金30000元。', 24)) + sect(1440);
    const artifact = await writeDocx(dir, 'artifact.docx', body);
    const { cwd, taskId } = await setup(dir, SOURCE, [
      req('R-SEC', 'section.exists', '第一章 总则', { source: { documentId: 'src-1', blockId: 'b-2', quote: '第一章 总则须存在' } }),
      req('R-FIELD', 'field.bond', '30000', { source: { documentId: 'src-1', blockId: 'b-1', quote: '左边距须为25.4毫米' } }),
      req('R-MISS', 'field.absent', '99999', { source: { documentId: 'src-1', blockId: 'b-1', quote: '左边距须为25.4毫米' } }),
    ]);
    const { results } = await verifyTask(cwd, taskId, artifact);
    const sec = results.find(r => r.requirementId === 'R-SEC')!;
    const field = results.find(r => r.requirementId === 'R-FIELD')!;
    const miss = results.find(r => r.requirementId === 'R-MISS')!;
    expect(sec.status).toBe(VerificationStatus.Uncheckable);
    // field 无字段级位置映射：即便唯一命中也不判 passed（复核 P0-1）
    expect(field.status).toBe(VerificationStatus.Uncheckable);
    expect(miss.status).toBe(VerificationStatus.Uncheckable);
  });
});

describe('round5: content carriers, textless markers, verifier migration', () => {
  async function writeAltChunkDocx(dir: string, name: string, inCell: boolean): Promise<string> {
    const chunk = '<w:altChunk r:id="rIdA"/>';
    const body = inCell
      ? '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc>' + para(run('表内载体。', 24)) + chunk + '</w:tc></w:tr></w:tbl>' + sect(1440)
      : para(run('正文。', 24)) + chunk + sect(1440);
    const zip = new JSZip();
    zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="html" ContentType="text/html"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
    zip.file('_rels/.rels', RELS);
    zip.file('word/document.xml', `<?xml version="1.0"?><w:document ${W} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}</w:body></w:document>`);
    zip.file('word/_rels/document.xml.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdA" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/aFChunk" Target="afchunk.html"/></Relationships>');
    zip.file('word/afchunk.html', '<html><body><h1>第一章 总则</h1><p>引用内容正文。</p></body></html>');
    const file = path.join(dir, name);
    fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
    return file;
  }

  test('altChunk referenced heading: section uncheckable, coverage gap registered', async () => {
    const dir = tmp();
    const artifact = await writeAltChunkDocx(dir, 'artifact.docx', false);
    const { cwd, taskId } = await setup(dir, SOURCE, [req('R-SEC', 'section.exists', '第一章 总则', { source: { documentId: 'src-1', blockId: 'b-2', quote: '第一章 总则须存在' } })]);
    const { results } = await verifyTask(cwd, taskId, artifact);
    expect(results[0].status).toBe(VerificationStatus.Uncheckable);
    expect(results[0].limitation).toMatch(/部分解析/);
    const gaps = getTaskReport(cwd, taskId)!.deliveryGate?.gaps.join() ?? '';
    expect(gaps).toMatch(/altChunk/);
  });

  test('altChunk inside table cell also registers gap', async () => {
    const dir = tmp();
    const artifact = await writeAltChunkDocx(dir, 'artifact.docx', true);
    const { cwd, taskId } = await setup(dir, SOURCE, [req('R-SEC', 'section.exists', '第一章 总则', { source: { documentId: 'src-1', blockId: 'b-2', quote: '第一章 总则须存在' } })]);
    const { results } = await verifyTask(cwd, taskId, artifact);
    expect(results[0].status).toBe(VerificationStatus.Uncheckable);
    expect(getTaskReport(cwd, taskId)!.deliveryGate?.gaps.join()).toMatch(/altChunk/);
  });

  test('textless markers do not create gaps; true absence still failed', async () => {
    const dir = tmp();
    const body = '<w:bookmarkStart w:id="1" w:name="b"/>' + para(run('正文。', 24)) + '<w:bookmarkEnd w:id="1"/>' + sect(1440);
    const artifact = await writeDocx(dir, 'artifact.docx', body);
    const { cwd, taskId } = await setup(dir, SOURCE, [req('R-SEC', 'section.exists', '第一章 总则', { source: { documentId: 'src-1', blockId: 'b-2', quote: '第一章 总则须存在' } })]);
    const { results } = await verifyTask(cwd, taskId, artifact);
    expect(getTaskReport(cwd, taskId)!.deliveryGate?.gaps.join()).not.toMatch(/部分解析/);
    expect(results[0].status).toBe(VerificationStatus.Failed);
  });

  test('old-verifier saved results become stale after verifier bump', async () => {
    const dir = tmp();
    const artifact = await writeDocx(dir, 'artifact.docx', para(run('正文十二磅。', 24)) + sect(1440));
    const { cwd, taskId } = await setup(dir, SOURCE, [req('R-FONT', 'body.font_size', 12)]);
    await verifyTask(cwd, taskId, artifact);
    // 模拟旧验证器保存的结果：bindingHash 为旧版本哈希
    const taskDir = path.join(dir, '.office-requirements', taskId);
    const cur = JSON.parse(fs.readFileSync(path.join(taskDir, 'current.json'), 'utf8')).storageVersion;
    // 真实旧版绑定：按 p2-first-batch-1 语义计算（requirements 不含 subject/category/operator，
    // 无 rulesHash 字段），证明"语义变更→验证器版本变化→自动失效"，非人为哈希差异
    const files0 = loadTask(cwd, taskId)!;
    const oldHash = crypto.createHash('sha256').update(JSON.stringify({
      artifact: crypto.createHash('sha256').update(fs.readFileSync(artifact)).digest('hex'),
      requirements: files0.requirements.map(r => [r.id, r.source.quote, r.value, r.operator, r.strength, r.unit]),
      template: null,
      verifier: 'p2-first-batch-1',
      schema: 4,
    })).digest('hex');
    const legacyBinding = JSON.stringify({
      bindingHash: oldHash, artifactPath: artifact, checkedAt: Date.now(),
    });
    fs.writeFileSync(path.join(taskDir, `v${cur}`, 'verify-binding.json'), legacyBinding);
    // 同步 manifest 哈希（否则完整性校验回退备份，模拟不到旧结果）
    const manifestPath = path.join(taskDir, `v${cur}`, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest['verify-binding.json'] = crypto.createHash('sha256').update(legacyBinding).digest('hex');
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    const report = getTaskReport(cwd, taskId)!;
    expect(report.deliveryGate?.stale).toBe(true);
    expect(report.deliveryGate?.reverifyRequired).toBe(true);
    // 新验证器重验后恢复新鲜
    await verifyTask(cwd, taskId, artifact);
    expect(getTaskReport(cwd, taskId)!.deliveryGate?.stale).toBe(false);
  });

  test('partial field absence limitation keeps specific reason', async () => {
    const dir = tmp();
    const body = '<w:sdt><w:sdtContent>' + para(run('第一章 总则', 24)) + '</w:sdtContent></w:sdt>' + para(run('保证金30000元。', 24)) + sect(1440);
    const artifact = await writeDocx(dir, 'artifact.docx', body);
    const { cwd, taskId } = await setup(dir, SOURCE, [req('R-MISS', 'field.absent', '99999', { source: { documentId: 'src-1', blockId: 'b-1', quote: '左边距须为25.4毫米' } })]);
    const { results } = await verifyTask(cwd, taskId, artifact);
    expect(results[0].status).toBe(VerificationStatus.Uncheckable);
    expect(results[0].limitation).toMatch(/部分解析：未读到不等于不存在/);
  });
});


test.each(['header1', 'footer1'])('malformed %s is reported as unread', async (part) => {
  const dir = tmp();
  const source = await writeDocx(dir, 'bad-part.docx', para(run('正文。', 24)) + sect(1440));
  const zip = await JSZip.loadAsync(fs.readFileSync(source));
  zip.file(`word/${part}.xml`, '<w:hdr><w:p>bad');
  fs.writeFileSync(source, await zip.generateAsync({ type: 'nodebuffer' }));
  const started = await startTask({ cwd: dir, sources: [{ path: source, role: SourceDocumentRole.PrimaryRequirements }] });
  const reason = started.task.documents[0].readFailureReason ?? '';
  expect(reason).toContain('未读取');
  expect(reason).toContain(part);
  expect(reason).not.toContain('读到了文本');
  expect(started.coverage[0].unparsedRegions?.join()).toContain(`${part}(非良构，解析失败) 未读取`);
});
