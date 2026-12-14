/**
 * 回验并发反例（审查三轮 1，确定性交错）：mock 解析门控制"加载→解析→保存"窗口。
 */
import fs from 'fs';
import JSZip from 'jszip';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, test, vi } from 'vitest';

const parseGate = vi.hoisted(() => ({ resolve: null as null | (() => void), promise: null as null | Promise<void> }));
vi.mock('../src/main/office/requirements/parseAdapter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/main/office/requirements/parseAdapter')>();
  return {
    ...actual,
    parseDocxEvidence: vi.fn(async (...args: Parameters<typeof actual.parseDocxEvidence>) => {
      if (parseGate.promise) await parseGate.promise;
      return actual.parseDocxEvidence(...args);
    }),
  };
});

import { startTask, submitRequirements } from '../src/main/office/requirements/taskEntry';
import { verifyTask } from '../src/main/office/requirements/verify';
import { loadTask } from '../src/main/office/requirements/workspace';
import { SourceDocumentRole } from '../src/shared/office/requirements/constants';
import type { ProposedRequirement } from '../src/shared/office/requirements/types';

const tempDirs: string[] = [];
afterEach(() => {
  parseGate.resolve = null; parseGate.promise = null;
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
async function writeDocx(dir: string, name: string, body: string): Promise<string> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', `<?xml version="1.0"?><w:document ${W}><w:body>${body}</w:body></w:document>`);
  const file = path.join(dir, name);
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
  return file;
}
const run = (t: string, sz?: number) => `<w:r>${sz !== undefined ? `<w:rPr><w:sz w:val="${sz}"/></w:rPr>` : ''}<w:t>${t}</w:t></w:r>`;
const para = (c: string) => `<w:p>${c}</w:p>`;
const SOURCE = para(run('正文须使用小四号字体。')) + para(run('第一章 总则须存在。'));
function req(id: string, subject: string, value: string | number, blockId: string, quote: string): ProposedRequirement {
  return { id, category: 'format', subject, operator: 'equals', value, strength: 'mandatory', origin: 'explicit_text', source: { documentId: 'src-1', blockId, quote } } as ProposedRequirement;
}

describe('verify/submit concurrency (deterministic gate)', () => {
  test('submit during parse window: verify refuses stale write, no requirement loss', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conc-'));
    tempDirs.push(dir);
    const artifact = await writeDocx(dir, 'artifact.docx', para(run('正文十二磅。', 24)) + '<w:sectPr><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>');
    const source = await writeDocx(dir, 'source.docx', SOURCE);
    const started = await startTask({ cwd: dir, sources: [{ path: source, role: SourceDocumentRole.PrimaryRequirements }] });
    submitRequirements(dir, started.task.taskId, [req('R-FONT', 'body.font_size', 12, 'b-0', '正文须使用小四号字体')]);
    // 打开解析门：回验加载快照后停在解析处
    parseGate.promise = new Promise<void>(r => { parseGate.resolve = r; });
    const verifyPromise = verifyTask(dir, started.task.taskId, artifact);
    await new Promise(r => setImmediate(r));
    await new Promise(r => setImmediate(r));
    // 解析窗口内提交第二条
    submitRequirements(dir, started.task.taskId, [req('R-SEC', 'section.exists', '第一章 总则', 'b-1', '第一章 总则须存在')]);
    parseGate.resolve!();
    const first = await verifyPromise;
    expect(first.retryRequired).toBe(true);
    expect(loadTask(dir, started.task.taskId)!.requirements).toHaveLength(2);
    // 重试回验覆盖两条
    parseGate.promise = null;
    const second = await verifyTask(dir, started.task.taskId, artifact);
    expect(second.retryRequired).toBeUndefined();
    expect(second.results).toHaveLength(2);
  });
});

