/**
 * 存储一致性与迁移重验测试（审查修复轮三：问题 1/4）。
 */
import fs from 'fs';
import JSZip from 'jszip';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, test } from 'vitest';

import { ExtractionStatus, REQUIREMENTS_SCHEMA_VERSION, RequirementsTaskStatus, SourceDocumentRole } from '../../../shared/office/requirements/constants';
import type { ProposedRequirement } from '../../../shared/office/requirements/types';
import { getTaskReport, startTask, submitRequirements } from './taskEntry';
import { loadTask } from './workspace';

const tempDirs: string[] = [];
function makeTempCwd(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'req-store-'));
  tempDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function writeDocx(dir: string, lines: string[]): Promise<string> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  zip.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
    + lines.map(t => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`).join('')
    + '</w:body></w:document>');
  const file = path.join(dir, 't.docx');
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
  return file;
}

function proposed(id: string, overrides: Partial<ProposedRequirement> = {}): ProposedRequirement {
  return {
    id, category: 'format', subject: 'body.font_size', operator: 'equals', value: '小四',
    strength: 'mandatory', origin: 'explicit_text',
    source: { documentId: 'src-1', blockId: 'b-0', quote: '正文须使用小四号字体' },
    ...overrides,
  } as ProposedRequirement;
}

describe('versioned storage consistency (审查问题 4)', () => {
  test('interrupted staging write does not affect the committed version', async () => {
    const cwd = makeTempCwd();
    const docx = await writeDocx(cwd, ['正文须使用小四号字体。']);
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    submitRequirements(cwd, started.task.taskId, [proposed('REQ-A')]);
    const before = getTaskReport(cwd, started.task.taskId)!;
    // 模拟中断：staging 残留半成品，指针未更新
    const dir = started.task.workspacePath;
    const staging = path.join(dir, '.staging-99');
    fs.mkdirSync(staging, { recursive: true });
    fs.writeFileSync(path.join(staging, 'requirements.json'), '[{"id":"GARBAGE"}]');
    const after = getTaskReport(cwd, started.task.taskId)!;
    expect(after.requirementStats.total).toBe(before.requirementStats.total);
    expect(after.task.ledgerVersion).toBe(before.task.ledgerVersion);
    // 下次成功写入清理残留
    submitRequirements(cwd, started.task.taskId, [proposed('REQ-B', { subject: 'other', source: { documentId: 'src-1', blockId: 'b-0', quote: '正文须使用小四号字体' } })]);
    expect(fs.existsSync(staging)).toBe(false);
  });

  test('corrupt pointer recovers to latest complete version', async () => {
    const cwd = makeTempCwd();
    const docx = await writeDocx(cwd, ['正文须使用小四号字体。']);
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    submitRequirements(cwd, started.task.taskId, [proposed('REQ-A')]);
    const dir = started.task.workspacePath;
    submitRequirements(cwd, started.task.taskId, [proposed('REQ-B')]);
    fs.writeFileSync(path.join(dir, 'current.json'), '{broken');
    const recovered = getTaskReport(cwd, started.task.taskId)!;
    expect(recovered.requirementStats.total).toBe(1);
    expect(recovered.task.errors.some(e => e.message.includes('已恢复到'))).toBe(true);
    expect(recovered.task.status).toBe(RequirementsTaskStatus.Partial);
    // 指针已修复，再次读取一致
    const again = getTaskReport(cwd, started.task.taskId)!;
    expect(again.requirementStats.total).toBe(1);
  });
  test.each(['requirements.json', 'relations.json'])('incomplete %s rolls back to committed backup', async (file) => {
    const cwd = makeTempCwd();
    const docx = await writeDocx(cwd, ['正文须使用小四号字体。']);
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    submitRequirements(cwd, started.task.taskId, [proposed('REQ-A')]);
    submitRequirements(cwd, started.task.taskId, [proposed('REQ-B')]);
    const dir = started.task.workspacePath;
    const pointer = JSON.parse(fs.readFileSync(path.join(dir, 'current.json'), 'utf8'));
    fs.writeFileSync(path.join(dir, `v${pointer.storageVersion}`, file), '{broken');
    const report = getTaskReport(cwd, started.task.taskId)!;
    expect(report.requirementStats.total).toBe(1);
    expect(report.task.status).toBe(RequirementsTaskStatus.Partial);
  });

  test('missing requirements file rolls back to committed backup', async () => {
    const cwd = makeTempCwd();
    const docx = await writeDocx(cwd, ['正文须使用小四号字体。']);
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    submitRequirements(cwd, started.task.taskId, [proposed('REQ-A')]);
    submitRequirements(cwd, started.task.taskId, [proposed('REQ-B')]);
    const dir = started.task.workspacePath;
    const pointer = JSON.parse(fs.readFileSync(path.join(dir, 'current.json'), 'utf8'));
    fs.rmSync(path.join(dir, `v${pointer.storageVersion}`, 'requirements.json'));
    expect(getTaskReport(cwd, started.task.taskId)!.requirementStats.total).toBe(1);
  });

  test('does not promote an uncommitted complete directory after pointer corruption', async () => {
    const cwd = makeTempCwd();
    const docx = await writeDocx(cwd, ['正文须使用小四号字体。']);
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    submitRequirements(cwd, started.task.taskId, [proposed('REQ-A')]);
    submitRequirements(cwd, started.task.taskId, [proposed('REQ-B')]);
    const dir = started.task.workspacePath;
    const pointer = JSON.parse(fs.readFileSync(path.join(dir, 'current.json'), 'utf8'));
    fs.cpSync(path.join(dir, `v${pointer.storageVersion}`), path.join(dir, `v${pointer.storageVersion + 1}`), { recursive: true });
    fs.writeFileSync(path.join(dir, 'current.json'), '{');
    expect(getTaskReport(cwd, started.task.taskId)!.requirementStats.total).toBe(1);
  });

});

describe('v2 -> v3 migration revalidates ALL items (审查问题 1)', () => {
  test('v2 confirmed without v3 direction check is downgraded; partial resubmit keeps downgrade', async () => {
    const cwd = makeTempCwd();
    const docx = await writeDocx(cwd, ['正文须使用小四号字体。', '系统响应时间不得超过5秒。']);
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    // v3 语义下确认一条（font），另构造一条"v2 会确认但 v3 不会"的项：
    // gte + 无方向标记引文（v2 无方向校验）——先以合法形态提交再篡改存储模拟 v2 台账
    submitRequirements(cwd, started.task.taskId, [proposed('REQ-FONT')]);
    const dir = started.task.workspacePath;
    const vdir = path.join(dir, `v${JSON.parse(fs.readFileSync(path.join(dir, 'current.json'), 'utf8')).storageVersion}`);
    // 篡改为 v2 结构：schemaVersion=2，加入一条旧语义 confirmed（gte 无方向标记，sourceVerified=true）
    const task = JSON.parse(fs.readFileSync(path.join(vdir, 'task.json'), 'utf8'));
    task.schemaVersion = 2;
    fs.writeFileSync(path.join(vdir, 'task.json'), JSON.stringify(task));
    const reqs = JSON.parse(fs.readFileSync(path.join(vdir, 'requirements.json'), 'utf8'));
    reqs.push({
      id: 'REQ-V2', category: 'content', subject: 'response.time', operator: 'gte', value: 5, unit: '秒',
      strength: 'mandatory', origin: 'explicit_text',
      source: { documentId: 'src-1', blockId: 'b-1', quote: '系统响应时间不得超过5秒' },
      sourceVerified: true,
      contentChecks: [{ field: 'value', status: 'consistent' }, { field: 'strength', status: 'consistent' }],
      extractionStatus: 'confirmed',
      verification: { method: 'manual_review', status: 'not_checked' },
    });
    fs.writeFileSync(path.join(vdir, 'requirements.json'), JSON.stringify(reqs));
    fs.rmSync(path.join(vdir, 'manifest.json'), { force: true }); // 模拟旧版无 manifest 存储

    // 加载触发迁移：全部按 v3 重验——REQ-FONT 仍 confirmed，REQ-V2（gte 方向不符）降级
    const migrated = getTaskReport(cwd, started.task.taskId)!;
    expect(migrated.task.schemaVersion).toBe(REQUIREMENTS_SCHEMA_VERSION);
    expect(migrated.requirementStats.byStatus[ExtractionStatus.Confirmed]).toBe(1);
    expect(migrated.requirementStats.byStatus[ExtractionStatus.NeedsReview]).toBe(1);
    const reqsAfter = loadTask(cwd, started.task.taskId)!.requirements;
    const font = reqsAfter.find(r => r.id === 'REQ-FONT')!;
    const v2 = reqsAfter.find(r => r.id === 'REQ-V2')!;
    expect(font.extractionStatus).toBe(ExtractionStatus.Confirmed);
    expect(v2.extractionStatus).toBe(ExtractionStatus.NeedsReview);

    // 部分重提其他项：降级项不得被静默恢复
    submitRequirements(cwd, started.task.taskId, [proposed('REQ-NEW', { subject: 'x', source: { documentId: 'src-1', blockId: 'b-0', quote: '正文须使用小四号字体' } })]);
    const afterPartial = loadTask(cwd, started.task.taskId)!.requirements;
    expect(afterPartial.find(r => r.id === 'REQ-V2')!.extractionStatus).toBe(ExtractionStatus.NeedsReview);
    // 再次读取一致
    const reread = getTaskReport(cwd, started.task.taskId)!;
    expect(reread.task.schemaVersion).toBe(REQUIREMENTS_SCHEMA_VERSION);
    expect(reread.task.status).toBe(RequirementsTaskStatus.Partial);
  });
});