import fs from 'fs';
import path from 'path';
import { describe, expect, test } from 'vitest';

// main.ts is the Electron entry point: importing it boots the whole app, so these
// assertions read the source instead (same approach as main.repairGatewayState.test.ts).
//
// [W1-1/W1-3 回归锚点] 2026-11-09 诊断包 2e712cff：15:04/15:10 两次静默退出，
// 所有候选退出路径都因缺日志不可归因。这一组断言钉住三条承重行为：
//   ① runAppCleanupAndExit 把 trigger 传给 runAppCleanup（此前 reason 恒为默认值
//      'quit'）；
//   ② before-quit 对 bypass 与弹窗确认两条路径各打一行归因日志、trigger 细化；
//   ③ 预期中断取证台账的两个写点（cleanup 头部 / config-sync 硬重启第一行）必须
//      fail-open——取证写失败若中断清理链，网关不停，09-23 孤儿网关事故复发。
const mainSource = fs.readFileSync(path.resolve('src/main/main.ts'), 'utf8');

const runAppCleanupRegion = (() => {
  const start = mainSource.indexOf('const runAppCleanup = async (');
  const end = mainSource.indexOf('const runAppCleanupAndExit = (');
  if (start < 0 || end <= start) return '';
  return mainSource.slice(start, end);
})();

const quitPathRegion = (() => {
  const start = mainSource.indexOf('const runAppCleanupAndExit = (');
  const end = mainSource.indexOf('const handleTerminationSignal = ');
  if (start < 0 || end <= start) return '';
  return mainSource.slice(start, end);
})();

const hardRestartGateRegion = (() => {
  const start = mainSource.indexOf('return withHardRestartGate(options.reason,');
  const end = mainSource.indexOf('const restarted = await manager.restartGateway(');
  if (start < 0 || end <= start) return '';
  return mainSource.slice(start, end);
})();

