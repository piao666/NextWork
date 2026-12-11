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
    const started = await startTask({ cwd: dir, sources: [{ path: source }] });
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
