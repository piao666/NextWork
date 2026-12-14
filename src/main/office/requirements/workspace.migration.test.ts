/**
 * 旧版本台账强制降级回归（审查修复轮活体发现：模型复用旧任务，旧语义 confirmed 不可信）。
 */
import fs from 'fs';
import JSZip from 'jszip';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, test } from 'vitest';

import { ExtractionStatus, REQUIREMENTS_SCHEMA_VERSION, RequirementsTaskStatus, SourceDocumentRole } from '../../../shared/office/requirements/constants';
import { getTaskReport, startTask, submitRequirements } from './taskEntry';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('stale ledger migration', () => {
  test('v1 ledger with old confirmed is downgraded on load and report invalidated', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'req-migrate-'));
    tempDirs.push(cwd);
    const zip = new JSZip();
    zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
    zip.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>正文须使用小四号字体。</w:t></w:r></w:p></w:body></w:document>');
    const docx = path.join(cwd, 't.docx');
    fs.writeFileSync(docx, await zip.generateAsync({ type: 'nodebuffer' }));
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    submitRequirements(cwd, started.task.taskId, [{
      id: 'REQ-OLD', category: 'format', subject: 'body.font_size', operator: 'equals',
      value: '小四', strength: 'mandatory', origin: 'explicit_text',
      source: { documentId: 'src-1', blockId: 'b-0', quote: '正文须使用小四号字体' },
    } as never]);

    // 模拟旧版本台账：schemaVersion=1、confirmed 无 sourceVerified（篡改当前版本目录）
    const dir = started.task.workspacePath;
    const pointer = JSON.parse(fs.readFileSync(path.join(dir, 'current.json'), 'utf8'));
    const vdir = path.join(dir, `v${pointer.storageVersion}`);
    const task = JSON.parse(fs.readFileSync(path.join(vdir, 'task.json'), 'utf8'));
    task.schemaVersion = 1;
    task.status = RequirementsTaskStatus.Completed;
    fs.writeFileSync(path.join(vdir, 'task.json'), JSON.stringify(task));
    const reqs = JSON.parse(fs.readFileSync(path.join(vdir, 'requirements.json'), 'utf8'));
    for (const r of reqs) {
      delete r.sourceVerified;
      delete r.contentChecks;
      r.extractionStatus = ExtractionStatus.Confirmed;
    }
    fs.writeFileSync(path.join(vdir, 'requirements.json'), JSON.stringify(reqs));
    fs.rmSync(path.join(vdir, 'manifest.json'), { force: true }); // 模拟旧版无 manifest 存储

    const report = getTaskReport(cwd, started.task.taskId)!;
    // 迁移 = 全量按当前语义重验：REQ-OLD 引文含"须"+字号一致 → 重验后仍 confirmed；
    // 旧报告作废，连续两次读取一致
    expect(fs.existsSync(path.join(dir, 'report.json'))).toBe(false);
    const secondRead = getTaskReport(cwd, started.task.taskId)!;
    expect(secondRead.task.schemaVersion).toBe(REQUIREMENTS_SCHEMA_VERSION);
    expect(report.task.schemaVersion).toBe(REQUIREMENTS_SCHEMA_VERSION);
    expect(report.task.status).toBe(RequirementsTaskStatus.Partial);
    expect(report.requirementStats.byStatus[ExtractionStatus.Confirmed]).toBe(1);
    expect(report.task.errors.some(e => e.retryable && e.message.includes('台账版本过旧'))).toBe(true);
    expect(report.task.errors.some(e => e.message.includes('重验'))).toBe(true);

    // 重新提交后恢复正常语义
    const resubmitted = submitRequirements(cwd, started.task.taskId, [{
      id: 'REQ-OLD', category: 'format', subject: 'body.font_size', operator: 'equals',
      value: '小四', strength: 'mandatory', origin: 'explicit_text',
      source: { documentId: 'src-1', blockId: 'b-0', quote: '正文须使用小四号字体' },
    } as never]);
    expect(resubmitted.report.requirementStats.byStatus[ExtractionStatus.Confirmed]).toBe(1);
    expect(resubmitted.report.task.errors.some(e => e.message.includes('台账版本过旧'))).toBe(false);
  });
});