describe('Quit attribution & expected-interruption ledger (W1-1/W1-3)', () => {
  test('reads both implementation regions out of main.ts', () => {
    expect(runAppCleanupRegion).not.toBe('');
    expect(quitPathRegion).not.toBe('');
    expect(hardRestartGateRegion).not.toBe('');
  });

  test('W1-1: cleanup receives the real trigger, not the default reason', () => {
    expect(quitPathRegion).toContain('void runAppCleanup(trigger)');
    expect(quitPathRegion).not.toContain('runAppCleanup()');
  });

  test('W1-1: both no-reason quit sources log their verdict', () => {
    // bypass = 程序化退出（更新安装等，quitAppWithoutConfirmation 已打 reason）
    expect(quitPathRegion).toContain("quitting without confirmation (verdict=bypass)");
    // 弹窗确认是唯一没有程序化 reason 的退出来源（1111 现场唯一无法排除的候选）
    expect(quitPathRegion).toContain('user confirmed quit at the confirmation prompt');
    expect(quitPathRegion).toContain("runAppCleanupAndExit('before-quit:bypass')");
    expect(quitPathRegion).toContain("runAppCleanupAndExit('before-quit:quit-confirmed')");
    expect(quitPathRegion).not.toContain("runAppCleanupAndExit('before-quit')");
  });

  test('W1-1: 弹窗期插队/弹窗失败两条特殊路径各有专属 trigger（复核修正,不说谎）', () => {
    // 弹窗开着时程序化退出插队：用户可能点了取消,归因不得记「用户确认」
    expect(quitPathRegion).toContain("runAppCleanupAndExit('before-quit:bypass-while-prompt')");
    expect(quitPathRegion).toContain('programmatic quit superseded the open confirmation prompt');
    // 弹窗自身出错（honor the quit）也不得记「用户确认」
    expect(quitPathRegion).toContain("runAppCleanupAndExit('before-quit:prompt-error')");
    expect(quitPathRegion).toContain('confirmation prompt errored, honoring quit');
    // finishPrompt 报告来源（armed-bypass / user-confirmed / user-cancelled）
    expect(quitPathRegion).toContain("const { proceed, source } = appQuitConfirmationGate.finishPrompt(confirmed)");
  });

  test('W1-1: 信号/force-exit/数据迁移三条带既有 trigger 的路径接线在位（复核补缺）', () => {
    // 信号处理器：process.once SIGINT/SIGTERM → handleTerminationSignal(signal) → runAppCleanupAndExit(signal)
    expect(mainSource).toContain('const handleTerminationSignal = (signal: NodeJS.Signals) => {');
    expect(mainSource).toContain('runAppCleanupAndExit(signal);');
    expect(mainSource).toContain("process.once('SIGINT', () => handleTerminationSignal('SIGINT'));");
    expect(mainSource).toContain("process.once('SIGTERM', () => handleTerminationSignal('SIGTERM'));");
    // 登出强退
    expect(mainSource).toContain("runAppCleanupAndExit('force-exit')");
    // 数据迁移还原：直接调 runAppCleanup 且自带 reason（不走 runAppCleanupAndExit）
    expect(mainSource).toContain("await runAppCleanup('data migration restore', { requireGatewayStopped: true });");
  });

  test('W1-3: cleanup-head ledger write point is the first statement and fail-open', () => {
    expect(mainSource).toContain("from '../scheduledTask/expectedInterruptionLedger'");
    // 写点在 runAppCleanup 头部（"App cleanup started" 日志之后、任何 await 之前）
    const bodyStart = runAppCleanupRegion.indexOf('console.log(`[Main] App cleanup started for');
    const writeAt = runAppCleanupRegion.indexOf('recordExpectedInterruption(getStore().getDatabase(), {');
    expect(bodyStart).toBeGreaterThanOrEqual(0);
    expect(writeAt).toBeGreaterThan(bodyStart);
    // 任何 await 语句之前（20s watchdog 强杀/OS 硬杀发生在后面的 await 里）。
    // 注意不能 indexOf('await ')——写点自己的注释里就含这个词，要按行首缩进匹配语句。
    const firstAwaitMatch = runAppCleanupRegion.match(/\n\s+await /);
    const firstAwait = firstAwaitMatch?.index ?? -1;
    if (firstAwait >= 0) {
      expect(writeAt).toBeLessThan(firstAwait);
    }
    expect(runAppCleanupRegion).toContain("cause: 'app-cleanup'");
    expect(runAppCleanupRegion).toContain('ledger write failed (forensics only, cleanup continues)');
  });

  test('W1-3: config-sync hard-restart write point is the first statement and fail-open', () => {
    const bodyStart = hardRestartGateRegion.indexOf('async () => {');
    expect(bodyStart).toBeGreaterThanOrEqual(0);
    // 写点必须先于 disconnectGatewayClient（之后的步骤可能撞上硬超时强杀）。
    // 匹配真实调用形态（2026-11-19 起调用带 options 参数）：无参括号会漏匹配，
    // 纯方法名前缀又会先撞上写点自己注释里的同名词（「必须先于
    // disconnectGatewayClient——」），所以按「调用+实参开头」锚定。
    const writeAt = hardRestartGateRegion.indexOf('recordExpectedInterruption(');
    const disconnectAt = hardRestartGateRegion.indexOf('disconnectGatewayClient({');
    expect(writeAt).toBeGreaterThan(bodyStart);
    expect(disconnectAt).toBeGreaterThan(writeAt);
    expect(hardRestartGateRegion).toContain("cause: 'config-sync-restart'");
    expect(hardRestartGateRegion).toContain('ledger write failed (forensics only, restart continues)');
  });

  test('W1-3: no write point exists outside try/catch (fail-open count)', () => {
    // 两个写点各带一个专属的失败警告文案；缺任何一个都意味着对应 try/catch 被拆掉
    expect(mainSource.match(/expected-interruption ledger write failed/g)?.length ?? 0).toBe(2);
  });
});
