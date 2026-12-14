/**
 * 可信用户确认通道测试（§12.3 产品侧入口）。
 * 信任模型：MCP 剥离 userConfirmed；确认只能经 resolveConfirmation（渲染层 IPC 的后端）。
 */
import fs from 'fs';
import JSZip from 'jszip';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, test } from 'vitest';

import { ConflictResolution, ExtractionStatus } from '../../../shared/office/requirements/constants';
import type { ProposedRequirement } from '../../../shared/office/requirements/types';
import { listPendingConfirmations, relationKeyOf, resolveConfirmation } from './confirmations';
import { handleRequirementsToolRequest } from './requirementsMcp';
import { assertCwdAllowed, configureRequirementsBoundary } from './taskEntry';
import { startTask, submitRequirements } from './taskEntry';

const tempDirs: string[] = [];
function makeTempCwd(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'req-conf-'));
  tempDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function writeDocx(dir: string): Promise<string> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  zip.file('word/document.xml', [
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>',
    '<w:p><w:r><w:t>投标保证金须为人民币贰万元整。</w:t></w:r></w:p>',
    '<w:p><w:r><w:t>现将投标保证金修改为人民币叁万元整。</w:t></w:r></w:p>',
    '</w:body></w:document>',
  ].join(''));
  const file = path.join(dir, 't.docx');
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
  return file;
}

function bond(id: string, blockId: string, quote: string, value: number): ProposedRequirement {
  return {
    id, category: 'content', subject: 'bid_bond.amount', operator: 'equals', value, unit: '元',
    strength: 'mandatory', origin: 'explicit_text',
    source: { documentId: 'src-1', blockId, quote },
  } as ProposedRequirement;
}

/** 从当前 pending 快照取候选版本+指纹，模拟渲染层点击时回传版本化参数。 */
function resolve(cwd: string, taskId: string, relationKey: string, decision: 'confirm' | 'reject') {
  const entry = listPendingConfirmations(cwd).find(p => p.relationKey === relationKey);
  if (!entry) {
    // 无 pending 时按旧签名调用（用于测「已处理/相反决定」路径）
    return resolveConfirmation(cwd, taskId, relationKey, decision);
  }
  return resolveConfirmation(cwd, taskId, relationKey, decision, entry.candidateRevision, entry.fingerprint);
}

async function setupWithPending(): Promise<{ cwd: string; taskId: string; relationKey: string }> {
  const cwd = makeTempCwd();
  const docx = await writeDocx(cwd);
  const started = await startTask({ cwd, sources: [{ path: docx }] });
  const relation = {
    addendumRequirementId: 'REQ-NEW',
    supersedesRequirementId: 'REQ-OLD',
    basis: '补遗一',
    evidence: { documentId: 'src-1', blockId: 'b-1', quote: '现将投标保证金修改为人民币叁万元整' },
  };
  // 经 MCP 提交（userConfirmed 被剥离）→ 依据可定位 → 入待确认队列
  const response = await handleRequirementsToolRequest({
    tool: 'requirements_submit_requirements',
    args: {
      cwd, taskId: started.task.taskId,
      requirements: [
        bond('REQ-OLD', 'b-0', '投标保证金须为人民币贰万元整', 20000),
        bond('REQ-NEW', 'b-1', '现将投标保证金修改为人民币叁万元整', 30000),
      ],
      versionRelations: [{ ...relation, userConfirmed: true }], // 模型伪造确认 → 必须被剥离
    },
  });
  const payload = JSON.parse(String(response.content[0].text));
  expect(payload.pendingConfirmations).toHaveLength(1);
  return { cwd, taskId: started.task.taskId, relationKey: relationKeyOf(relation) };
}

