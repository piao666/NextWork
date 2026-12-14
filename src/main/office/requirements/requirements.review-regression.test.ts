/**
 * 审阅回归（2026-12-14）：锁定审阅标出的「阻塞验收」反例的**正确行为**。
 *
 * 本文件整体 describe.skip 包裹，避免污染全量回归的 209 基线失败。
 * 修复到某用例时，把对应 describe 的 .skip 去掉：跑红（当前产品行为错误）→ 修产品代码 → 跑绿。
 *
 * 覆盖审阅问题：
 *  - A 旧确认使另一金额生效（L12/L13）
 *  - B 拒绝项仍覆盖有效台账（L01/L02）
 *  - C 解析完即显示完成、报告未持久化（L17）
 *  - D 删除条款/脚注/图片仍 parsed（D07/D08/D09）
 *  - E 强制性/值/单位错误确认（L05/L06/L07/L08/L09）
 *
 * 断言写的是「修复后应达成的行为」，因此当前运行会失败——这正是失败回归的用途。
 */
import fs from 'fs';
import JSZip from 'jszip';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, test } from 'vitest';

import {
  ExtractionStatus,
  RequirementCategory,
  RequirementOperator,
  RequirementOrigin,
  RequirementStrength,
  SourceDocumentRole,
  SourceReadStatus,
} from '../../../shared/office/requirements/constants';
import type { ProposedRequirement } from '../../../shared/office/requirements/types';
import { listPendingConfirmations, resolveConfirmation } from './confirmations';
import { getTaskReport, startTask, submitRequirements } from './taskEntry';

const tempDirs: string[] = [];
function makeTempCwd(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'req-review-'));
  tempDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function par(text: string): string {
  return `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
}

async function writeDocx(dir: string, name: string, body: string, parts: Record<string, string> = {}): Promise<string> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  zip.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`);
  for (const [k, v] of Object.entries(parts)) zip.file(k, v);
  const file = path.join(dir, name);
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
  return file;
}

function item(id: string, subject: string, value: unknown, quote: string, blockId: string, extra: Partial<ProposedRequirement> = {}): ProposedRequirement {
  return {
    id, category: RequirementCategory.Content, subject, operator: RequirementOperator.Equals, value,
    strength: RequirementStrength.Mandatory, origin: RequirementOrigin.ExplicitText,
    source: { documentId: 'src-1', blockId, quote }, ...extra,
  } as ProposedRequirement;
}

function loadRequirements(cwd: string, taskId: string) {
  // 直接读当前快照的 requirements（依赖 workspace 导出 loadTask）
  // 此处延迟 import 以避免循环；若不可用则通过 report fallback。
  const fs1 = fs;
  const root = path.join(cwd, '.office-requirements', taskId);
  const pointer = JSON.parse(fs1.readFileSync(path.join(root, 'current.json'), 'utf8')) as { storageVersion: number };
  return JSON.parse(fs1.readFileSync(path.join(root, `v${pointer.storageVersion}`, 'requirements.json'), 'utf8')) as Array<Record<string, unknown>>;
}

// ===========================================================================
// 审阅 B：拒绝项隔离 + 替换原子性（L01/L02）
// ===========================================================================

