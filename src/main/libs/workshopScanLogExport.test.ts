import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  buildWorkshopScanLogReport,
  filterScanLogLines,
} from './workshopScanLogExport';

/**
 * 进化工坊「一键拷贝扫描日志」的筛选逻辑（1130）。
 *
 * 这些用例的输入全部取自 2026-11-30 的真实排查现场（Intel Mac 生产 1.2.0，
 * 「技能过杆却扫不出提案」）：每一行样例都是那天引擎 / 主进程日志里实际出现过的形态。
 * 改筛选规则时这份测试就是「哪些行必须还能被捞出来」的清单。
 */
describe('workshopScanLogExport', () => {
  let tempDir = '';
  const write = (name: string, content: string) => {
    const filePath = path.join(tempDir, name);
    fs.writeFileSync(filePath, content, 'utf8');
    return filePath;
  };

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workshop-scan-log-'));
  });
  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  describe('filterScanLogLines', () => {
    test('剥掉 ANSI 颜色码与回车符（引擎日志带色，贴到聊天里要是干净文本）', () => {
      const colored = '\x1b[90m2026-11-30T19:15:37\x1b[0m \x1b[33m[agent/embedded]\x1b[39m skill-workshop-history-scan:abc\r\n';
      const lines = filterScanLogLines(colored, [/skill-workshop-history-scan/]);
      expect(lines).toHaveLength(1);
      expect(lines[0]).not.toMatch(/\x1b\[/);
      expect(lines[0]).not.toContain('\r');
      expect(lines[0]).toContain('skill-workshop-history-scan:abc');
    });

    test('超长行截断到 600 字符并加省略号（保留开头的时间与关键信息）', () => {
      const long = `2026-11-30T14:23:26 [ws] res skills.proposals.historyScan 142ms ${'x'.repeat(2000)}`;
      const lines = filterScanLogLines(long, [/historyScan/]);
      expect(lines[0]).toHaveLength(601); // 600 + 省略号
      expect(lines[0].endsWith('…')).toBe(true);
      expect(lines[0].startsWith('2026-11-30T14:23:26')).toBe(true);
    });

    test('单份文件最多返回 400 行，防止高频标记撑爆输出', () => {
      const text = Array.from({ length: 1000 }, (_, index) => `applied judge line ${index}`).join('\n');
      expect(filterScanLogLines(text, [/applied judge/])).toHaveLength(400);
    });
  });

  describe('buildWorkshopScanLogReport', () => {
    test('扫描的关键行全部能被捞出来（当天排查真正用到的那几类）', () => {
      const gateway = write('gateway-2026-11-30.log', [
        // 噪音：每秒都打的心跳、每次配置变化都打的技能清单 —— 必须**不**被捞出来
        '[2026-11-30T07:07:42.857Z] [diagnostic] heartbeat: webhooks=0/0/0 active=1 waiting=0 queued=0',
        '[2026-11-30T07:04:07.847Z] [skills] Applying skill filter: docx, web-search, xlsx, pptx',
        '[2026-11-30T07:10:07.050Z] [provider-transport-fetch] [model-fetch] start provider=lobsterai-server',
        '',
        // 信号
        '2026-11-30T14:23:17.507+08:00 [reload] config change detected; evaluating reload (skills.workshop.autonomous.mode)',
        '2026-11-30T14:23:26.254+08:00 [ws] ⇄ res ✓ skills.proposals.historyScan 142ms conn=4b76 id=2409:5273',
        '2026-11-30T17:05:37.408+08:00 [agent/embedded] embedded run start: runId=skill-workshop-history-scan:516e388c',
        '2026-11-30T17:10:26.385+08:00 [agent/embedded] embedded run done: runId=skill-workshop-history-scan:516e388c durationMs=289109',
        '2026-11-30T17:10:26.399+08:00 [ws] ⇄ res ✓ skills.proposals.historyScan 289518ms conn=9cdb id=81:baf527',
        '[2026-11-30T07:02:57.476Z] [stdout] [skills/workshop] applied judge wrote 1 verdict(s)',
        '[2026-11-30T04:00:33.425Z] [stderr] [skills/workshop] applied judge run failed: Error: superseded',
      ].join('\n'));

      const report = buildWorkshopScanLogReport({
        mainLogSources: [],
        gatewayLogSources: [{ archiveName: 'gateway-2026-11-30.log', filePath: gateway }],
      });

      expect(report.success).toBe(true);
      expect(report.missing).toEqual([]);
      expect(report.hits).toEqual([{ archiveName: 'gateway-2026-11-30.log', lines: 7 }]);
      const text = report.text;
      // 信号在
      expect(text).toContain('historyScan 142ms');
      expect(text).toContain('historyScan 289518ms');
      expect(text).toContain('embedded run start: runId=skill-workshop-history-scan');
      expect(text).toContain('embedded run done: runId=skill-workshop-history-scan');
      expect(text).toContain('applied judge wrote 1 verdict(s)');
      expect(text).toContain('applied judge run failed');
      expect(text).toContain('config change detected; evaluating reload (skills.workshop.autonomous.mode)');
      // 噪音不在
      expect(text).not.toContain('heartbeat: webhooks');
      expect(text).not.toContain('Applying skill filter');
      expect(text).not.toContain('model-fetch] start');
    });

    test('主进程日志里的开关链路与提案详情留痕能被捞出来', () => {
      const main = write('main-2026-11-30.log', [
        '[2026-11-30 16:04:02.100] [INFO] [dingtalk-inject] 引擎注入判定：callbackUrl=有',
        '[2026-11-30 16:04:05.400] [INFO] [WorkshopView] toggle-trace step=commit-ok-scheduling-scan next=true synced=false loopBusy=false scanBusy=false',
        '[2026-11-30 16:04:05.900] [INFO] [WorkshopView] toggle-trace step=scan-send direction=newer',
        '[2026-11-30 16:10:00.000] [WARN] [WorkshopView] inspect-failed id=prop-1 engineNotReady=false code=(none) error=boom',
        '[2026-11-30 16:11:00.000] [WARN] [WorkshopView] inspect-threw id=prop-2 error=timeout',
        '[2026-11-30 16:12:00.000] [WARN] [WorkshopView] inspect-no-revision-hash id=prop-3 keys=record',
        '[2026-11-30 16:13:00.000] [WARN] [WorkshopView] toggle-trace step=initial-scan-skipped-loop-busy',
      ].join('\n'));

      const report = buildWorkshopScanLogReport({
        mainLogSources: [{ archiveName: 'main-2026-11-30.log', filePath: main }],
        gatewayLogSources: [],
      });

      expect(report.hits[0]?.lines).toBe(6);
      for (const marker of [
        'commit-ok-scheduling-scan',
        'scan-send direction=newer',
        'inspect-failed id=prop-1',
        'inspect-threw id=prop-2',
        'inspect-no-revision-hash id=prop-3',
        'initial-scan-skipped-loop-busy',
      ]) {
        expect(report.text).toContain(marker);
      }
      expect(report.text).not.toContain('dingtalk-inject');
    });

    test('1201：技能加载/判定的方括号新留痕能被捞出来，正常的过滤行仍不捞', () => {
      // 现场是「对话明明读了 SKILL.md 却不记账」。原先只认 `applied judge`（空格）这个
      // 旧写法，`[applied-judge]` 与两条加载留痕一条都拷不出来，测试机点了拷贝等于白点。
      const gateway = write('gateway-2026-12-01.log', [
        // 正常轮次的过滤行：每轮都有，捞出来只会挤占 400 行上限
        '[2026-12-01T09:15:21.353+08:00] [skills] Applying skill filter: docx (workspace=~/state/workspace-main agent=main)',
        '[2026-12-01T09:15:21.354+08:00] [skills] After skill filter: docx (total 1)',
        // 判定留痕（方括号新写法）
        '[2026-12-01T09:29:39.855+08:00] [agents/harness] [applied-judge] session=806b70f5 skip: run consumed no skill usage (runId=658949cd)',
        '[2026-12-01T09:29:39.889+08:00] [skills/workshop] [applied-judge] session=806b70f5 skip: no judge candidate (usedSkills=0 toolCalls=1)',
        // 加载留痕：过滤成空 + 根目录扫空
        '[2026-12-01T09:28:18.514+08:00] [skills] [skill-filter-empty] requested=[poetry-autogen] loaded=71 afterInclusion=0 requestedMissingFromLoad=[poetry-autogen] requestedExcluded=[] lastLoad{ageSec=3 workspaceCount=45}',
        '[2026-12-01T09:28:18.515+08:00] [skills] [skill-root-empty] reason=no-skill-found source=openclaw-workspace dir=~/state/workspace-main/skills childDirs=138 withSkillMd=45',
      ].join('\n'));

      const report = buildWorkshopScanLogReport({
        mainLogSources: [],
        gatewayLogSources: [{ archiveName: 'gateway-2026-12-01.log', filePath: gateway }],
      });

      // 四条新留痕都在
      expect(report.text).toContain('[applied-judge] session=806b70f5 skip: run consumed no skill usage');
      expect(report.text).toContain('[applied-judge] session=806b70f5 skip: no judge candidate');
      expect(report.text).toContain('[skill-filter-empty] requested=[poetry-autogen]');
      expect(report.text).toContain('[skill-root-empty] reason=no-skill-found');
      expect(report.hits[0]?.lines).toBe(4);
      // 正常轮次的过滤行仍是噪音，不捞
      expect(report.text).not.toContain('Applying skill filter: docx');
      expect(report.text).not.toContain('After skill filter: docx (total 1)');
    });

    test('主进程段在前、引擎段在后（排查第一步是「有没有发扫描」）', () => {
      const main = write('main.log', 'toggle-trace step=scan-send direction=newer');
      const gateway = write('gateway.log', 'applied judge wrote 1 verdict(s)');
      const report = buildWorkshopScanLogReport({
        mainLogSources: [{ archiveName: 'main.log', filePath: main }],
        gatewayLogSources: [{ archiveName: 'gateway.log', filePath: gateway }],
      });
      const mainAt = report.text.indexOf('===== 主进程日志');
      const gatewayAt = report.text.indexOf('===== 引擎日志');
      expect(mainAt).toBeGreaterThanOrEqual(0);
      expect(gatewayAt).toBeGreaterThan(mainAt);
    });

    test('读不到的文件记进 missing，不影响其它文件', () => {
      const gateway = write('gateway.log', 'applied judge wrote 1 verdict(s)');
      const report = buildWorkshopScanLogReport({
        mainLogSources: [{ archiveName: '不存在的.log', filePath: path.join(tempDir, 'nope.log') }],
        gatewayLogSources: [{ archiveName: 'gateway.log', filePath: gateway }],
      });
      expect(report.success).toBe(true);
      expect(report.missing).toEqual(['不存在的.log']);
      expect(report.hits).toEqual([{ archiveName: 'gateway.log', lines: 1 }]);
      expect(report.text).toContain('读不到的日志文件：不存在的.log');
      expect(report.text).toContain('applied judge wrote 1 verdict(s)');
    });

    test('一行都没命中时给出可读的说明，而不是空字符串', () => {
      const quiet = write('quiet.log', 'nothing relevant here\njust some other line');
      const report = buildWorkshopScanLogReport({
        mainLogSources: [{ archiveName: 'quiet.log', filePath: quiet }],
        gatewayLogSources: [],
      });
      expect(report.success).toBe(true);
      expect(report.hits).toEqual([{ archiveName: 'quiet.log', lines: 0 }]);
      expect(report.text).toContain('没有找到与扫描相关的记录');
      expect(report.text).toContain('quiet.log'); // 告诉用户读了哪些文件
    });

    test('报告头部带导出时间与平台（Mac / Windows 现场要先确认平台）', () => {
      const report = buildWorkshopScanLogReport({ mainLogSources: [], gatewayLogSources: [] });
      expect(report.text).toContain('导出时间：');
      expect(report.text).toMatch(/UTC[+-]\d{2}:\d{2}/);
      expect(report.text).toContain(`平台：${process.platform}`);
    });

    test('只读每个文件的末尾 2MB：更早的内容不会进报告', () => {
      // 造一个 2.5MB 的文件：前 2.4MB 是噪音，最后 0.1MB 里放信号。
      const noise = `${'x'.repeat(999)}\n`.repeat(2400); // ≈ 2.4MB
      const filePath = write('big.log', `${noise}applied judge wrote 9 verdict(s)\n`);
      const report = buildWorkshopScanLogReport({
        mainLogSources: [],
        gatewayLogSources: [{ archiveName: 'big.log', filePath: filePath }],
      });
      expect(report.hits[0]?.lines).toBe(1);
      expect(report.text).toContain('applied judge wrote 9 verdict(s)');
      expect(report.text.length).toBeLessThan(5000);
    });

    test('从文件中间截断时，丢掉被切坏的半行', () => {
      // 超过 2MB，且 2MB 边界附近有一个多字节字符（中文）被切开。
      // 构造：前面填恰好让截断点落在一个中文字符内部。
      const head = `${'y'.repeat(799)}\n`.repeat(2622); // ≈ 2.1MB，保证触发截断
      const filePath = write('cut.log', `${head}中文信号 skill-workshop-history-scan:xyz\n`);
      const report = buildWorkshopScanLogReport({
        mainLogSources: [],
        gatewayLogSources: [{ archiveName: 'cut.log', filePath: filePath }],
      });
      // 完整的那一行（在截断点之后）必须完好，不能带替换字符。
      expect(report.text).toContain('中文信号 skill-workshop-history-scan:xyz');
      expect(report.text).not.toContain('�');
    });
  });
});