describe('round4: reject interleaving and artifact swap during parse', () => {
  test('reject during parse window is not overwritten by verify save', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conc4-'));
    tempDirs.push(dir);
    const sourceBody = SOURCE + para(run('投标保证金须为贰万元整。')) + para(run('现将投标保证金修改为人民币叁万元整。'));
    const source = await writeDocx(dir, 'source.docx', sourceBody);
    const started = await startTask({ cwd: dir, sources: [{ path: source, role: SourceDocumentRole.PrimaryRequirements }] });
    submitRequirements(dir, started.task.taskId, [
      req('R-OLD', 'field.bond', '20000', 'b-2', '投标保证金须为贰万元整'),
      req('R-NEW', 'field.bond', '30000', 'b-3', '现将投标保证金修改为人民币叁万元整'),
    ]);
    submitRequirements(dir, started.task.taskId, [], [{
      addendumRequirementId: 'R-NEW', supersedesRequirementId: 'R-OLD', basis: '补遗',
      evidence: { documentId: 'src-1', blockId: 'b-3', quote: '现将投标保证金修改为人民币叁万元整' },
    }]);
    const artifact = await writeDocx(dir, 'artifact.docx', para(run('保证金30000元。', 24)) + '<w:sectPr><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>');
    parseGate.promise = new Promise<void>(r => { parseGate.resolve = r; });
    const verifyPromise = verifyTask(dir, started.task.taskId, artifact);
    await new Promise(r => setImmediate(r));
    await new Promise(r => setImmediate(r));
    // 解析窗口内用户选择保留冲突（reject 不递增 ledgerVersion，但递增存储版本）
    const { resolveConfirmation, listPendingConfirmations } = await import('../src/main/office/requirements/confirmations');
    const pending = listPendingConfirmations(dir);
    expect(pending).toHaveLength(1);
    resolveConfirmation(dir, started.task.taskId, pending[0].relationKey, 'reject', pending[0].candidateRevision, pending[0].fingerprint);
    parseGate.resolve!();
    const first = await verifyPromise;
    expect(first.retryRequired).toBe(true);
    // 拒绝决定保留：待确认队列空且 decided 含 reject
    expect(listPendingConfirmations(dir)).toHaveLength(0);
    const files = loadTask(dir, started.task.taskId)!;
    expect(files.decided.some(d => d.decision === 'reject')).toBe(true);
    expect(files.requirements.find(r => r.id === 'R-OLD')!.supersededBy).toBeUndefined();
  });

  test('artifact swapped during parse: first return must not look fresh', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conc4b-'));
    tempDirs.push(dir);
    const source = await writeDocx(dir, 'source.docx', SOURCE);
    const started = await startTask({ cwd: dir, sources: [{ path: source, role: SourceDocumentRole.PrimaryRequirements }] });
    submitRequirements(dir, started.task.taskId, [req('R-FONT', 'body.font_size', 12, 'b-0', '正文须使用小四号字体')]);
    const artifact = await writeDocx(dir, 'artifact.docx', para(run('正文十二磅。', 24)) + '<w:sectPr><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>');
    parseGate.promise = new Promise<void>(r => { parseGate.resolve = r; });
    const verifyPromise = verifyTask(dir, started.task.taskId, artifact);
    await new Promise(r => setImmediate(r));
    await new Promise(r => setImmediate(r));
    // 解析等待期间产物被换为 16pt
    const swapped = await writeDocx(dir, 'swapped.docx', para(run('正文十六磅。', 32)) + '<w:sectPr><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>');
    fs.copyFileSync(swapped, artifact);
    parseGate.resolve!();
    const first = await verifyPromise;
    expect(first.retryRequired).toBe(true);
    expect(first.report.deliveryGate?.stale).not.toBe(false);
  });
});


test('retry reports the last committed parse gap as historical', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'retry-history-'));
  tempDirs.push(dir);
  const source = await writeDocx(dir, 'source.docx', SOURCE);
  const started = await startTask({ cwd: dir, sources: [{ path: source, role: SourceDocumentRole.PrimaryRequirements }] });
  const taskId = started.task.taskId;
  submitRequirements(dir, taskId, [req('R-FONT', 'body.font_size', 12, 'b-0', '正文须使用小四号字体')]);
  const artifact = await writeDocx(dir, 'artifact.docx', para(run('正文', 24)) + '<w:altChunk w:id="chunk"/><w:sectPr/>');
  const previous = await verifyTask(dir, taskId, artifact);
  expect(previous.report.deliveryGate?.gaps.join()).toContain('altChunk');
  parseGate.promise = new Promise<void>(r => { parseGate.resolve = r; });
  const pending = verifyTask(dir, taskId, artifact);
  await new Promise(r => setImmediate(r));
  await new Promise(r => setImmediate(r));
  fs.appendFileSync(artifact, 'changed');
  parseGate.resolve!();
  const result = await pending;
  expect(result.retryRequired).toBe(true);
  const gaps = result.report.deliveryGate?.gaps.join() ?? '';
  expect(gaps).toContain('[上次回验历史缺口]');
  expect(gaps).toContain('altChunk');
  expect(gaps).toContain('当前产物待重验');
});