describe('B 拒绝项不得覆盖有效台账', () => {
  test('L01 同 ID 提交与原文矛盾的 999 → 拒绝且原值仍为 20000', async () => {
    const cwd = makeTempCwd();
    const docx = await writeDocx(cwd, 'bond.docx', par('投标保证金必须为2万元。'));
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    const good = item('old', 'bid_bond.amount', 20000, '投标保证金必须为2万元。', 'b-0', { unit: '元' });
    submitRequirements(cwd, started.task.taskId, [good]);

    const { report, rejected } = submitRequirements(cwd, started.task.taskId, [
      item('old', 'bid_bond.amount', 999, '投标保证金必须为2万元。', 'b-0', { unit: '元' }),
    ]);
    expect(rejected.length).toBeGreaterThanOrEqual(1);
    // 旧有效值 20000 仍为现行，未被 999 覆盖
    const stored = loadRequirements(cwd, started.task.taskId);
    const old = stored.find(r => r.id === 'old');
    expect(old).toBeDefined();
    expect(old?.value).toBe(20000);
    expect(old?.extractionStatus).toBe(ExtractionStatus.Confirmed);
    // 报告列未解决更新
    expect(report.needsReview.some(item => item.requirementId === 'old' || item.reason.includes('未解决'))).toBe(true);
  });

  test('L02 非法分类不进入统计；增量只写合法项，全量不替换', async () => {
    const cwd = makeTempCwd();
    const docx = await writeDocx(cwd, 'bond.docx', par('投标保证金必须为2万元。'));
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    submitRequirements(cwd, started.task.taskId, [
      item('ok', 'bid_bond.amount', 20000, '投标保证金必须为2万元。', 'b-0', { unit: '元' }),
    ]);
    // 非法类别 + 一条合法
    const illegal = item('bad', 'bid_bond.amount', 999, '投标保证金必须为2万元。', 'b-0', { category: 'formatting' as never });
    const { report, rejected } = submitRequirements(cwd, started.task.taskId, [illegal]);
    expect(rejected.length).toBeGreaterThanOrEqual(1);
    // 非法类别不入统计
    expect((report.requirementStats.byCategory as Record<string, number>)['formatting']).toBeUndefined();
    // 全量替换遇硬错误不替换（原有效集合保持）
    const { report: r2 } = submitRequirements(cwd, started.task.taskId, [illegal], [], { mode: 'replace', confirmReplace: true, expectedVersion: report.task.ledgerVersion });
    expect(r2.requirementStats.total).toBe(1); // 旧的 ok 仍在，未被替换清空
  });
});

// ===========================================================================
// 审阅 A：确认只对应屏幕上的版本（L12/L13）
// ===========================================================================

describe('A 旧确认不得使另一金额生效', () => {
  async function setupPair(): Promise<{ cwd: string; taskId: string }> {
    const cwd = makeTempCwd();
    const docx = await writeDocx(cwd, 'pair.docx', [par('投标保证金必须为2万元。'), par('投标保证金必须为3万元。'), par('投标保证金必须为9万元。')].join(''));
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    const r1 = item('old', 'bid_bond.amount', 20000, '投标保证金必须为2万元。', 'b-0', { unit: '元' });
    const r2 = item('new', 'bid_bond.amount', 30000, '投标保证金必须为3万元。', 'b-1', { unit: '元' });
    const rel = { addendumRequirementId: 'new', supersedesRequirementId: 'old', basis: '补遗调整', evidence: r2.source };
    const { pendingConfirmations } = submitRequirements(cwd, started.task.taskId, [r1, r2], [rel]);
    expect(pendingConfirmations.length).toBe(1);
    return { cwd, taskId: started.task.taskId };
  }

  test('L12 改成 9 万后，旧卡片（旧版本/指纹）点击失败，9 万不生效', async () => {
    const { cwd, taskId } = await setupPair();
    // 同 ID 改成 9 万 → 候选版本与指纹变化
    const r3 = item('new', 'bid_bond.amount', 90000, '投标保证金必须为9万元。', 'b-2', { unit: '元' });
    submitRequirements(cwd, taskId, [r3]);
    const current = listPendingConfirmations(cwd).find(p => p.relationKey === 'new→old')!;
    expect(current.candidateRevision).toBeGreaterThan(1);
    // 旧卡片（revision=1 / 旧指纹）点击必须失败
    expect(() => resolveConfirmation(cwd, taskId, 'new→old', 'confirm', 1, 'stale-fingerprint')).toThrow(/已更新|不匹配|指纹/);
    // 9 万没有作为已确认生效（关系仍未覆盖）
    const stored = loadRequirements(cwd, taskId);
    const old = stored.find(r => r.id === 'old')!;
    expect(old.supersededBy).toBeUndefined();
  });

  test('L13 先确认 3 万再改 9 万，旧决定失效（不再覆盖），重新进入待确认', async () => {
    const { cwd, taskId } = await setupPair();
    // 用当前候选版本确认 3 万
    const entry = listPendingConfirmations(cwd).find(p => p.relationKey === 'new→old')!;
    resolveConfirmation(cwd, taskId, 'new→old', 'confirm', entry.candidateRevision, entry.fingerprint);
    // 确认后 old 被覆盖
    expect(loadRequirements(cwd, taskId).find(r => r.id === 'old')!.supersededBy).toBe('new');
    // 同 ID 改成 9 万 → 已确认关系失效，重新进入待确认，旧覆盖解除
    const r3 = item('new', 'bid_bond.amount', 90000, '投标保证金必须为9万元。', 'b-2', { unit: '元' });
    submitRequirements(cwd, taskId, [r3]);
    const stored = loadRequirements(cwd, taskId);
    expect(stored.find(r => r.id === 'old')!.supersededBy).toBeUndefined();
    // 重新出现待确认候选（旧决定作历史，新候选独立决策）
    expect(listPendingConfirmations(cwd).some(p => p.relationKey === 'new→old')).toBe(true);
  });
});

