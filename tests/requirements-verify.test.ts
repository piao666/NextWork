/**
 * 回验器测试（P2.0d）：首批检查器 passed/failed/uncheckable/needs_review、
 * bindingHash 失效、交付门阻止/带缺口交付。
 */
import fs from 'fs';
import JSZip from 'jszip';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, test } from 'vitest';

import { getTaskReport,startTask, submitRequirements } from '../src/main/office/requirements/taskEntry';
import { computeBindingHash,isVerificationStale, verifyTask } from '../src/main/office/requirements/verify';
import { loadTask } from '../src/main/office/requirements/workspace';
import { SourceDocumentRole, VerificationStatus } from '../src/shared/office/requirements/constants';
import type { ProposedRequirement } from '../src/shared/office/requirements/types';

const tempDirs: string[] = [];
function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-'));
  tempDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

async function buildArtifact(dir: string, opts: { szHalf?: number; marginTwips?: number; sections?: number; omitBond?: boolean } = {}): Promise<string> {
  const sz = opts.szHalf ?? 24;
  const margin = opts.marginTwips ?? 1440;
  const sect = `<w:sectPr><w:pgMar w:top="${margin}" w:bottom="${margin}" w:left="${margin}" w:right="${margin}"/></w:sectPr>`;
  const body = [
    '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>第一章 总则</w:t></w:r></w:p>',
    `<w:p><w:r><w:rPr><w:sz w:val="${sz}"/></w:rPr><w:t>正文内容甲。</w:t></w:r></w:p>`,
    ...(opts.omitBond ? [] : [`<w:p><w:r><w:rPr><w:sz w:val="${sz}"/></w:rPr><w:t>保证金金额20000元。</w:t></w:r></w:p>`]),
  ].join('');
  const sections = opts.sections ?? 1;
  const doc = `<?xml version="1.0"?><w:document ${W}><w:body>${body}${sect.repeat(sections)}</w:body></w:document>`;
  const ct = '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>';
  const rels = '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>';
  const file = path.join(dir, 'artifact.docx');
  const zip = new JSZip();
  zip.file('[Content_Types].xml', ct);
  zip.file('_rels/.rels', rels);
  zip.file('word/document.xml', doc);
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

async function setup(dir: string, reqs: ProposedRequirement[]): Promise<{ cwd: string; taskId: string }> {
  const source = path.join(dir, 'source.docx');
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  zip.file('word/document.xml', `<w:document ${W}><w:body><w:p><w:r><w:t>正文须使用小四号字体。</w:t></w:r></w:p><w:p><w:r><w:t>保证金金额须为20000元。</w:t></w:r></w:p><w:p><w:r><w:t>第一章 总则须存在。</w:t></w:r></w:p><w:p><w:r><w:t>左边距须为25.4毫米。</w:t></w:r></w:p><w:p><w:r><w:t>投标文件须包含第二章 评标办法。</w:t></w:r></w:p></w:body></w:document>`);
  fs.writeFileSync(source, await zip.generateAsync({ type: 'nodebuffer' }));
  const started = await startTask({ cwd: dir, sources: [{ path: source, role: SourceDocumentRole.PrimaryRequirements }] });
  submitRequirements(dir, started.task.taskId, reqs);
  return { cwd: dir, taskId: started.task.taskId };
}

describe('first-batch checkers', () => {
  test('section/font/margin passed; field uncheckable (no field-level mapping, 复核 P0-1)', async () => {
    const dir = tmp();
    const artifact = await buildArtifact(dir);
    const { cwd, taskId } = await setup(dir, [
      req('R-SEC', 'section.exists', '第一章 总则', { source: { documentId: 'src-1', blockId: 'b-2', quote: '第一章 总则须存在' } }),
      req('R-FONT', 'body.font_size', 12),
      req('R-MAR', 'page.margins.left', 25.4, { source: { documentId: 'src-1', blockId: 'b-3', quote: '左边距须为25.4毫米' } }),
      req('R-FIELD', 'field.bond', '20000', { source: { documentId: 'src-1', blockId: 'b-1', quote: '保证金金额须为20000元' } }),
    ]);
    const { results, report } = await verifyTask(cwd, taskId, artifact);
    expect(results.map(r => r.status)).toEqual([
      VerificationStatus.Passed, VerificationStatus.Passed, VerificationStatus.Passed, VerificationStatus.Uncheckable,
    ]);
    // field uncheckable 不阻断交付，但也不计 passed
    expect(report.verificationSummary.passed).toBe(3);
    expect(report.verificationSummary.uncheckable).toBe(1);
  });

  test('wrong font/margin/section/field fail and block delivery for mandatory confirmed', async () => {
    const dir = tmp();
    const artifact = await buildArtifact(dir, { szHalf: 32, marginTwips: 1800, omitBond: true });
    const { cwd, taskId } = await setup(dir, [
      req('R-FONT', 'body.font_size', 12),
      req('R-MAR', 'page.margins.left', 25.4, { source: { documentId: 'src-1', blockId: 'b-3', quote: '左边距须为25.4毫米' } }),
      req('R-SEC', 'section.exists', '第二章 评标办法', { source: { documentId: 'src-1', blockId: 'b-4', quote: '投标文件须包含第二章 评标办法' } }),
      req('R-FIELD', 'field.bond', '20000', { source: { documentId: 'src-1', blockId: 'b-1', quote: '保证金金额须为20000元' } }),
    ]);
    const { results, report } = await verifyTask(cwd, taskId, artifact);
    expect(results.every(r => r.status === VerificationStatus.Failed)).toBe(true);
    expect(report.deliveryGate?.blocked).toBe(true);
    expect(report.deliveryGate?.reasons).toHaveLength(4);
  });

  test('multi-section margins and inherited font are uncheckable, not passed', async () => {
    const dir = tmp();
    const artifact = await buildArtifact(dir, { sections: 2 });
    const { cwd, taskId } = await setup(dir, [req('R-MAR', 'page.margins.left', 25.4, { source: { documentId: 'src-1', blockId: 'b-3', quote: '左边距须为25.4毫米' } })]);
    const { results, report } = await verifyTask(cwd, taskId, artifact);
    expect(results[0].status).toBe(VerificationStatus.Uncheckable);
    expect(report.deliveryGate?.blocked).toBe(false);
    expect(report.deliveryGate?.gaps.length).toBeGreaterThan(0);
  });

  test('semantic requirement stays needs_review; pdf artifact uncheckable', async () => {
    const dir = tmp();
    const artifact = await buildArtifact(dir);
    const pdf = path.join(dir, 'a.pdf');
    fs.writeFileSync(pdf, '%PDF-1.4 fake');
    const { cwd, taskId } = await setup(dir, [
      req('R-SEM', 'qualification.license', '具备资质', { category: 'qualification' }),
    ]);
    const docxRes = await verifyTask(cwd, taskId, artifact);
    expect(docxRes.results[0].status).toBe(VerificationStatus.NeedsReview);
    const pdfRes = await verifyTask(cwd, taskId, pdf);
    expect(pdfRes.results[0].status).toBe(VerificationStatus.Uncheckable);
  });
});

describe('binding hash invalidation and delivery gate', () => {
  test('artifact change makes verification stale; resubmit clears results', async () => {
    const dir = tmp();
    const artifact = await buildArtifact(dir);
    const { cwd, taskId } = await setup(dir, [req('R-FONT', 'body.font_size', 12)]);
    await verifyTask(cwd, taskId, artifact);
    expect(isVerificationStale(loadTask(cwd, taskId)!)).toBe(false);
    // 产物变化 → stale
    const changed = await buildArtifact(dir, { szHalf: 28 });
    fs.copyFileSync(changed, artifact);
    expect(isVerificationStale(loadTask(cwd, taskId)!)).toBe(true);
    expect(getTaskReport(cwd, taskId)?.deliveryGate?.stale).toBe(true);
    // 要求重提 → 回验结果清空
    submitRequirements(cwd, taskId, [req('R-FONT', 'body.font_size', 12)]);
    expect(loadTask(cwd, taskId)!.verification).toHaveLength(0);
  });

  test('binding hash covers template and requirements', async () => {
    const dir = tmp();
    const artifact = await buildArtifact(dir);
    const tpl = path.join(dir, 'tpl.docx');
    fs.writeFileSync(tpl, 'template-v1');
    const { cwd, taskId } = await setup(dir, [req('R-FONT', 'body.font_size', 12)]);
    const a = await verifyTask(cwd, taskId, artifact, tpl);
    fs.writeFileSync(tpl, 'template-v2');
    expect(isVerificationStale(loadTask(cwd, taskId)!)).toBe(true);
    const b = await verifyTask(cwd, taskId, artifact, tpl);
    expect(b.binding.bindingHash).not.toBe(a.binding.bindingHash);
    const buf = fs.readFileSync(artifact);
    expect(computeBindingHash(buf, loadTask(cwd, taskId)!.requirements, fs.readFileSync(tpl))).toBe(b.binding.bindingHash);
  });
});