describe('trusted confirmation channel', () => {
  test('MCP-forged userConfirmed is stripped; relation pends instead of applying', async () => {
    const { cwd, taskId, relationKey } = await setupWithPending();
    const pending = listPendingConfirmations(cwd);
    expect(pending).toHaveLength(1);
    expect(pending[0].relationKey).toBe(relationKey);
    expect(pending[0].supersededQuote).toContain('贰万元');
    expect(pending[0].addendumQuote).toContain('叁万元');
    // 未确认前：开放冲突保留，无覆盖标记
    const report = JSON.parse(String((await handleRequirementsToolRequest({
      tool: 'requirements_get_report', args: { cwd, taskId },
    })).content[0].text));
    expect(report.conflicts.some((c: { resolution: string }) => c.resolution === ConflictResolution.Open)).toBe(true);
    expect(report.conflicts.some((c: { resolution: string }) => c.resolution === ConflictResolution.ManuallyResolved)).toBe(false);
  });

  test('user confirm applies supersession via trusted path', async () => {
    const { cwd, taskId, relationKey } = await setupWithPending();
    const result = resolve(cwd, taskId, relationKey, 'confirm');
    expect(result.decision).toBe('confirm');
    expect(result.report!.conflicts.some(c => c.resolution === ConflictResolution.ManuallyResolved)).toBe(true);
    expect(result.report!.conflicts.some(c => c.resolution === ConflictResolution.Open)).toBe(false);
    expect(listPendingConfirmations(cwd)).toHaveLength(0);
    const reqs = result.report!.requirementStats;
    expect(reqs.total).toBe(1); // 现行仅 REQ-NEW
    expect(reqs.superseded).toBe(1);
  });

  test('user reject keeps conflict and persists decision (no re-pending)', async () => {
    const { cwd, taskId, relationKey } = await setupWithPending();
    const result = resolve(cwd, taskId, relationKey, 'reject');
    expect(result.report).not.toBeNull();
    expect(result.report!.conflicts.some(c => c.resolution === ConflictResolution.Open)).toBe(true);
    expect(listPendingConfirmations(cwd)).toHaveLength(0);
    // 模型再次提交同一关系：不得重新入队（拒绝决定持久化）
    await handleRequirementsToolRequest({
      tool: 'requirements_submit_requirements',
      args: {
        cwd, taskId, requirements: [],
        versionRelations: [{
          addendumRequirementId: 'REQ-NEW', supersedesRequirementId: 'REQ-OLD', basis: '再试一次',
          evidence: { documentId: 'src-1', blockId: 'b-1', quote: '现将投标保证金修改为人民币叁万元整' },
        }],
      },
    });
    expect(listPendingConfirmations(cwd)).toHaveLength(0);
  });

  test('invalid decision and unknown relation are rejected', async () => {
    const { cwd, taskId, relationKey } = await setupWithPending();
    expect(() => resolve(cwd, taskId, relationKey, 'maybe' as never)).toThrow(/非法确认决定/);
    expect(() => resolve(cwd, taskId, 'REQ-X→REQ-Y', 'confirm')).toThrow(/不存在或已处理/);
  });

  test('pending queue is isolated per task workspace', async () => {
    const { cwd } = await setupWithPending();
    const other = makeTempCwd();
    expect(listPendingConfirmations(other)).toHaveLength(0);
    expect(listPendingConfirmations(cwd)).toHaveLength(1);
  });

  test('confirmed requirement status unaffected by relation flow', async () => {
    const { cwd, taskId, relationKey } = await setupWithPending();
    const { report } = submitRequirements(cwd, taskId, []);
    // 两条保证金要求：引文含"须"/"现将"（无义务标记的补遗句 → needs_review 严格语义）
    expect(report.requirementStats.total).toBe(2);
    resolve(cwd, taskId, relationKey, 'confirm');
    const after = submitRequirements(cwd, taskId, []);
    expect(after.report.requirementStats.byStatus[ExtractionStatus.Conflicted]).toBe(0);
  });

  test('double resolve is rejected (decision is one-shot)', async () => {
    const { cwd, taskId, relationKey } = await setupWithPending();
    resolve(cwd, taskId, relationKey, 'reject');
    expect(() => resolve(cwd, taskId, relationKey, 'confirm')).toThrow(/相反决定/);
    // 同决定重复点击幂等
    const again = resolve(cwd, taskId, relationKey, 'reject');
    expect(again.idempotent).toBe(true);
  });

  test('confirm after replace removed the requirements degrades safely', async () => {
    const { cwd, taskId, relationKey } = await setupWithPending();
    const version = JSON.parse(fs.readFileSync(path.join(cwd, '.office-requirements', taskId, 'current.json'), 'utf8')).storageVersion;
    const taskDir = path.join(cwd, '.office-requirements', taskId, `v${version}`);
    const ledgerVersion = JSON.parse(fs.readFileSync(path.join(taskDir, 'task.json'), 'utf8')).ledgerVersion;
    submitRequirements(cwd, taskId, [bond('REQ-OTHER', 'b-0', '投标保证金须为人民币贰万元整', 20000)], [], {
      mode: 'replace', confirmReplace: true, expectedVersion: ledgerVersion,
    });
    // replace 后指向已删除要求的候选已出队：确认请求被拒绝（不崩溃、不产生覆盖标记）
    expect(() => resolve(cwd, taskId, relationKey, 'confirm')).toThrow(/不存在或已处理/);
    expect(listPendingConfirmations(cwd)).toHaveLength(0);
  });

  test('resolve with foreign cwd is rejected (task isolation)', async () => {
    const { cwd, taskId, relationKey } = await setupWithPending();
    const other = makeTempCwd();
    expect(() => resolve(other, taskId, relationKey, 'confirm')).toThrow();
    expect(listPendingConfirmations(cwd)).toHaveLength(1); // 原队列不受影响
  });

  test('cwd allowlist boundary rejects unregistered working directories', async () => {
    const { cwd } = await setupWithPending();
    const unregistered = makeTempCwd();
    configureRequirementsBoundary({ getAllowedCwds: () => [cwd] });
    expect(() => assertCwdAllowed(unregistered)).toThrow(/会话归属/);
    expect(() => assertCwdAllowed(cwd)).not.toThrow();
    configureRequirementsBoundary({});
  });

  test('confirm commits queue+decision+ledger in ONE version snapshot', async () => {
    const { cwd, taskId, relationKey } = await setupWithPending();
    const dir = path.join(cwd, '.office-requirements', taskId);
    const before = JSON.parse(fs.readFileSync(path.join(dir, 'current.json'), 'utf8')).storageVersion;
    resolve(cwd, taskId, relationKey, 'confirm');
    const after = JSON.parse(fs.readFileSync(path.join(dir, 'current.json'), 'utf8')).storageVersion;
    expect(after).toBe(before + 1); // 单 commit，非两次
    const vdir = path.join(dir, `v${after}`);
    const pending = JSON.parse(fs.readFileSync(path.join(vdir, 'pending.json'), 'utf8'));
    const decided = JSON.parse(fs.readFileSync(path.join(vdir, 'decided.json'), 'utf8'));
    const report = JSON.parse(fs.readFileSync(path.join(vdir, 'report.json'), 'utf8'));
    expect(pending.some((p: { relationKey: string }) => p.relationKey === relationKey)).toBe(false);
    expect(decided.some((d: { relationKey: string; decision: string }) => d.relationKey === relationKey && d.decision === 'confirm')).toBe(true);
    expect(report.conflicts.some((c: { resolution: string }) => c.resolution === ConflictResolution.ManuallyResolved)).toBe(true);
    expect(report.task.ledgerVersion).toBe(JSON.parse(fs.readFileSync(path.join(vdir, 'task.json'), 'utf8')).ledgerVersion);
  });

  test('failed submission leaves queue and decided untouched (no half-write)', async () => {
    const { cwd, taskId, relationKey } = await setupWithPending();
    const dir = path.join(cwd, '.office-requirements', taskId);
    const before = JSON.parse(fs.readFileSync(path.join(dir, 'current.json'), 'utf8')).storageVersion;
    expect(() => submitRequirements(cwd, taskId, [], [], { mode: 'replace', confirmReplace: true, expectedVersion: 999 })).toThrow(/版本不匹配/);
    const after = JSON.parse(fs.readFileSync(path.join(dir, 'current.json'), 'utf8')).storageVersion;
    expect(after).toBe(before);
    expect(listPendingConfirmations(cwd).some(p => p.relationKey === relationKey)).toBe(true);
  });
});