// ===========================================================================
// 审阅 C：未提交不得完成 + 报告持久化（L17）
// ===========================================================================

describe('C 解析完不等于提取完成', () => {
  test('L17 仅 start + get_report → 等待提取，快照持久化 report，无完成/全部通过', async () => {
    const cwd = makeTempCwd();
    const docx = await writeDocx(cwd, 'three.docx', [par('投标人须提交营业执照。'), par('投标人须提交资质证书。'), par('投标人须提交财务报告。')].join(''));
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    const report = getTaskReport(cwd, started.task.taskId)!;
    // 未提交任何要求：状态应是「等待提取」，不是 completed
    expect(report.task.status).not.toBe('completed');
    // 报告不显示「全部通过」式零结论（total=0 但不得 accompanied by 完成态）
    if (report.requirementStats.total === 0) {
      expect(report.task.status).toBe('extracting');
    }
    // startTask 已持久化 report（修复 report:null 路径）
    const pointer = JSON.parse(fs.readFileSync(path.join(started.task.workspacePath, 'current.json'), 'utf8')) as { storageVersion: number };
    expect(fs.existsSync(path.join(started.task.workspacePath, `v${pointer.storageVersion}`, 'report.json'))).toBe(true);
  });
});

// ===========================================================================
// 审阅 D：修订/脚注/图片不得误读为 parsed 义务（D07/D08/D09）
// ===========================================================================

