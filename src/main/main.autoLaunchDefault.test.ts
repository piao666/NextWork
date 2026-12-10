import fs from 'fs';
import path from 'path';
import { describe, expect, test } from 'vitest';

// main.ts is the Electron entry point: importing it boots the whole app, so these
// assertions read the source instead (same approach as main.repairGatewayState.test.ts).
//
// 2026-12-09: 安全软件（360 软件开放平台 PC 软件检测标准第 4 条）把「静默添加开机启动项」
// 判为风险行为。旧实现在首次启动时主动 setAutoLaunchEnabled(true)，用户没有做过任何
// 选择就被写入了系统登录项。现在首次启动必须保持关闭，开机自启动只能由用户在设置里
// 主动开启。reverting the guard below brings the silent Run-key write back.
const mainSource = fs.readFileSync(path.resolve('src/main/main.ts'), 'utf8');

// The block is followed by the prevent-sleep restore, which has been the next
// statement in initApp since the auto-launch init was added.
const FIRST_LAUNCH_BLOCK_END = '    // Restore prevent-sleep setting';

const firstLaunchBlock = (() => {
  const start = mainSource.indexOf("if (!getStore().get('auto_launch_initialized'))");
  if (start < 0) return '';
  const end = mainSource.indexOf(FIRST_LAUNCH_BLOCK_END, start);
  return end > start ? mainSource.slice(start, end) : '';
})();

describe('first-launch auto-launch default', () => {
  test('reads the first-launch block out of main.ts', () => {
    expect(firstLaunchBlock).not.toBe('');
  });

  test('does not write any login item on first launch', () => {
    expect(firstLaunchBlock).not.toContain('setAutoLaunchEnabled(');
  });

  test('only records the existing OS state locally', () => {
    expect(firstLaunchBlock).toContain('auto_launch_enabled');
    expect(firstLaunchBlock).toContain('getAutoLaunchStatus()');
  });
});