describe('D 修订与未读内容不产生可确认义务', () => {
  test('D07 已删除条款不得作为现行强制项', async () => {
    const cwd = makeTempCwd();
    const body = '<w:p><w:del w:id="1" w:author="t"><w:r><w:delText>必须提交原件。</w:delText></w:r></w:del><w:ins w:id="2" w:author="t"><w:r><w:t>可以提交复印件。</w:t></w:r></w:ins></w:p>';
    const docx = await writeDocx(cwd, 'revision.docx', body, {
      '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    });
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    // 被删除文字不得拼入当前视图，也就不能提为强制义务；且不能静默 parsed
    expect(started.task.documents[0].readStatus).not.toBe(SourceReadStatus.Parsed);
    const { rejected } = submitRequirements(cwd, started.task.taskId, [
      item('rev', '材料', '原件', '必须提交原件。', 'b-0'),
    ]);
    expect(rejected.length).toBeGreaterThanOrEqual(1);
  });

  test('D08 脚注内容按部件+ID 读取，正文引用不回查缺失', async () => {
    const cwd = makeTempCwd();
    const body = '<w:p><w:r><w:t>详情见脚注</w:t><w:footnoteReference w:id="1"/></w:r></w:p>';
    const docx = await writeDocx(cwd, 'footnote.docx', body, {
      'word/footnotes.xml': '<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:footnote w:id="1">' + par('必须盖章。') + '</w:footnote></w:footnotes>',
    });
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    // 脚注是独立部件，正文块对待复核或带上部件定位；不得把「必须盖章」当正文段落静默确认
    const hasFootnoteText = started.blocks.some(b => b.text.includes('必须盖章') && b.anchor.kind === 'docx' && (b.anchor as { part?: string }).part?.startsWith('footnotes'));
    expect(hasFootnoteText).toBe(true);
  });

  test('D09 image-only.docx 不得零块缺口仍判 parsed', async () => {
    const cwd = makeTempCwd();
    const docx = await writeDocx(cwd, 'image.docx', '<w:p><w:r><w:drawing/></w:r></w:p>');
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    // 正文图片未识别 → 不能 parsed 且零块无缺口
    expect(started.task.documents[0].readStatus).not.toBe(SourceReadStatus.Parsed);
    expect(started.coverage[0].unparsedRegions?.length ?? 0).toBeGreaterThan(0);
  });
});

// ===========================================================================
// 审阅 E：强制性/值/单位错误确认（L05/L06/L07/L09）
// ===========================================================================

describe('E 强制性·值·单位不得误确认', () => {
  test('L05 「供应商可提交复印件」不得提为必须提交', async () => {
    const cwd = makeTempCwd();
    const docx = await writeDocx(cwd, 'optional.docx', par('供应商可提交复印件。'));
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    const { report } = submitRequirements(cwd, started.task.taskId, [
      item('opt', '材料', '复印件', '供应商可提交复印件。', 'b-0'),
    ]);
    // 「可」不是义务谓词；mandatory 不得确认
    expect(report.requirementStats.byStatus[ExtractionStatus.Confirmed]).toBe(0);
  });

  test('L05 「乙方无须盖章」不得提为必须盖章', async () => {
    const cwd = makeTempCwd();
    const docx = await writeDocx(cwd, 'noneg.docx', par('乙方无须盖章。'));
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    const { report } = submitRequirements(cwd, started.task.taskId, [
      item('no', '印鉴', '盖章', '乙方无须盖章。', 'b-0'),
    ]);
    expect(report.requirementStats.byStatus[ExtractionStatus.Confirmed]).toBe(0);
  });

  test('L07 「小四号」不得被子串「四号」确认；2000 不匹配 20000', async () => {
    const cwd = makeTempCwd();
    const docx = await writeDocx(cwd, 'size.docx', [par('正文必须使用小四号。'), par('金额须为20000元。')].join(''));
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    // 小四号 → 提交「四号」应拒绝（完整词最长匹配，不是子串）
    const { rejected: rejSize } = submitRequirements(cwd, started.task.taskId, [
      item('sz', 'body.font_size', '四号', '正文必须使用小四号。', 'b-0', { category: RequirementCategory.Format }),
    ]);
    expect(rejSize.length).toBeGreaterThanOrEqual(1);
    // 20000 → 提交 2000 应不一致
    const { rejected: rejAmt } = submitRequirements(cwd, started.task.taskId, [
      item('amt', '金额', '2000', '金额须为20000元。', 'b-1', { unit: '元' }),
    ]);
    expect(rejAmt.length).toBeGreaterThanOrEqual(1);
  });

  test('L09 sample / domain_default 不得成为强制判据，派生状态不采信', async () => {
    const cwd = makeTempCwd();
    const docx = await writeDocx(cwd, 'sample.docx', par('样例必须附原件。'));
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.Sample }] });
    const { report } = submitRequirements(cwd, started.task.taskId, [
      item('sam', '归档', '原件', '样例必须附原件。', 'b-0', { origin: RequirementOrigin.DomainDefault }),
    ]);
    // 样例来源 + domain_default 起源不得成为 mandatoryConfirmed
    expect(report.requirementStats.mandatoryConfirmed).toBe(0);
  });

  test('L08 截止时间 9时30分 提交仅日期或 9时整 不得确认一致', async () => {
    const cwd = makeTempCwd();
    const docx = await writeDocx(cwd, 'deadline.docx', par('投标截止时间为2026年12月20日上午9时30分。'));
    const started = await startTask({ cwd, sources: [{ path: docx, role: SourceDocumentRole.PrimaryRequirements }] });
    // 引文含时间，提交仅日期前缀 → 不确认
    const { rejected: rejDate } = submitRequirements(cwd, started.task.taskId, [
      item('d', 'submission.deadline', '2026-12-20', '投标截止时间为2026年12月20日上午9时30分。', 'b-0', { category: RequirementCategory.Procedure }),
    ]);
    expect(rejDate.length).toBeLessThanOrEqual(0);
    const report = getTaskReport(cwd, started.task.taskId)!;
    expect(report.requirementStats.byStatus[ExtractionStatus.Confirmed]).toBe(0);
    // 引文 9时30分，提交 9时整 → 不一致
    const { rejected: rejTime } = submitRequirements(cwd, started.task.taskId, [
      item('t', 'submission.deadline', '2026-12-20T09:00', '投标截止时间为2026年12月20日上午9时30分。', 'b-0', { category: RequirementCategory.Procedure }),
    ]);
    expect(rejTime.length).toBeGreaterThanOrEqual(1);
    // 正确时间 → 确认
    const { rejected: okTime } = submitRequirements(cwd, started.task.taskId, [
      item('t2', 'submission.deadline', '2026-12-20T09:30', '投标截止时间为2026年12月20日上午9时30分。', 'b-0', { category: RequirementCategory.Procedure }),
    ]);
    expect(okTime.length).toBe(0);
  });
});